import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { performance } from "perf_hooks";
import { describe, it } from "node:test";
import { buildScenarioTooltipMarkdown } from "../core/gherkin/treeLabels";
import { formatDeclaredOutlineMarkdown, readDeclaredOutline, TOOLTIP_MAX_CHARS } from "../core/gherkin/theoryKnowledge";
import { censusDeclaredOutline } from "../core/gherkin/theoryKnowledge";
import { parseFeature } from "../core/gherkin/parser";
import { FeatureInfo, ScenarioInfo } from "../core/gherkin/model";
import { outlineRowKey } from "../core/runner/runScope";
import { leafCompatible } from "../core/results/reconciliation";
import { fingerprintRow, sourceRevisionFromContents } from "../core/results/rowIdentity";
import { catalogFeaturePaths } from "../core/results/frozenCatalog";
import { readSourceRevision } from "../core/results/rowIdentity";
import {
  describeHistoricalRows,
  formatHistoricalOutlineMarkdown,
  formatHistoricalRowMarkdown,
  formatHistoricalTimestamp,
  HistoricalOutlineEvidence,
  openHistoricalPaint,
  paintOutline,
} from "../core/results/historicalTheory";
import { RUN_HISTORY_LIMIT, RunHistoryEntry, ScenarioRunRecord, trimHistory } from "../core/results/runHistory";
import { DeclaredOutline, DeclaredRow } from "../core/gherkin/theoryKnowledge";

const ROOT = path.join(__dirname, "../..");
const FEATURE = "/proj/Features/Pay.feature";
const REVISION = "a".repeat(64);
const PROJECT = "proj";

const feature: FeatureInfo = { name: "Pay", filePath: FEATURE, tags: [], scenarios: [] };
const scenario: ScenarioInfo = { name: "Pay", tags: [], line: 4, isOutline: true };

function row(index: number, values: readonly string[]): DeclaredRow {
  return {
    key: outlineRowKey(feature, scenario, index),
    fingerprint: fingerprintRow(["currency"], values),
    rowIndex: index,
    line: 10 + index,
    blockIndex: 0,
    headers: ["currency"],
    cells: [],
    exampleTags: [],
    provenance: "declared",
  };
}

function outline(rows: readonly DeclaredRow[], incomplete = false): DeclaredOutline {
  return {
    scenarioName: scenario.name,
    scenarioLine: scenario.line,
    isOutline: true,
    blocks: [],
    rows,
    parameters: [],
    parameterOccurrences: "unsupported",
    losses: [],
    incomplete,
  };
}

function record(target: DeclaredRow, outcome: ScenarioRunRecord["outcome"], durationMs?: number): ScenarioRunRecord {
  return {
    featurePath: FEATURE,
    scenarioLine: scenario.line,
    scenarioName: scenario.name,
    rowIndex: target.rowIndex,
    rowFingerprint: target.fingerprint,
    outcome,
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

function entry(partial: Partial<RunHistoryEntry> & Pick<RunHistoryEntry, "id" | "timestamp">): RunHistoryEntry {
  return {
    stage: "test",
    mode: "parallel",
    passed: 1,
    failed: 0,
    skipped: 0,
    total: 1,
    scenarios: [],
    status: "completed",
    projectKey: PROJECT,
    attribution: "reconciliation-v1",
    publication: "accepted",
    ...partial,
    reconciliation: {
      version: 1,
      evidence: "accepted-trx",
      integrity: "complete",
      scope: "known",
      canceled: (partial.status ?? "completed") === "canceled",
      sourceReview: "unchanged",
      sourceRevision: REVISION,
      residueTruncated: false,
      residueCounts: {
        notObserved: 0,
        ambiguous: 0,
        probable: 0,
        located: 0,
        insufficient: 0,
        unattributed: 0,
        unexpected: 0,
        outsideCatalog: 0,
      },
      residue: [],
      ...partial.reconciliation,
    },
  };
}

function projectRows(rows: readonly DeclaredRow[], history: readonly RunHistoryEntry[], sourceRevision: string | undefined = REVISION, projectKey: string | undefined = PROJECT) {
  return describeHistoricalRows({
    outline: outline(rows),
    featurePath: FEATURE,
    projectKey,
    sourceRevision,
    history,
  });
}

describe("historical theory", () => {
  const mxn = row(0, ["MXN"]);
  const usd = row(1, ["USD"]);

  it("counts a compatible observation and leaves the other row empty", () => {
    const evidence = projectRows([mxn, usd], [
      entry({ id: "a", timestamp: 10, scenarios: [record(mxn, "passed", 12)] }),
      entry({ id: "b", timestamp: 20, scenarios: [record(mxn, "failed", 4)] }),
      entry({ id: "c", timestamp: 30, scenarios: [record(mxn, "skipped", 0)] }),
    ]);
    const first = evidence.rows[0]!;
    assert.strictEqual(first.availability, "compatible");
    assert.strictEqual(first.observations, 3);
    assert.strictEqual(first.passed, 1);
    assert.strictEqual(first.failed, 1);
    assert.strictEqual(first.skipped, 1);
    assert.strictEqual(first.unknown, 0);
    assert.strictEqual(first.last?.outcome, "skipped");
    assert.strictEqual(first.last?.durationMs, 0);
    assert.strictEqual(first.durations, "complete");
    assert.strictEqual(first.durationMinMs, 0);
    assert.strictEqual(evidence.rows[1]?.observations, 0);
    assert.strictEqual(evidence.rows[1]?.availability, "none");
    assert.strictEqual(evidence.rowsWithEvidence, 1);
    assert.strictEqual(evidence.rowsWithoutEvidence, 1);
    const leafAgrees = leafCompatible(
      { key: mxn.key, rowIndex: 0, rowFingerprint: mxn.fingerprint },
      [{ key: mxn.key, featurePath: "", featureName: "", scenarioName: "", scenarioLine: 0, rowIndex: 0, rowFingerprint: mxn.fingerprint, expectedClass: "", expectedMethod: "" }],
    );
    assert.strictEqual(leafAgrees, true);
  });

  it("keeps unknown apart from skipped", () => {
    const evidence = projectRows([mxn], [entry({ id: "u", timestamp: 1, scenarios: [record(mxn, "unknown", 3)] })]);
    assert.strictEqual(evidence.rows[0]?.unknown, 1);
    assert.strictEqual(evidence.rows[0]?.skipped, 0);
  });

  it("uses timestamp, then later entry, then later scenario", () => {
    const sameTime = projectRows([mxn], [
      entry({ id: "early", timestamp: 5, scenarios: [record(mxn, "passed", 1), record(mxn, "failed", 2)] }),
      entry({ id: "late", timestamp: 5, scenarios: [record(mxn, "skipped", 3)] }),
    ]);
    assert.strictEqual(sameTime.rows[0]?.last?.outcome, "skipped");
    const oneEntry = projectRows([mxn], [
      entry({ id: "both", timestamp: 5, scenarios: [record(mxn, "passed", 1), record(mxn, "failed", 2)] }),
    ]);
    assert.strictEqual(oneEntry.rows[0]?.last?.outcome, "failed");
  });

  it("rejects each authority gate on its own", () => {
    const base = entry({ id: "ok", timestamp: 1, scenarios: [record(mxn, "passed", 1)] });
    const cases: Array<[string, RunHistoryEntry, keyof HistoricalOutlineEvidence["limits"]]> = [
      ["project", entry({ ...base, id: "p", projectKey: "other" }), "otherProjectRuns"],
      ["missing project on entry", entry({ ...base, id: "mp", projectKey: undefined }), "otherProjectRuns"],
      ["legacy", entry({ ...base, id: "l", attribution: undefined }), "legacyRuns"],
      ["matcher", entry({ ...base, id: "m", attribution: "matcher-v1" }), "legacyRuns"],
      ["none", entry({ ...base, id: "n", attribution: "none" }), "legacyRuns"],
      ["partial", entry({ ...base, id: "pl", publication: "partial-live", reconciliation: { ...base.reconciliation!, evidence: "partial-live" } }), "unverifiableRuns"],
      ["conflict", entry({ ...base, id: "c", status: "canceled", reconciliation: { ...base.reconciliation!, canceled: false } }), "unverifiableRuns"],
    ];
    for (const [name, item, limit] of cases) {
      const evidence = projectRows([mxn], [item]);
      assert.strictEqual(evidence.rows[0]?.observations, 0, name);
      assert.strictEqual(evidence.limits[limit], 1, name);
    }
  });

  it("withholds a modified review even when the hash matches", () => {
    const evidence = projectRows([mxn], [
      entry({
        id: "dirty",
        timestamp: 1,
        scenarios: [record(mxn, "failed", 8)],
        reconciliation: {
          version: 1,
          evidence: "accepted-trx",
          integrity: "not-verifiable",
          scope: "known",
          canceled: false,
          sourceReview: "modified",
          sourceRevision: REVISION,
          residueTruncated: false,
          residueCounts: { notObserved: 0, ambiguous: 0, probable: 0, located: 0, insufficient: 0, unattributed: 0, unexpected: 0, outsideCatalog: 0 },
          residue: [],
        },
      }),
    ]);
    assert.strictEqual(evidence.rows[0]?.observations, 0);
    assert.strictEqual(evidence.rows[0]?.withheld, 1);
    assert.strictEqual(evidence.rows[0]?.withheldSameFingerprint, 1);
    assert.strictEqual(evidence.rows[0]?.failed, 0);
  });

  it("withholds a different revision and does not follow a moved fingerprint", () => {
    const moved = row(0, ["USD"]);
    const kept = row(1, ["MXN"]);
    const evidence = describeHistoricalRows({
      outline: outline([moved, kept]),
      featurePath: FEATURE,
      projectKey: PROJECT,
      sourceRevision: "b".repeat(64),
      history: [entry({ id: "old", timestamp: 1, scenarios: [record(mxn, "passed", 1)] })],
    });
    assert.strictEqual(evidence.rows[0]?.withheld, 1);
    assert.strictEqual(evidence.rows[0]?.withheldSameFingerprint, 0);
    assert.strictEqual(evidence.rows[1]?.observations, 0);
    assert.strictEqual(evidence.limits.displacedRowRecords, 0);
  });

  it("reports a displaced fingerprint without assigning it when the revision is forced", () => {
    const moved = row(0, ["USD"]);
    const kept = row(1, ["MXN"]);
    const evidence = projectRows([moved, kept], [entry({ id: "stale", timestamp: 1, scenarios: [record(mxn, "passed", 1)] })]);
    assert.strictEqual(evidence.limits.displacedRowRecords, 1);
    assert.strictEqual(evidence.rows[0]?.observations, 0);
    assert.strictEqual(evidence.rows[1]?.observations, 0);
  });

  it("does not let one duplicate fingerprint inherit the other row", () => {
    const twinA = row(0, ["MXN"]);
    const twinB = { ...row(1, ["MXN"]) };
    const evidence = projectRows([twinA, twinB], [entry({ id: "one", timestamp: 1, scenarios: [record(twinA, "failed", 5)] })]);
    assert.strictEqual(twinA.fingerprint, twinB.fingerprint);
    assert.strictEqual(evidence.rows[0]?.failed, 1);
    assert.strictEqual(evidence.rows[1]?.observations, 0);
    assert.deepStrictEqual(evidence.rows[0]?.sameFingerprintRowIndexes, [1]);
    assert.deepStrictEqual(evidence.rows[1]?.sameFingerprintRowIndexes, [0]);
  });

  it("counts a canceled accepted row and ignores a partial-live cancel", () => {
    const accepted = projectRows([mxn], [
      entry({ id: "cancel", timestamp: 4, status: "canceled", scenarios: [record(mxn, "passed", 4)] }),
    ]);
    assert.strictEqual(accepted.rows[0]?.observations, 1);
    assert.strictEqual(accepted.rows[0]?.last?.executionStatus, "canceled");
    const partial = projectRows([mxn], [
      entry({
        id: "partial",
        timestamp: 4,
        status: "canceled",
        publication: "partial-live",
        scenarios: [],
        reconciliation: {
          version: 1,
          evidence: "partial-live",
          integrity: "not-verifiable",
          scope: "unknown",
          canceled: true,
          sourceReview: "unverified",
          residueTruncated: false,
          residueCounts: { notObserved: 0, ambiguous: 0, probable: 0, located: 0, insufficient: 0, unattributed: 0, unexpected: 0, outsideCatalog: 0 },
          residue: [],
        },
      }),
    ]);
    assert.strictEqual(partial.rows[0]?.observations, 0);
    assert.strictEqual(partial.limits.unverifiableRuns, 1);
  });

  it("leaves a missing duration out of the aggregate and keeps a present zero", () => {
    const mixed = projectRows([mxn], [
      entry({ id: "d1", timestamp: 1, scenarios: [record(mxn, "passed", 9)] }),
      entry({ id: "d2", timestamp: 2, scenarios: [record(mxn, "failed")] }),
    ]);
    assert.strictEqual(mixed.rows[0]?.durations, "partial");
    assert.strictEqual(mixed.rows[0]?.durationMinMs, undefined);
    assert.strictEqual(mixed.rows[0]?.last?.durationMs, undefined);
    const zero = projectRows([mxn], [entry({ id: "z", timestamp: 1, scenarios: [record(mxn, "passed", 0)] })]);
    assert.strictEqual(zero.rows[0]?.durations, "complete");
    assert.strictEqual(zero.rows[0]?.durationMinMs, 0);
    assert.strictEqual(zero.rows[0]?.last?.durationMs, 0);
  });

  it("does not trim and marks a full window without claiming deletions", () => {
    assert.strictEqual(RUN_HISTORY_LIMIT, 50);
    const long = Array.from({ length: 55 }, (_, index) => entry({
      id: `h${index}`,
      timestamp: index,
      scenarios: [record(mxn, "passed", 1)],
    }));
    assert.strictEqual(projectRows([mxn], long).rows[0]?.observations, 55);
    assert.strictEqual(projectRows([mxn], long).windowFull, true);
    const retained = trimHistory(long, RUN_HISTORY_LIMIT);
    assert.strictEqual(retained.length, 50);
    const full = projectRows([mxn], retained);
    assert.strictEqual(full.windowRuns, 50);
    assert.strictEqual(full.windowFull, true);
    assert.strictEqual(projectRows([mxn], retained.slice(1)).windowFull, false);
    const text = formatHistoricalOutlineMarkdown(full, "en");
    assert.match(text, /Retention limit reached/);
    assert.match(text, /may be unavailable/);
    assert.doesNotMatch(text, /deleted|no longer|eliminad|ya no están/i);
    const spanish = formatHistoricalOutlineMarkdown(full, "es");
    assert.match(spanish, /Puede haber corridas anteriores no disponibles/);
    assert.doesNotMatch(spanish, /ya no están|eliminad/i);
  });

  it("treats a new run, an empty history, and another project as different paints", () => {
    const first = projectRows([mxn], [entry({ id: "a", timestamp: 1, scenarios: [record(mxn, "passed", 1)] })]);
    const second = projectRows([mxn], [
      entry({ id: "a", timestamp: 1, scenarios: [record(mxn, "passed", 1)] }),
      entry({ id: "b", timestamp: 2, scenarios: [record(mxn, "failed", 1)] }),
    ]);
    assert.strictEqual(first.rows[0]?.observations, 1);
    assert.strictEqual(second.rows[0]?.observations, 2);
    assert.strictEqual(second.rows[0]?.last?.outcome, "failed");
    const cleared = projectRows([mxn], []);
    assert.strictEqual(cleared.rows[0]?.availability, "none");
    assert.strictEqual(cleared.rows[0]?.observations, 0);
    const otherProject = projectRows([mxn], [entry({ id: "a", timestamp: 1, scenarios: [record(mxn, "passed", 1)] })], REVISION, "other");
    assert.strictEqual(otherProject.rows[0]?.observations, 0);
    assert.strictEqual(otherProject.limits.otherProjectRuns, 1);
  });

  it("does not reuse a revision across paints", () => {
    const history = [entry({ id: "a", timestamp: 1, scenarios: [record(mxn, "passed", 1)] })];
    const current = outline([mxn]);
    const first = openHistoricalPaint({ projectKey: PROJECT, sourceRevision: REVISION, history });
    const seen = paintOutline(first, FEATURE, current);
    const again = paintOutline(first, FEATURE, current);
    assert.strictEqual(seen, again);
    assert.strictEqual(seen.rows[0]?.observations, 1);
    const next = openHistoricalPaint({ projectKey: PROJECT, sourceRevision: "c".repeat(64), history });
    const changed = paintOutline(next, FEATURE, current);
    assert.notStrictEqual(changed, seen);
    assert.strictEqual(changed.rows[0]?.observations, 0);
    assert.strictEqual(changed.rows[0]?.withheldSameFingerprint, 1);
    assert.strictEqual(seen.rows[0]?.observations, 1);
  });

  it("says when the source or the project cannot be checked", () => {
    const history = [entry({ id: "a", timestamp: 1, scenarios: [record(mxn, "passed", 1)] })];
    const unread = describeHistoricalRows({
      outline: outline([mxn]),
      featurePath: FEATURE,
      projectKey: PROJECT,
      sourceRevision: undefined,
      history,
    });
    assert.strictEqual(unread.source, "revision-unavailable");
    assert.strictEqual(unread.rows[0]?.availability, "unverifiable");
    assert.strictEqual(unread.rowsWithoutEvidence, 0);
    assert.match(formatHistoricalRowMarkdown(unread, unread.rows[0]!, "en"), /could not be checked/);
    assert.doesNotMatch(formatHistoricalRowMarkdown(unread, unread.rows[0]!, "en"), /No compatible evidence/);
    const noProject = describeHistoricalRows({
      outline: outline([mxn]),
      featurePath: FEATURE,
      projectKey: undefined,
      sourceRevision: REVISION,
      history,
    });
    assert.strictEqual(noProject.source, "project-unavailable");
    assert.match(formatHistoricalOutlineMarkdown(noProject, "es"), /identidad del proyecto/);
  });

  it("formats the outline and the row from the same projection", () => {
    const evidence = projectRows([mxn, usd], [
      entry({ id: "a", timestamp: Date.UTC(2026, 10, 30, 21, 40), scenarios: [record(mxn, "failed", 12)] }),
    ]);
    const outlineText = formatHistoricalOutlineMarkdown(evidence, "en");
    const rowText = formatHistoricalRowMarkdown(evidence, evidence.rows[0]!, "en");
    const emptyText = formatHistoricalRowMarkdown(evidence, evidence.rows[1]!, "en");
    assert.match(outlineText, /Declared rows: 2/);
    assert.match(outlineText, /Rows with compatible evidence: 1/);
    assert.match(outlineText, /Rows without compatible evidence: 1/);
    assert.match(rowText, /1 observation/);
    assert.match(rowText, /1 failed/);
    assert.match(rowText, /Last observed: failed · 2026-11-30 21:40/);
    assert.match(rowText, /Last duration: 12 ms/);
    assert.match(emptyText, /No compatible evidence in retained history/);
    assert.strictEqual(formatHistoricalTimestamp(Date.UTC(2026, 10, 30, 21, 40)), "2026-11-30 21:40");
    const tooltip = buildScenarioTooltipMarkdown({
      scenarioName: "Pay",
      featureName: "Pay",
      fileName: "Pay.feature",
      line: 4,
      featureTags: [],
      scenarioTags: [],
      isOutline: true,
      historicalMarkdown: outlineText,
      declaredMarkdown: "Declared census marker",
    }, "en");
    assert.ok(tooltip.indexOf("Historical evidence") < tooltip.indexOf("Declared census marker"));
    assert.ok(tooltip.length <= TOOLTIP_MAX_CHARS);
    assert.doesNotMatch(rowText, /MXN|hunter2|%|flaky|coverage/i);
    assert.doesNotMatch(rowText, new RegExp(mxn.fingerprint));
  });

  it("shows a canceled observation as canceled and a zero duration as measured", () => {
    const evidence = projectRows([mxn], [
      entry({ id: "c", timestamp: Date.UTC(2026, 0, 2, 3, 4), status: "canceled", scenarios: [record(mxn, "passed", 0)] }),
    ]);
    const text = formatHistoricalRowMarkdown(evidence, evidence.rows[0]!, "en");
    assert.match(text, /canceled execution/);
    assert.match(text, /Last duration: 0 ms/);
    assert.match(text, /2026-01-02 03:04/);
    const spanish = formatHistoricalRowMarkdown(evidence, evidence.rows[0]!, "es");
    assert.match(spanish, /ejecución cancelada/);
    assert.match(spanish, /1 correcto/);
  });

  it("keeps the module out of persisted and agent surfaces", () => {
    const blocked = [
      "src/core/results/executionRecord.ts",
      "src/core/results/reconciliation.ts",
      "src/core/results/reconciliationPersist.ts",
      "src/core/gherkin/cliDiscoverReport.ts",
      "src/core/diagnostics/failureSnapshotFromArtifacts.ts",
      "src/core/observability/lifecycleTrace.ts",
      "src/api/pilotRunApi.ts",
      "scripts/pilot-mcp-server.js",
    ];
    for (const relative of blocked) {
      const source = fs.readFileSync(path.join(ROOT, relative), "utf8");
      assert.ok(!source.includes("historicalTheory"), relative);
    }
    const moduleSource = fs.readFileSync(path.join(ROOT, "src/core/results/historicalTheory.ts"), "utf8");
    assert.ok(!moduleSource.includes("vscode"));
    assert.ok(!moduleSource.includes("sanitizer"));
    assert.ok(!moduleSource.includes("sanitize("));
    const provider = fs.readFileSync(path.join(ROOT, "src/providers/testTreeProvider.ts"), "utf8");
    const emitAt = provider.indexOf("private emitTreeData()");
    const clearAt = provider.indexOf("this.historicalPaint = undefined", emitAt);
    const fireAt = provider.indexOf("this._onDidChangeTreeData.fire", emitAt);
    assert.ok(clearAt > emitAt && clearAt < fireAt);
    assert.strictEqual(provider.split("readSourceRevision(").length - 1, 1);
  });

  it("measures source revision, projection, and tooltip formatting separately", () => {
    const sampleDir = path.join(ROOT, "samples/minimal-bdd/Features");
    const files = fs.readdirSync(sampleDir).filter((name) => name.endsWith(".feature")).map((name) => path.join(sampleDir, name));
    const domains = [{ name: "Sample", features: files.map((filePath) => ({ filePath, name: "", tags: [], scenarios: [] })) }];
    const revisionStarted = performance.now();
    const revision = readSourceRevision(catalogFeaturePaths(domains));
    const revisionMs = performance.now() - revisionStarted;
    assert.strictEqual(revision.readable, true);
    const smoke = parseFeature(path.join(sampleDir, "Smoke.feature"), fs.readFileSync(path.join(sampleDir, "Smoke.feature"), "utf8"));
    const add = smoke.scenarios.find((item) => item.name === "Add two numbers");
    assert.ok(add);
    const declared = readDeclaredOutline(smoke, add);
    const history = Array.from({ length: 50 }, (_, index) => entry({
      id: `s${index}`,
      timestamp: index,
      scenarios: declared.rows.map((item) => record({ ...item, key: outlineRowKey(
        { name: smoke.name, filePath: smoke.filePath, tags: [], scenarios: [] },
        { name: add.name, tags: [], line: add.line, isOutline: true },
        item.rowIndex,
      ), fingerprint: item.fingerprint, rowIndex: item.rowIndex, line: item.line, blockIndex: item.blockIndex, headers: item.headers, cells: item.cells, exampleTags: item.exampleTags, provenance: "declared" }, "passed", index)),
    }));
    const projectionStarted = performance.now();
    const evidence = describeHistoricalRows({
      outline: declared,
      featurePath: smoke.filePath,
      projectKey: PROJECT,
      sourceRevision: revision.revision,
      history,
    });
    const projectionMs = performance.now() - projectionStarted;
    const formatStarted = performance.now();
    const outlineMarkdown = formatHistoricalOutlineMarkdown(evidence, "en");
    const rowMarkdown = evidence.rows.map((item) => formatHistoricalRowMarkdown(evidence, item, "en"));
    const tooltip = buildScenarioTooltipMarkdown({
      scenarioName: add.name,
      featureName: smoke.name,
      fileName: "Smoke.feature",
      line: add.line,
      featureTags: [],
      scenarioTags: [],
      isOutline: true,
      exampleCount: add.examples?.length,
      historicalMarkdown: outlineMarkdown,
      declaredMarkdown: formatDeclaredOutlineMarkdown(declared, censusDeclaredOutline(declared), "en"),
    }, "en");
    const formatMs = performance.now() - formatStarted;
    assert.ok(outlineMarkdown.length > 0);
    assert.strictEqual(rowMarkdown.length, evidence.rows.length);
    assert.ok(tooltip.length <= TOOLTIP_MAX_CHARS);
    assert.ok(revisionMs < 1000);
    assert.ok(projectionMs < 100);
    assert.ok(formatMs < 100);
    const bytes = sourceRevisionFromContents(files.map((filePath) => ({ path: filePath, content: fs.readFileSync(filePath, "utf8") })));
    assert.strictEqual(typeof bytes, "string");
    const wide = outline(Array.from({ length: 2000 }, (_, index) => row(index, [String(index)])));
    const wideHistory = Array.from({ length: 50 }, (_, index) => entry({
      id: `w${index}`,
      timestamp: index,
      scenarios: [record(wide.rows[0]!, "passed", 1), record(wide.rows[1999]!, "failed", 2)],
    }));
    const wideStarted = performance.now();
    const wideEvidence = projectRows(wide.rows, wideHistory);
    const wideMs = performance.now() - wideStarted;
    const nodesStarted = performance.now();
    for (const item of wideEvidence.rows.slice(0, 20)) {
      buildScenarioTooltipMarkdown({
        scenarioName: "Pay",
        featureName: "Pay",
        fileName: "Pay.feature",
        line: 4,
        featureTags: [],
        scenarioTags: [],
        isOutline: true,
        historicalMarkdown: formatHistoricalRowMarkdown(wideEvidence, item, "en"),
        declaredMarkdown: "row",
      }, "en");
    }
    const nodesMs = performance.now() - nodesStarted;
    assert.ok(wideMs < 100);
    assert.strictEqual(wideEvidence.rows[0]?.observations, 50);
    assert.strictEqual(wideEvidence.rows[1999]?.observations, 50);
    console.log(`historical-theory-perf revisionMs=${revisionMs.toFixed(2)} projectionMs=${projectionMs.toFixed(2)} formatMs=${formatMs.toFixed(2)} wideProjectionMs=${wideMs.toFixed(2)} rowTooltipsMs=${nodesMs.toFixed(2)} rows=${evidence.rows.length}`);
  });
});
