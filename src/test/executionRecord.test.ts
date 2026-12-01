import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { describe, it } from "node:test";
import { mapHistoryEntry, mapLastRun } from "../api/pilotRunApiMapper";
import { FeatureInfo, ScenarioInfo } from "../core/gherkin/model";
import { evidenceNotBefore, publicationFromFields } from "../core/results/resultEvidence";
import {
  admitExecution,
  attachInvocationClock,
  fromHistoryEntry,
  projectFailure,
  projectSession,
  sealExecution,
  SentSelection,
  toHistoryEntry,
  type OpenExecutionContext,
} from "../core/results/executionRecord";
import { ResultAcceptance } from "../core/results/resultAcceptance";
import { RunHistoryEntry } from "../core/results/runHistory";
import { parseTrx } from "../core/results/trxParser";
import { RunTarget } from "../core/runner/runTarget";
import { SelectionStrategy } from "../core/runner/selectionResolver";

const ID_A = "e0123456789abcdef";
const ID_B = "e0fedcba987654321";
const FIXTURE = path.join(__dirname, "../..", "src/test/fixtures/trx/minimal-failed.trx");
const CLASSIFIED = path.join(__dirname, "../..", "src/test/fixtures/trx/classified-failures.trx");

const feature: FeatureInfo = {
  name: "Smoke",
  filePath: "/repo/Features/Smoke.feature",
  tags: [],
  scenarios: [],
};

const scenario: ScenarioInfo = { name: "System is ready", tags: [], line: 4, isOutline: false };

function target(): RunTarget {
  return { kind: "scenario", feature, scenario };
}

function strategy(overrides: Partial<SelectionStrategy> = {}): SelectionStrategy {
  return {
    precision: "specific",
    scope: "known",
    runner: "vstest",
    vstestFilter: "FullyQualifiedName~SmokeFeature.SystemIsReady",
    mtp: { mode: "legacy" },
    ...overrides,
  };
}

function sent(overrides: Partial<SentSelection> = {}): SentSelection {
  return {
    vstestFilter: "FullyQualifiedName~SmokeFeature.SystemIsReady",
    mtp: { mode: "legacy" },
    trxPath: "/repo/TestResults/bdd-pilot.trx",
    ...overrides,
  };
}

function opened(id = ID_A, prior?: string, resolved = strategy()): OpenExecutionContext {
  return admitExecution({
    executionId: id,
    projectKey: "aaaaaaaaaaaaaaaa/Smoke.csproj",
    projectLabel: "Smoke.csproj",
    priorExecutionId: prior,
    requested: {
      origin: "command",
      runKind: "run",
      stage: "test",
      mode: "parallel",
      scopeLabels: ["Smoke · System is ready"],
      targets: [target()],
      rawFilter: "FullyQualifiedName~SmokeFeature.SystemIsReady",
    },
    resolved,
  });
}

function acceptance(): Extract<ResultAcceptance, { decision: "accept" }> {
  const summary = parseTrx(fs.readFileSync(FIXTURE, "utf8"));
  return {
    decision: "accept",
    reason: "trx-usable",
    authority: "trx",
    source: "trx",
    authorityPath: "TestResults/minimal-failed.trx",
    summary: { ...summary, source: "trx" },
  };
}

describe("execution record", () => {
  it("seals an accepted run and round-trips the same publication", () => {
    const accepted = acceptance();
    const context = opened();
    attachInvocationClock(context, 1_700_000_000_000, sent());
    const seal = sealExecution(context, {
      finishedAt: 1_700_000_000_500,
      exitCode: 1,
      canceled: false,
      summary: accepted.summary,
      scenarios: [
        {
          featurePath: feature.filePath,
          scenarioLine: 4,
          scenarioName: scenario.name,
          outcome: "failed",
          errorMessage: "Expected true but was false",
        },
      ],
      diagnostics: [{ code: "PENDING_STEPS", severity: "warning", title: "Pending steps", detail: "one" }],
      publication: {
        publication: "accepted",
        authority: "trx",
        source: "trx",
        reason: "trx-usable",
        authorityPath: "TestResults/minimal-failed.trx",
      },
      acceptance: accepted,
    });

    assert.strictEqual(seal.kind, "recorded");
    if (seal.kind !== "recorded") {
      return;
    }
    assert.strictEqual(seal.record.published.publication, "accepted");
    assert.strictEqual(seal.record.observed.counts.failed, 1);
    assert.strictEqual(seal.record.observed.counts.total, 2);
    assert.strictEqual(seal.record.observed.durationMs, 500);
    assert.strictEqual(seal.record.attributed.method, "matcher-v1");
    const entry = toHistoryEntry(seal.record);
    const again = publicationFromFields(entry);
    assert.deepStrictEqual(again, seal.record.published);
    const durable = fromHistoryEntry(entry);
    assert.strictEqual(durable?.publication?.publication, "accepted");
    assert.strictEqual(durable?.precision, "specific");
    assert.strictEqual(durable?.attribution, "matcher-v1");
    assert.strictEqual(durable?.projectKey, "aaaaaaaaaaaaaaaa/Smoke.csproj");
    assert.strictEqual(durable?.targetKeys?.[0]?.kind, "scenario");
    assert.strictEqual(durable?.diagnostics?.[0]?.code, "PENDING_STEPS");
    assert.strictEqual(entry.requestedFilter, undefined);
  });

  it("seals a debug finish as completed and a debug finish without a summary as unrecorded", () => {
    const context = opened();
    context.requested.runKind = "debug";
    attachInvocationClock(context, 1_700_000_010_000, sent());
    const accepted = acceptance();
    const recorded = sealExecution(context, {
      finishedAt: 1_700_000_011_000,
      exitCode: 0,
      canceled: false,
      summary: accepted.summary,
      scenarios: [],
      diagnostics: [],
      publication: {
        publication: "accepted",
        authority: "trx",
        source: "trx",
        reason: "trx-usable",
      },
      acceptance: accepted,
    });
    assert.strictEqual(recorded.kind, "recorded");
    if (recorded.kind === "recorded") {
      assert.strictEqual(recorded.record.status, "completed");
      assert.strictEqual(toHistoryEntry(recorded.record).runKind, "debug");
    }

    const bare = opened(ID_B);
    bare.requested.runKind = "debug";
    attachInvocationClock(bare, 1_700_000_020_000, sent());
    const unrecorded = sealExecution(bare, {
      finishedAt: 1_700_000_020_100,
      exitCode: 1,
      canceled: false,
      scenarios: [{ featurePath: "", scenarioLine: 0, scenarioName: "invented", outcome: "failed" }],
      diagnostics: [],
    });
    assert.deepStrictEqual(unrecorded, { kind: "unrecorded", executionId: ID_B, reason: "no-summary" });
  });

  it("keeps a cancellation without evidence unrecorded and records partial-live from the live counters", () => {
    const context = opened();
    attachInvocationClock(context, 1_700_000_030_000, sent());
    const rejected: ResultAcceptance = { decision: "reject", reason: "no-evidence", authority: "none" };
    const none = sealExecution(context, {
      finishedAt: 1_700_000_030_100,
      exitCode: null,
      canceled: true,
      live: { completed: 0, passed: 0, failed: 0, skipped: 0 },
      scenarios: [],
      diagnostics: [],
      acceptance: rejected,
    });
    assert.deepStrictEqual(none, { kind: "unrecorded", executionId: ID_A, reason: "no-evidence" });

    const partial = sealExecution(context, {
      finishedAt: 1_700_000_030_200,
      exitCode: null,
      canceled: true,
      live: { completed: 1, passed: 1, failed: 0, skipped: 0 },
      scenarios: [{ featurePath: feature.filePath, scenarioLine: 4, scenarioName: "should not stick", outcome: "failed" }],
      diagnostics: [],
      publication: { publication: "partial-live" },
      acceptance: rejected,
    });
    assert.strictEqual(partial.kind, "recorded");
    if (partial.kind !== "recorded") {
      return;
    }
    assert.strictEqual(partial.record.status, "canceled");
    assert.strictEqual(partial.record.published.publication, "partial-live");
    assert.strictEqual(partial.record.attributed.method, "none");
    assert.deepStrictEqual(partial.record.attributed.scenarios, []);
    assert.strictEqual(partial.record.observed.counts.passed, 1);
    assert.strictEqual(partial.record.observed.counts.total, 1);
    assert.strictEqual("source" in partial.record.published, false);
  });

  it("keeps the accepted summary when a cancellation also has live counters", () => {
    const accepted = acceptance();
    const context = opened();
    attachInvocationClock(context, 1_700_000_040_000, sent());
    const seal = sealExecution(context, {
      finishedAt: 1_700_000_040_100,
      exitCode: null,
      canceled: true,
      summary: accepted.summary,
      live: { completed: 9, passed: 9, failed: 0, skipped: 0 },
      scenarios: [
        {
          featurePath: feature.filePath,
          scenarioLine: 4,
          scenarioName: scenario.name,
          outcome: "failed",
          rowIndex: undefined,
        },
      ],
      diagnostics: [],
      publication: {
        publication: "accepted",
        authority: "trx",
        source: "trx",
        reason: "trx-usable",
      },
      acceptance: accepted,
    });
    assert.strictEqual(seal.kind, "recorded");
    if (seal.kind !== "recorded") {
      return;
    }
    assert.strictEqual(seal.record.status, "canceled");
    assert.strictEqual(seal.record.observed.counts.failed, 1);
    assert.strictEqual(seal.record.observed.counts.total, 2);
    assert.strictEqual(seal.record.attributed.scenarios[0]?.scenarioName, scenario.name);
    assert.strictEqual(seal.record.attributed.scenarios[0]?.rowIndex, undefined);
    assert.strictEqual("pickleIndex" in seal.record.attributed.scenarios[0], false);
  });

  it("keeps two invocation clocks independent", () => {
    const first = opened(ID_A);
    const second = opened(ID_B);
    attachInvocationClock(first, 1_700_000_050_000, sent());
    attachInvocationClock(second, 1_700_000_080_000, sent({ trxPath: "/repo/TestResults/other.trx" }));
    const accepted = acceptance();
    const sealedFirst = sealExecution(first, {
      finishedAt: 1_700_000_050_400,
      exitCode: 1,
      canceled: false,
      summary: accepted.summary,
      scenarios: [],
      diagnostics: [],
      publication: { publication: "accepted", authority: "trx", source: "trx", reason: "trx-usable" },
      acceptance: accepted,
    });
    assert.strictEqual(second.startedAt, 1_700_000_080_000);
    assert.strictEqual(second.executionId, ID_B);
    const sealedSecond = sealExecution(second, {
      finishedAt: 1_700_000_080_250,
      exitCode: 0,
      canceled: false,
      summary: accepted.summary,
      scenarios: [],
      diagnostics: [],
      publication: { publication: "accepted", authority: "trx", source: "trx", reason: "trx-usable" },
      acceptance: accepted,
    });
    assert.strictEqual(sealedFirst.kind, "recorded");
    assert.strictEqual(sealedSecond.kind, "recorded");
    if (sealedFirst.kind !== "recorded" || sealedSecond.kind !== "recorded") {
      return;
    }
    assert.strictEqual(sealedFirst.record.observed.startedAt, 1_700_000_050_000);
    assert.strictEqual(sealedFirst.record.observed.durationMs, 400);
    assert.strictEqual(sealedSecond.record.observed.durationMs, 250);
    assert.notStrictEqual(
      evidenceNotBefore(sealedFirst.record.observed.startedAt),
      evidenceNotBefore(sealedSecond.record.observed.startedAt),
    );
    second.startedAt = 1;
    assert.strictEqual(sealedFirst.record.executionId, ID_A);
    assert.strictEqual(sealedFirst.record.observed.startedAt, 1_700_000_050_000);
  });

  it("does not share targets, arguments, rows, or diagnostics with the caller", () => {
    const resolved = strategy({
      precision: "approximate",
      reason: "namespace-unknown",
      mtp: { mode: "resolved", args: ["--filter", "Name=Smoke"] },
    });
    const args = resolved.mtp.mode === "resolved" ? resolved.mtp.args : [];
    const rows = [
      {
        featurePath: feature.filePath,
        scenarioLine: 4,
        scenarioName: scenario.name,
        outcome: "failed" as const,
        errorMessage: "Expected true but was false",
        rowIndex: 2,
      },
    ];
    const diagnostics = [{ code: "BUILD", severity: "error" as const, title: "build failed", detail: "disk" }];
    const requestedTarget = target();
    const context = admitExecution({
      executionId: ID_A,
      projectKey: "aaaaaaaaaaaaaaaa/Smoke.csproj",
      projectLabel: "Smoke.csproj",
      requested: {
        runKind: "run",
        stage: "test",
        mode: "parallel",
        scopeLabels: ["Smoke"],
        targets: [requestedTarget],
        rawFilter: "not-the-clause",
      },
      resolved,
    });
    attachInvocationClock(context, 1_700_000_060_000, sent({ mtp: { mode: "resolved", args: ["--filter", "Name=Smoke"] } }));
    const accepted = acceptance();
    const seal = sealExecution(context, {
      finishedAt: 1_700_000_060_100,
      exitCode: 1,
      canceled: false,
      summary: accepted.summary,
      scenarios: rows,
      diagnostics,
      publication: { publication: "accepted", authority: "trx", source: "trx", reason: "trx-usable" },
      acceptance: accepted,
    });
    assert.strictEqual(seal.kind, "recorded");
    if (seal.kind !== "recorded") {
      return;
    }
    if (requestedTarget.kind === "scenario") {
      requestedTarget.feature.name = "mutated";
      requestedTarget.scenario.line = 99;
    }
    try {
    args.push("--mutated");
    rows[0].errorMessage = "changed";
    rows[0].rowIndex = 9;
    diagnostics[0].title = "changed";
    if (context.sent?.mtp.mode === "resolved") {
      context.sent.mtp.args.push("--later");
    }
    assert.strictEqual(seal.record.requested.targetKeys[0]?.kind, "scenario");
    assert.deepStrictEqual(
      seal.record.sent.mtp.mode === "resolved" ? seal.record.sent.mtp.args : [],
      ["--filter", "Name=Smoke"],
    );
    assert.strictEqual(seal.record.attributed.scenarios[0]?.errorMessage, "Expected true but was false");
    assert.strictEqual(seal.record.attributed.scenarios[0]?.rowIndex, 2);
    assert.strictEqual(seal.record.diagnostics[0]?.title, "build failed");
    assert.strictEqual(seal.record.requested.requestedFilter, "not-the-clause");
    assert.throws(() => {
      seal.record.observed.counts.passed = 99;
    });
    assert.throws(() => {
      seal.record.attributed.scenarios.push(rows[0]);
    });
    assert.strictEqual(seal.record.observed.counts.passed, accepted.summary.passed);
    } finally {
      feature.name = "Smoke";
      scenario.line = 4;
    }
  });

  it("redacts secrets in sealed diagnostics and scenario errors", () => {
    const context = opened();
    attachInvocationClock(context, 1_700_000_070_000, sent());
    const accepted = acceptance();
    const seal = sealExecution(context, {
      finishedAt: 1_700_000_070_100,
      exitCode: 1,
      canceled: false,
      summary: accepted.summary,
      scenarios: [
        {
          featurePath: feature.filePath,
          scenarioLine: 4,
          scenarioName: scenario.name,
          outcome: "failed",
          errorMessage: "CLIENT_SECRET=super-secret",
        },
      ],
      diagnostics: [
        { code: "CONFIG", severity: "error", title: "password=hunter2", detail: "token=abc" },
      ],
      publication: { publication: "accepted", authority: "trx", source: "trx", reason: "trx-usable" },
      acceptance: accepted,
    });
    assert.strictEqual(seal.kind, "recorded");
    if (seal.kind !== "recorded") {
      return;
    }
    const entry = toHistoryEntry(seal.record);
    assert.ok(!JSON.stringify(entry).includes("super-secret"));
    assert.ok(!JSON.stringify(entry).includes("hunter2"));
    assert.ok(!JSON.stringify(entry).includes("token=abc"));
    assert.match(entry.scenarios[0]?.errorMessage ?? "", /REDACTED/);
    assert.match(entry.diagnostics?.[0]?.title ?? "", /REDACTED/);
  });

  it("reads a legacy entry as unknown and drops contradictory fields", () => {
    const legacy: RunHistoryEntry = {
      id: "run-legacy",
      timestamp: 10,
      stage: "test",
      mode: "parallel",
      passed: 0,
      failed: 1,
      skipped: 0,
      total: 1,
      scenarios: [
        { featurePath: "/repo/A.feature", scenarioLine: 3, scenarioName: "Pay", outcome: "failed" },
      ],
      priorExecutionId: "run-older",
    };
    const facts = fromHistoryEntry(legacy);
    assert.strictEqual(facts?.id, "run-legacy");
    assert.strictEqual(facts?.precision, undefined);
    assert.strictEqual(facts?.attribution, undefined);
    assert.strictEqual(facts?.projectKey, undefined);
    assert.strictEqual(facts?.targetKeys, undefined);
    assert.strictEqual(facts?.priorExecutionId, undefined);
    assert.strictEqual(facts?.scenarios[0]?.rowIndex, undefined);

    const contradictory = fromHistoryEntry({
      ...legacy,
      id: ID_A,
      publication: "partial-live",
      source: "trx",
      authority: "trx",
      acceptanceReason: "trx-usable",
      attribution: "matcher-v1",
      precision: "approximate",
      mtpMode: "resolved",
      mtpArgs: [],
      diagnostics: [{ code: "X", severity: "fatal" as "error", title: "x" }],
      targetKeys: [{ kind: "scenario", path: "/repo/A.feature", name: "Pay" } as never],
    });
    assert.strictEqual(contradictory?.publication?.publication, "partial-live");
    assert.strictEqual(contradictory?.publication && "source" in contradictory.publication, false);
    assert.strictEqual(contradictory?.attribution, undefined);
    assert.strictEqual(contradictory?.precision, undefined);
    assert.strictEqual(contradictory?.mtpMode, undefined);
    assert.strictEqual(contradictory?.diagnostics, undefined);
    assert.strictEqual(contradictory?.targetKeys, undefined);
  });

  it("copies priorExecutionId only from an admission id", () => {
    const context = opened(ID_B, ID_A);
    attachInvocationClock(context, 1_700_000_090_000, sent());
    const accepted = acceptance();
    const seal = sealExecution(context, {
      finishedAt: 1_700_000_090_100,
      exitCode: 1,
      canceled: false,
      summary: accepted.summary,
      scenarios: [],
      diagnostics: [],
      publication: { publication: "accepted", authority: "trx", source: "trx", reason: "trx-usable" },
      acceptance: accepted,
    });
    assert.strictEqual(seal.kind, "recorded");
    if (seal.kind === "recorded") {
      assert.strictEqual(toHistoryEntry(seal.record).priorExecutionId, ID_A);
    }
    assert.throws(() => opened(ID_A, "run-legacy"));
  });

  it("projects session and failure facts from the record clock and counts", () => {
    const accepted = acceptance();
    const context = opened();
    attachInvocationClock(context, 1_700_000_100_000, sent());
    const seal = sealExecution(context, {
      finishedAt: 1_700_000_100_800,
      exitCode: 1,
      canceled: false,
      summary: accepted.summary,
      scenarios: [
        {
          featurePath: feature.filePath,
          scenarioLine: 4,
          scenarioName: scenario.name,
          outcome: "failed",
          errorMessage: "Expected true but was false",
        },
      ],
      diagnostics: [],
      publication: { publication: "accepted", authority: "trx", source: "trx", reason: "trx-usable" },
      acceptance: accepted,
    });
    assert.strictEqual(seal.kind, "recorded");
    if (seal.kind !== "recorded") {
      return;
    }
    const session = projectSession(seal.record, {
      projectDir: "/repo",
      exitCode: 1,
      evidence: [],
      diagnostics: [],
    });
    assert.strictEqual(session.timestamp, seal.record.finishedAt);
    assert.strictEqual(session.summary.failed, 1);
    assert.strictEqual(session.summary.total, 2);
    assert.strictEqual(session.executionId, ID_A);
    const failure = projectFailure(seal.record, {
      projectDir: "/repo",
      exitCode: 1,
      outputForAnalysis: "CLIENT_SECRET=still-here",
      evidence: [],
    });
    assert.strictEqual(failure.timestamp, seal.record.finishedAt);
    assert.strictEqual(failure.summary.passed, accepted.summary.passed);
    assert.strictEqual(failure.failedScenarios[0]?.scenarioName, scenario.name);
  });

  it("keeps the public run DTOs on the v1 keys", () => {
    const accepted = acceptance();
    const context = opened(ID_B, ID_A);
    attachInvocationClock(context, 1_700_000_110_000, sent({
      mtp: { mode: "resolved", args: ["--filter", "Name=Smoke"] },
    }));
    const seal = sealExecution(context, {
      finishedAt: 1_700_000_110_100,
      exitCode: 1,
      canceled: false,
      summary: accepted.summary,
      scenarios: [
        {
          featurePath: feature.filePath,
          scenarioLine: 4,
          scenarioName: scenario.name,
          outcome: "failed",
          rowIndex: 3,
        },
      ],
      diagnostics: [{ code: "BUILD", severity: "error", title: "build", detail: "disk" }],
      publication: { publication: "accepted", authority: "trx", source: "trx", reason: "trx-usable" },
      acceptance: accepted,
    });
    assert.strictEqual(seal.kind, "recorded");
    if (seal.kind !== "recorded") {
      return;
    }
    const forbidden = [
      "precision",
      "rowIndex",
      "diagnostics",
      "targetKeys",
      "attribution",
      "requestedFilter",
      "mtpArgs",
      "priorExecutionId",
    ];
    const historyDto = mapHistoryEntry(toHistoryEntry(seal.record));
    const lastRunDto = mapLastRun(projectSession(seal.record, {
      projectDir: "/repo",
      exitCode: 1,
      evidence: [],
      diagnostics: [{ code: "BUILD", severity: "error", title: "build", hint: "hint", detail: "disk" }],
    }));
    const historyKeys = new Set(Object.keys(historyDto));
    const lastRunKeys = new Set(Object.keys(lastRunDto));
    for (const key of forbidden) {
      assert.strictEqual(historyKeys.has(key), false, key);
      if (key !== "diagnostics") {
        assert.strictEqual(lastRunKeys.has(key), false, key);
      }
    }
    assert.strictEqual(lastRunKeys.has("executionId"), false);
    assert.strictEqual(JSON.stringify(historyDto).includes("\"rowIndex\""), false);
  });

  it("adds a bounded amount of JSON for the new facts on classified-failures", () => {
    const parsed = parseTrx(fs.readFileSync(CLASSIFIED, "utf8"));
    const context = opened();
    attachInvocationClock(context, 1_700_000_120_000, sent());
    const seal = sealExecution(context, {
      finishedAt: 1_700_000_120_100,
      exitCode: 1,
      canceled: false,
      summary: parsed,
      scenarios: parsed.results.map((result) => ({
        featurePath: feature.filePath,
        scenarioLine: 1,
        scenarioName: result.testName,
        outcome: result.outcome,
        ...(result.errorMessage ? { errorMessage: result.errorMessage } : {}),
      })),
      diagnostics: [{ code: "PENDING_STEPS", severity: "warning", title: "Pending", detail: "steps" }],
      publication: { publication: "accepted", authority: "trx", source: "trx", reason: "trx-usable" },
    });
    assert.strictEqual(seal.kind, "recorded");
    if (seal.kind !== "recorded") {
      return;
    }
    const entry = toHistoryEntry(seal.record);
    const withFacts = JSON.stringify(entry);
    const stripped = { ...entry } as RunHistoryEntry;
    delete stripped.targetKeys;
    delete stripped.precision;
    delete stripped.reason;
    delete stripped.runner;
    delete stripped.mtpMode;
    delete stripped.mtpArgs;
    delete stripped.attribution;
    delete stripped.diagnostics;
    delete stripped.requestedFilter;
    delete stripped.priorExecutionId;
    const delta = withFacts.length - JSON.stringify(stripped).length;
    const withResults = JSON.stringify({ ...entry, results: parsed.results }).length;
    assert.ok(delta > 0);
    assert.ok(delta < 2000, `new-fact JSON delta ${delta} is not a few hundred bytes`);
    assert.ok(withResults > withFacts.length + 1000);
  });

  it("keeps approximation and an accepted TRX together on the same history entry", () => {
    const entry: RunHistoryEntry = {
      id: "approx",
      timestamp: 10,
      stage: "dev",
      mode: "parallel",
      passed: 1,
      failed: 0,
      skipped: 0,
      total: 1,
      scenarios: [],
      precision: "approximate",
      reason: "row-unmodified",
      publication: "accepted",
      authority: "trx",
      source: "trx",
      acceptanceReason: "trx-usable",
      attribution: "reconciliation-v1",
    };
    const facts = fromHistoryEntry(entry);
    assert.strictEqual(facts?.precision, "approximate");
    assert.strictEqual(facts?.reason, "row-unmodified");
    assert.strictEqual(facts?.publication?.publication, "accepted");
    if (facts?.publication?.publication === "accepted") {
      assert.strictEqual(facts.publication.reason, "trx-usable");
      assert.strictEqual(facts.publication.source, "trx");
    }
  });

  it("refuses to seal a context that was never given a clock", () => {
    const context = opened();
    assert.throws(() =>
      sealExecution(context, {
        finishedAt: 1,
        exitCode: null,
        canceled: true,
        scenarios: [],
        diagnostics: [],
      }),
    );
  });
});
