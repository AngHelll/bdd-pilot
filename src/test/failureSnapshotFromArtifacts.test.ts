import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { describe, it } from "node:test";
import { buildAiFailureContext } from "../core/diagnostics/aiFailureContext";
import {
  buildFailureSnapshotFromArtifacts,
  buildFailureSnapshotFromHistoryEntry,
  buildRehydratedFailureSnapshot,
  hasFailureContext,
  NoFailureContextError,
  tryBuildRehydratedFailureSnapshot,
} from "../core/diagnostics/failureSnapshotFromArtifacts";
import { parseTrx } from "../core/results/trxParser";

const repoRoot = path.resolve(__dirname, "..", "..");
const sampleDir = path.join(repoRoot, "samples", "minimal-bdd");

const FAILED_TRX = `<?xml version="1.0" encoding="UTF-8"?>
<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">
  <Results>
    <UnitTestResult testName="SmokeFeature.SystemIsReady" outcome="Failed" duration="00:00:00.5000000">
      <Output><ErrorInfo><Message>Expected true but was false</Message></ErrorInfo></Output>
    </UnitTestResult>
    <UnitTestResult testName="SmokeFeature.AddTwoNumbers" outcome="Passed" duration="00:00:01.0000000" />
  </Results>
</TestRun>`;

const PASSED_TRX = `<?xml version="1.0" encoding="UTF-8"?>
<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">
  <Results>
    <UnitTestResult testName="SmokeFeature.SystemIsReady" outcome="Passed" duration="00:00:00.5000000" />
  </Results>
</TestRun>`;

const PENDING_STEPS_LOG = [
  "Test run for /repo/bin/Debug/net8.0/App.dll",
  "Reqnroll.xUnit.ReqnrollPlugin.XUnitPendingStepException : Test pending: No matching step definition",
  "in Login.feature:line 12",
  "Failed!  - Failed:   6, Passed:     0, Skipped:     0, Total:     6",
].join("\n");

function writeTemp(content: string, suffix: string): string {
  const file = path.join(
    os.tmpdir(),
    `bdd-pilot-failure-${Date.now()}-${Math.random().toString(36).slice(2)}${suffix}`,
  );
  fs.writeFileSync(file, content, "utf8");
  return file;
}

describe("failureSnapshotFromArtifacts", () => {
  it("detects failures from TRX and log", () => {
    const trxSummary = parseTrx(FAILED_TRX);
    assert.strictEqual(hasFailureContext(trxSummary, ""), true);
    assert.strictEqual(hasFailureContext(parseTrx(PASSED_TRX), ""), false);
    assert.strictEqual(hasFailureContext(undefined, PENDING_STEPS_LOG), true);
    assert.strictEqual(hasFailureContext(undefined, "Passed!  - Failed: 0, Passed: 10, Skipped: 0, Total: 10"), false);
  });

  it("sanitizes TRX error text copied onto the failure snapshot", () => {
    const secret = "snapshot-error-secret";
    const rawError = `CLIENT_SECRET=${secret} expected 401`;
    const trx = FAILED_TRX.replace("Expected true but was false", rawError);
    const trxPath = writeTemp(trx, ".trx");
    try {
      const snapshot = buildFailureSnapshotFromArtifacts({
        projectDir: sampleDir,
        trxPath,
      });
      assert.strictEqual(
        snapshot.failedScenarios[0]?.errorMessage,
        "CLIENT_SECRET=***REDACTED*** expected 401",
      );
      assert.ok(!snapshot.outputForAnalysis.includes(secret));
      assert.ok(snapshot.outputForAnalysis.includes("***REDACTED***"));
      assert.strictEqual(snapshot.trxSummary?.results[0]?.errorMessage, rawError);
      assert.ok(!JSON.stringify(snapshot.failedScenarios).includes(secret));
    } finally {
      fs.unlinkSync(trxPath);
    }
  });

  it("builds snapshot from TRX with mapped failed scenario", () => {
    const trxPath = writeTemp(FAILED_TRX, ".trx");
    try {
      const snapshot = buildFailureSnapshotFromArtifacts({
        projectDir: sampleDir,
        trxPath,
      });
      assert.strictEqual(snapshot.stage, "cli");
      assert.strictEqual(snapshot.mode, "cli");
      assert.deepStrictEqual(snapshot.scopeLabels, ["cli (headless)"]);
      assert.strictEqual(snapshot.summary.failed, 1);
      assert.strictEqual(snapshot.summary.passed, 1);
      assert.strictEqual(snapshot.failedScenarios.length, 1);
      assert.strictEqual(snapshot.failedScenarios[0].scenarioName, "System is ready");
      assert.match(snapshot.failedScenarios[0].featurePath, /Smoke\.feature$/);
      assert.strictEqual(snapshot.evidence.length, 0);
    } finally {
      fs.unlinkSync(trxPath);
    }
  });

  it("builds snapshot from log-only pending steps", () => {
    const logPath = writeTemp(PENDING_STEPS_LOG, ".log");
    try {
      const snapshot = buildFailureSnapshotFromArtifacts({
        projectDir: sampleDir,
        logPath,
      });
      assert.strictEqual(snapshot.summary.failed, 6);
      assert.ok(snapshot.outputForAnalysis.includes("PENDING_STEPS") || snapshot.outputForAnalysis.includes("pending"));
    } finally {
      fs.unlinkSync(logPath);
    }
  });

  it("throws NoFailureContextError when TRX and log are clean", () => {
    const trxPath = writeTemp(PASSED_TRX, ".trx");
    const logPath = writeTemp("Passed!  - Failed: 0, Passed: 10, Skipped: 0, Total: 10", ".log");
    try {
      assert.throws(
        () =>
          buildFailureSnapshotFromArtifacts({
            projectDir: sampleDir,
            trxPath,
            logPath,
          }),
        NoFailureContextError,
      );
    } finally {
      fs.unlinkSync(trxPath);
      fs.unlinkSync(logPath);
    }
  });

  it("produces markdown with Run section and sanitized output", () => {
    const logPath = writeTemp(PENDING_STEPS_LOG, ".log");
    try {
      const snapshot = buildFailureSnapshotFromArtifacts({
        projectDir: sampleDir,
        logPath,
      });
      const markdown = buildAiFailureContext(snapshot, { maxOutputLines: 80 });
      assert.match(markdown, /## Run/);
      assert.match(markdown, /PENDING_STEPS/);
      assert.ok(!markdown.includes("password="));
    } finally {
      fs.unlinkSync(logPath);
    }
  });

  it("buildRehydratedFailureSnapshot applies history metadata and provenance", () => {
    const trxPath = writeTemp(FAILED_TRX, ".trx");
    try {
      const snapshot = buildRehydratedFailureSnapshot({
        projectDir: sampleDir,
        trxAbsolutePath: trxPath,
        trxMtimeMs: 1_700_000_000_000,
        history: { stage: "test", mode: "parallel", filter: "Category=smoke" },
      });
      assert.strictEqual(snapshot.provenance, "rehydrated-trx");
      assert.strictEqual(snapshot.stage, "test");
      assert.strictEqual(snapshot.mode, "parallel");
      assert.strictEqual(snapshot.filter, "Category=smoke");
      assert.strictEqual(snapshot.timestamp, 1_700_000_000_000);
      assert.deepStrictEqual(snapshot.scopeLabels, ["rehydrated from TRX"]);
      assert.ok(snapshot.failedScenarios.length >= 1);
    } finally {
      fs.unlinkSync(trxPath);
    }
  });

  it("tryBuildRehydratedFailureSnapshot returns undefined for passing TRX", () => {
    const trxPath = writeTemp(PASSED_TRX, ".trx");
    try {
      assert.strictEqual(
        tryBuildRehydratedFailureSnapshot({
          projectDir: sampleDir,
          trxAbsolutePath: trxPath,
          trxMtimeMs: Date.now(),
        }),
        undefined,
      );
    } finally {
      fs.unlinkSync(trxPath);
    }
  });

  it("buildRehydratedFailureSnapshot defaults stage/mode to unknown without history", () => {
    const trxPath = writeTemp(FAILED_TRX, ".trx");
    try {
      const snapshot = buildRehydratedFailureSnapshot({
        projectDir: sampleDir,
        trxAbsolutePath: trxPath,
        trxMtimeMs: 42,
      });
      assert.strictEqual(snapshot.stage, "unknown");
      assert.strictEqual(snapshot.mode, "unknown");
      assert.strictEqual(snapshot.filter, undefined);
    } finally {
      fs.unlinkSync(trxPath);
    }
  });

  it("does not read the side log when rehydrating without an explicit log path", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-pilot-log-"));
    const trxPath = path.join(dir, "failed.trx");
    fs.mkdirSync(path.join(dir, "TestResults"), { recursive: true });
    fs.writeFileSync(trxPath, FAILED_TRX, "utf8");
    fs.writeFileSync(
      path.join(dir, "TestResults", "bdd-pilot-last-run.log"),
      "LOG_ONLY_TOKEN Failed: 9, Passed: 0, Skipped: 0, Total: 9\n",
      "utf8",
    );
    try {
      const snapshot = buildRehydratedFailureSnapshot({
        projectDir: dir,
        trxAbsolutePath: trxPath,
        trxMtimeMs: 42,
      });
      assert.ok(!snapshot.outputForAnalysis.includes("LOG_ONLY_TOKEN"));
      assert.notStrictEqual(snapshot.summary.failed, 9);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reloads diagnostics from the history entry and ignores a contradictory log", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-pilot-reload-"));
    const trxPath = path.join(dir, "failed.trx");
    fs.mkdirSync(path.join(dir, "TestResults"), { recursive: true });
    fs.writeFileSync(trxPath, FAILED_TRX, "utf8");
    fs.writeFileSync(
      path.join(dir, "TestResults", "bdd-pilot-last-run.log"),
      "CONTRADICTORY_LOG Failed: 40, Passed: 0, Skipped: 0, Total: 40\npassword=from-log",
      "utf8",
    );
    try {
      const snapshot = buildFailureSnapshotFromHistoryEntry({
        projectDir: dir,
        trxAbsolutePath: trxPath,
        entry: {
          id: "e0123456789abcdef",
          timestamp: 1_700_000_000_000,
          stage: "test",
          mode: "parallel",
          passed: 1,
          failed: 1,
          skipped: 0,
          total: 2,
          scenarios: [
            {
              featurePath: path.join(dir, "Features", "Smoke.feature"),
              scenarioLine: 4,
              scenarioName: "System is ready",
              outcome: "failed",
            },
          ],
          status: "completed",
          publication: "accepted",
          source: "trx",
          acceptanceReason: "trx-usable",
          authority: "trx",
          diagnostics: [
            { code: "PENDING_STEPS", severity: "warning", title: "Pending steps", detail: "from the record" },
          ],
        },
      });
      assert.ok(snapshot);
      assert.strictEqual(snapshot?.summary.failed, 1);
      assert.strictEqual(snapshot?.summary.total, 2);
      assert.strictEqual(snapshot?.outputForAnalysis, "");
      assert.strictEqual(snapshot?.persistedDiagnostics?.[0]?.detail, "from the record");
      const markdown = buildAiFailureContext(snapshot!, {
        outputNotRetainedNote: "The original output from this run was not retained.",
        analyzeOptions: { locale: "en" },
      });
      assert.match(markdown, /PENDING_STEPS/);
      assert.match(markdown, /was not retained/);
      assert.ok(!markdown.includes("CONTRADICTORY_LOG"));
      assert.ok(!markdown.includes("password=from-log"));
      assert.ok(!markdown.includes("Failed: 40"));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not treat a unique textual TRX match as scenario or row identity", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-pilot-identity-"));
    const trxPath = path.join(dir, "rows.trx");
    fs.writeFileSync(
      trxPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">
  <Results>
    <UnitTestResult testName="Payment declined" outcome="Failed">
      <Output><ErrorInfo><Message>wrong row message</Message></ErrorInfo></Output>
    </UnitTestResult>
    <UnitTestResult testName="SmokeFeature.SystemIsReady" outcome="Failed">
      <Output><ErrorInfo><Message>CLIENT_SECRET=exact-name</Message></ErrorInfo></Output>
    </UnitTestResult>
  </Results>
</TestRun>`,
      "utf8",
    );
    try {
      const snapshot = buildFailureSnapshotFromHistoryEntry({
        projectDir: dir,
        trxAbsolutePath: trxPath,
        entry: {
          id: "e0123456789abcdef",
          timestamp: 1_700_000_000_000,
          stage: "test",
          mode: "parallel",
          passed: 0,
          failed: 3,
          skipped: 0,
          total: 3,
          scenarios: [
            {
              featurePath: path.join(dir, "Features", "Pay.feature"),
              scenarioLine: 8,
              scenarioName: "Pay",
              outcome: "failed",
            },
            {
              featurePath: path.join(dir, "Features", "Orders.feature"),
              scenarioLine: 12,
              scenarioName: "Add item",
              outcome: "failed",
              rowIndex: 1,
            },
            {
              featurePath: "",
              scenarioLine: 0,
              scenarioName: "SmokeFeature.SystemIsReady",
              outcome: "failed",
            },
          ],
        },
      });
      assert.strictEqual(snapshot?.failedScenarios[0]?.errorMessage, undefined);
      assert.strictEqual(snapshot?.failedScenarios[1]?.errorMessage, undefined);
      assert.match(snapshot?.failedScenarios[2]?.errorMessage ?? "", /REDACTED/);
      assert.ok(!JSON.stringify(snapshot).includes("wrong row message"));
      assert.ok(!JSON.stringify(snapshot).includes("exact-name"));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
