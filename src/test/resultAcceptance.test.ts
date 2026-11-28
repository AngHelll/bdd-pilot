import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { after, describe, it } from "node:test";
import { acceptResultArtifacts, InterpretedSummary, TrxInterpretation } from "../core/results/resultAcceptance";
import { acceptedSummary, loadRunResults } from "../core/results/resultLoader";
import { resetTraceState, startTraceSession } from "../core/observability/lifecycleTrace";

const tempDirs: string[] = [];

after(() => {
  resetTraceState();
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function counts(partial: Partial<InterpretedSummary> & { testName?: string; outcome?: InterpretedSummary["results"][number]["outcome"] }): InterpretedSummary {
  const outcome = partial.outcome ?? "passed";
  const results = partial.results ?? [
    { testName: partial.testName ?? "Feature.Scenario", outcome },
  ];
  return {
    total: partial.total ?? results.length,
    passed: partial.passed ?? results.filter((row) => row.outcome === "passed").length,
    failed: partial.failed ?? results.filter((row) => row.outcome === "failed").length,
    skipped: partial.skipped ?? 0,
    results,
  };
}

function trxOk(name = "FromTrx"): TrxInterpretation {
  return { state: "ok", path: "/tmp/bdd-pilot-1.trx", summary: counts({ testName: name, outcome: "passed" }) };
}

function cucumber(mtimeMs: number | undefined, name = "FromCucumber", outcome: "passed" | "failed" = "failed") {
  return {
    relativePath: "TestResults/cucumber.json",
    mtimeMs,
    summary: counts({ testName: name, outcome, total: 1 }),
  };
}

describe("acceptResultArtifacts", () => {
  it("accepts a usable TRX and keeps its rows when a contradictory cucumber is present", () => {
    const decision = acceptResultArtifacts({
      context: { mode: "run", startedAt: 50 },
      trx: trxOk("Provenance A"),
      cucumber: cucumber(1, "ORACLE-CUCUMBER-STALE", "failed"),
    });
    assert.strictEqual(decision.decision, "accept");
    if (decision.decision !== "accept") {
      return;
    }
    assert.strictEqual(decision.reason, "trx-usable");
    assert.strictEqual(decision.authority, "trx");
    assert.strictEqual(decision.source, "merged");
    assert.strictEqual(decision.summary.passed, 1);
    assert.strictEqual(decision.summary.failed, 0);
    assert.strictEqual(decision.summary.results[0]?.testName, "Provenance A");
  });

  it("labels a usable TRX as trx when no cucumber was parsed", () => {
    const decision = acceptResultArtifacts({
      context: { mode: "restore" },
      trx: trxOk(),
    });
    assert.strictEqual(decision.decision, "accept");
    if (decision.decision !== "accept") {
      return;
    }
    assert.strictEqual(decision.source, "trx");
    assert.strictEqual(decision.authority, "trx");
  });

  it("keeps the merged label when the parsed cucumber has total 0", () => {
    const decision = acceptResultArtifacts({
      context: { mode: "run", startedAt: 10 },
      trx: trxOk("Kept"),
      cucumber: {
        relativePath: "TestResults/cucumber.json",
        mtimeMs: 0,
        summary: { total: 0, passed: 0, failed: 0, skipped: 0, results: [] },
      },
    });
    assert.strictEqual(decision.decision, "accept");
    if (decision.decision !== "accept") {
      return;
    }
    assert.strictEqual(decision.source, "merged");
    assert.strictEqual(decision.summary.results[0]?.testName, "Kept");
  });

  it("rejects a prior cucumber and accepts one at or after the run clock, including a future mtime", () => {
    const prior = acceptResultArtifacts({
      context: { mode: "run", startedAt: 1_000 },
      trx: { state: "missing" },
      cucumber: cucumber(999),
    });
    const same = acceptResultArtifacts({
      context: { mode: "run", startedAt: 1_000 },
      trx: { state: "missing" },
      cucumber: cucumber(1_000, "Same"),
    });
    const future = acceptResultArtifacts({
      context: { mode: "run", startedAt: 1_000 },
      trx: { state: "empty" },
      cucumber: cucumber(9_000, "Future"),
    });
    assert.strictEqual(prior.decision, "reject");
    if (prior.decision === "reject") {
      assert.strictEqual(prior.reason, "stale-cucumber");
      assert.strictEqual(prior.authority, "none");
    }
    assert.strictEqual(same.decision, "accept");
    assert.strictEqual(future.decision, "accept");
    if (future.decision === "accept") {
      assert.strictEqual(future.authority, "cucumber");
      assert.strictEqual(future.source, "cucumber");
      assert.strictEqual(future.reason, "cucumber-during-run");
    }
  });

  it("rejects the fallback when the clock or the mtime is missing or not a finite timestamp", () => {
    const cases: Array<{ startedAt?: number; mtimeMs?: number; reason: string }> = [
      { mtimeMs: 10, reason: "cucumber-without-clock" },
      { startedAt: Number.NaN, mtimeMs: 10, reason: "cucumber-without-clock" },
      { startedAt: Number.POSITIVE_INFINITY, mtimeMs: 10, reason: "cucumber-without-clock" },
      { startedAt: -1, mtimeMs: 10, reason: "cucumber-without-clock" },
      { startedAt: 10, reason: "cucumber-mtime-unavailable" },
      { startedAt: 10, mtimeMs: Number.NaN, reason: "cucumber-mtime-unavailable" },
      { startedAt: 10, mtimeMs: Number.POSITIVE_INFINITY, reason: "cucumber-mtime-unavailable" },
      { startedAt: 10, mtimeMs: -5, reason: "cucumber-mtime-unavailable" },
    ];
    for (const item of cases) {
      const decision = acceptResultArtifacts({
        context: { mode: "run", startedAt: item.startedAt },
        trx: { state: "parse-error" },
        cucumber: cucumber(item.mtimeMs),
      });
      assert.strictEqual(decision.decision, "reject", item.reason);
      if (decision.decision === "reject") {
        assert.strictEqual(decision.reason, item.reason);
      }
    }
  });

  it("does not treat a total-0 cucumber as a usable fallback", () => {
    const decision = acceptResultArtifacts({
      context: { mode: "run", startedAt: 10 },
      trx: { state: "missing" },
      cucumber: {
        relativePath: "cucumber.json",
        mtimeMs: 10,
        summary: { total: 0, passed: 0, failed: 0, skipped: 0, results: [] },
      },
    });
    assert.deepStrictEqual(decision, {
      decision: "reject",
      reason: "no-evidence",
      authority: "none",
    });
  });

  it("names an unusable TRX when nothing else can be published", () => {
    assert.strictEqual(
      acceptResultArtifacts({ context: { mode: "run" }, trx: { state: "absent" } }).reason,
      "no-evidence",
    );
    assert.strictEqual(
      acceptResultArtifacts({ context: { mode: "run", startedAt: 1 }, trx: { state: "empty" } }).reason,
      "trx-empty",
    );
    assert.strictEqual(
      acceptResultArtifacts({ context: { mode: "run", startedAt: 1 }, trx: { state: "parse-error" } }).reason,
      "trx-unreadable",
    );
  });

  it("restores only a usable TRX", () => {
    for (const trx of [
      { state: "missing" } as const,
      { state: "empty" } as const,
      { state: "parse-error" } as const,
    ]) {
      const decision = acceptResultArtifacts({
        context: { mode: "restore", startedAt: 5_000 },
        trx,
        cucumber: cucumber(9_000, "ShouldNotRestore", "passed"),
      });
      assert.strictEqual(decision.decision, "reject");
      if (decision.decision === "reject") {
        assert.strictEqual(decision.reason, "restore-requires-trx");
      }
    }
  });
});

describe("loadRunResults acceptance", () => {
  function project(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-pilot-accept-"));
    tempDirs.push(dir);
    return dir;
  }

  function write(dir: string, rel: string, body: string, mtimeMs?: number): string {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, "utf8");
    if (mtimeMs !== undefined) {
      const seconds = mtimeMs / 1000;
      fs.utimesSync(file, seconds, seconds);
    }
    return file;
  }

  it("keeps the first parsed cucumber, even when its total is 0, and does not read a later one", () => {
    const dir = project();
    write(dir, "CucumberResults.json", "[]", 5_000);
    write(
      dir,
      "TestResults/cucumber.json",
      JSON.stringify([
        {
          name: "Later",
          elements: [{ type: "scenario", name: "Ignored", steps: [{ result: { status: "failed" } }] }],
        },
      ]),
      5_000,
    );
    const trx = write(dir, "TestResults/bdd-pilot-1.trx", passedTrx("Kept by TRX"));
    const withTrx = loadRunResults(dir, trx, { mode: "run", startedAt: 1 });
    const withSummary = acceptedSummary(withTrx);
    assert.strictEqual(withTrx.decision, "accept");
    assert.strictEqual(withSummary, withTrx.decision === "accept" ? withTrx.summary : undefined);
    assert.strictEqual(withSummary?.source, "merged");
    assert.strictEqual(withSummary?.results[0]?.testName, "Kept by TRX");
    assert.strictEqual(withSummary?.failed, 0);

    const withoutTrx = loadRunResults(dir, path.join(dir, "TestResults/missing.trx"), {
      mode: "run",
      startedAt: 1,
    });
    assert.strictEqual(withoutTrx.decision, "reject");
    assert.strictEqual(acceptedSummary(withoutTrx), undefined);
  });

  it("rejects an older cucumber on disk and accepts one stamped at the run clock", () => {
    const dir = project();
    const trx = path.join(dir, "TestResults/bdd-pilot-9.trx");
    write(dir, "TestResults/cucumber.json", passedCucumber("Old"), 1_000);
    const stale = loadRunResults(dir, trx, { mode: "run", startedAt: 5_000 });
    assert.strictEqual(stale.decision, "reject");
    assert.strictEqual(acceptedSummary(stale), undefined);
    write(dir, "TestResults/cucumber.json", passedCucumber("Fresh"), 5_000);
    const accepted = loadRunResults(dir, trx, { mode: "run", startedAt: 5_000 });
    const acceptedView = acceptedSummary(accepted);
    assert.strictEqual(accepted.decision, "accept");
    assert.strictEqual(acceptedView?.source, "cucumber");
    assert.strictEqual(acceptedView?.results[0]?.testName, "Lane.Fresh");
    const withoutClock = loadRunResults(dir, trx, { mode: "run" });
    assert.strictEqual(withoutClock.decision, "reject");
    assert.strictEqual(acceptedSummary(withoutClock), undefined);
  });

  it("does not restore from an empty TRX, an unreadable TRX, or a missing TRX", () => {
    const dir = project();
    write(dir, "TestResults/cucumber.json", passedCucumber("Nope"), Date.now() + 60_000);
    const empty = write(dir, "TestResults/empty.trx", "<TestRun><Results></Results></TestRun>");
    const broken = write(dir, "TestResults/broken.trx", "<?xml version=\"1.0\"?><TestRun><Results><UnitTestResult testName=\"A\"");
    const emptyDecision = loadRunResults(dir, empty, { mode: "restore" });
    const brokenDecision = loadRunResults(dir, broken, { mode: "restore" });
    const absentDecision = loadRunResults(dir, path.join(dir, "TestResults/absent.trx"), {
      mode: "restore",
    });
    assert.strictEqual(emptyDecision.decision, "reject");
    assert.strictEqual(brokenDecision.decision, "reject");
    assert.strictEqual(absentDecision.decision, "reject");
    assert.strictEqual(acceptedSummary(emptyDecision), undefined);
    assert.strictEqual(acceptedSummary(brokenDecision), undefined);
    assert.strictEqual(acceptedSummary(absentDecision), undefined);
    const usable = write(dir, "TestResults/ok.trx", passedTrx("Historical"));
    const restored = loadRunResults(dir, usable, { mode: "restore" });
    const restoredView = acceptedSummary(restored);
    assert.strictEqual(restored.decision, "accept");
    assert.strictEqual(restoredView?.source, "merged");
    assert.strictEqual(restoredView?.results[0]?.testName, "Historical");
  });

  it("records the acceptance decision on the trace and still returns a result if the sink throws", () => {
    const dir = project();
    const lines: string[] = [];
    startTraceSession((line) => lines.push(line));
    const summary = loadRunResults(dir, path.join(dir, "none.trx"), { mode: "run", startedAt: 10 });
    resetTraceState();
    assert.strictEqual(summary.decision, "reject");
    assert.strictEqual(acceptedSummary(summary), undefined);
    const event = JSON.parse(lines[0] ?? "{}") as { event?: string; acceptance?: string; acceptanceReason?: string };
    assert.strictEqual(event.event, "results.loaded");
    assert.strictEqual(event.acceptance, "reject");
    assert.strictEqual(event.acceptanceReason, "no-evidence");

    startTraceSession(() => {
      throw new Error("channel closed");
    });
    const still = loadRunResults(dir, path.join(dir, "none.trx"));
    resetTraceState();
    assert.strictEqual(still.decision, "reject");
    assert.strictEqual(acceptedSummary(still), undefined);
  });
});

function passedTrx(testName: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<TestRun>
  <Results>
    <UnitTestResult testName="${testName}" outcome="Passed" duration="00:00:00.0100000"></UnitTestResult>
  </Results>
</TestRun>`;
}

function passedCucumber(name: string): string {
  return JSON.stringify([
    {
      name: "Lane",
      elements: [{ type: "scenario", name, steps: [{ result: { status: "passed", duration: 1_000_000 } }] }],
    },
  ]);
}
