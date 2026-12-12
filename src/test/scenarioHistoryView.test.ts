import * as assert from "assert";
import { performance } from "perf_hooks";
import { describe, it } from "node:test";
import { DeclaredOutline, DeclaredRow } from "../core/gherkin/theoryKnowledge";
import { FeatureInfo, ScenarioInfo } from "../core/gherkin/model";
import { t } from "../core/i18n";
import { outlineRowKey } from "../core/runner/runScope";
import { describeHistoricalRows } from "../core/results/historicalTheory";
import { fingerprintRow } from "../core/results/rowIdentity";
import {
  buildScenarioHistoryView,
  formatOutlineHistoryTally,
  formatScenarioHistoryPickLabel,
  ScenarioHistoryRequest,
} from "../core/results/scenarioHistoryView";
import { RunHistoryEntry, ScenarioRunRecord } from "../core/results/runHistory";

const FEATURE = "/f.feature";
const PROJECT = "sample/App.csproj";
const REVISION = "a".repeat(64);
const OTHER_REVISION = "b".repeat(64);
const HEADERS = ["sku"];

const feature: FeatureInfo = { name: "Cart", filePath: FEATURE, tags: [], scenarios: [] };
const outlineScenario: ScenarioInfo = { name: "Add item", tags: [], line: 8, isOutline: true };

function fingerprint(values: readonly string[]): string {
  return fingerprintRow(HEADERS, values);
}

function declared(index: number, values: readonly string[]): DeclaredRow {
  return {
    key: outlineRowKey(feature, outlineScenario, index),
    fingerprint: fingerprint(values),
    rowIndex: index,
    line: 12 + index,
    blockIndex: index === 0 ? 0 : 1,
    headers: HEADERS,
    cells: [],
    exampleTags: [],
    provenance: "declared",
  };
}

function declaredOutline(rows: readonly DeclaredRow[]): DeclaredOutline {
  return {
    scenarioName: outlineScenario.name,
    scenarioLine: outlineScenario.line,
    isOutline: true,
    blocks: [],
    rows,
    parameters: [],
    parameterOccurrences: "unsupported",
    losses: [],
    incomplete: false,
  };
}

function entry(
  id: string,
  timestamp: number,
  scenarios: ScenarioRunRecord[],
  extra?: Partial<RunHistoryEntry>,
): RunHistoryEntry {
  return {
    id,
    timestamp,
    stage: "test",
    mode: "parallel",
    passed: scenarios.filter((scenario) => scenario.outcome === "passed").length,
    failed: scenarios.filter((scenario) => scenario.outcome === "failed").length,
    skipped: 0,
    total: scenarios.length,
    scenarios,
    projectKey: PROJECT,
    status: "completed",
    ...extra,
  };
}

function scenarioRecord(
  name: string,
  line: number,
  outcome: ScenarioRunRecord["outcome"],
  extra?: Partial<ScenarioRunRecord>,
): ScenarioRunRecord {
  return {
    featurePath: FEATURE,
    scenarioLine: line,
    scenarioName: name,
    outcome,
    ...extra,
  };
}

function rowRecord(
  row: DeclaredRow,
  outcome: ScenarioRunRecord["outcome"],
  extra?: Partial<ScenarioRunRecord>,
): ScenarioRunRecord {
  return scenarioRecord(outlineScenario.name, outlineScenario.line, outcome, {
    rowIndex: row.rowIndex,
    rowFingerprint: row.fingerprint,
    ...extra,
  });
}

function scenarioRequest(extra?: Partial<ScenarioHistoryRequest>): ScenarioHistoryRequest {
  return {
    kind: "scenario",
    featurePath: FEATURE,
    scenarioLine: 10,
    scenarioName: "Login",
    projectKey: PROJECT,
    ...extra,
  };
}

function outlineRequest(extra?: Partial<ScenarioHistoryRequest>): ScenarioHistoryRequest {
  return {
    kind: "outline",
    featurePath: FEATURE,
    scenarioLine: outlineScenario.line,
    scenarioName: outlineScenario.name,
    projectKey: PROJECT,
    ...extra,
  };
}

function requestForRow(
  row: DeclaredRow,
  values: readonly string[],
  extra?: Partial<ScenarioHistoryRequest>,
): ScenarioHistoryRequest {
  return {
    kind: "row",
    featurePath: FEATURE,
    scenarioLine: outlineScenario.line,
    scenarioName: outlineScenario.name,
    rowIndex: row.rowIndex,
    headers: HEADERS,
    values,
    projectKey: PROJECT,
    ...extra,
  };
}

function accepted(extra?: Partial<NonNullable<RunHistoryEntry["reconciliation"]>>): NonNullable<RunHistoryEntry["reconciliation"]> {
  return {
    version: 1,
    evidence: "accepted-trx",
    integrity: "complete",
    scope: "known",
    canceled: false,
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
    ...extra,
  };
}

describe("scenarioHistoryView", () => {
  const widget = declared(0, ["widget"]);
  const gadget = declared(1, ["gadget"]);
  const widgetAgain = declared(2, ["widget"]);

  it("lists a scenario newest first and does not borrow another line", () => {
    const history = [
      entry("1", 1000, [scenarioRecord("Login", 10, "passed", { durationMs: 50 })]),
      entry("2", 2000, [scenarioRecord("Login", 10, "failed", { errorMessage: "boom", durationMs: 80 })], {
        runKind: "debug",
        stage: "stg",
      }),
      entry("3", 3000, [scenarioRecord("Login", 30, "failed")]),
    ];
    const view = buildScenarioHistoryView(history, scenarioRequest());
    assert.strictEqual(view.question, "retained-observations");
    assert.strictEqual("usedParentFallback" in view, false);
    assert.strictEqual(view.rows.length, 2);
    assert.strictEqual(view.rows[0]?.entryId, "2");
    assert.strictEqual(view.rows[0]?.outcome, "failed");
    assert.strictEqual(view.rows[0]?.runKind, "debug");
    assert.strictEqual(view.rows[0]?.stage, "stg");
    assert.ok(view.rows[0]?.errorSnippet?.includes("boom"));
    assert.strictEqual(view.scenarioLine, 10);
    assert.strictEqual(view.absence, undefined);
  });

  it("explains an empty list without claiming the item never ran", () => {
    const view = buildScenarioHistoryView([], scenarioRequest());
    assert.strictEqual(view.rows.length, 0);
    assert.strictEqual(view.absence, "none-in-window");
    assert.strictEqual(view.scenarioName, "Login");
    assert.match(t("en", "scenarioHistory.empty"), /does not mean it never ran/);
    assert.match(t("es", "scenarioHistory.empty"), /no significa que nunca se haya ejecutado/);
  });

  it("does not inherit the outline parent or a visual row label", () => {
    const history = [
      entry("parent", 1000, [scenarioRecord("Add item", 8, "passed")]),
      entry("visual", 2000, [scenarioRecord("Add item · sku=widget", 14, "failed")]),
    ];
    const view = buildScenarioHistoryView(history, requestForRow(widget, ["widget"]));
    assert.deepStrictEqual(view.rows, []);
    assert.strictEqual(view.absence, "legacy-without-row-identity");
    assert.strictEqual(view.key, widget.key);
    assert.notStrictEqual(view.key, "Add item · sku=widget");
  });

  it("keeps every stored row of one outline run and does not present the first row", () => {
    const history = [
      entry("run", 1000, [rowRecord(widget, "failed", { durationMs: 10 }), rowRecord(gadget, "passed", { durationMs: 90 })]),
    ];
    const view = buildScenarioHistoryView(history, outlineRequest());
    assert.strictEqual(view.rows.length, 1);
    assert.strictEqual(view.rows[0]?.outcome, undefined);
    assert.strictEqual(view.rows[0]?.durationMs, undefined);
    assert.deepStrictEqual(view.rows[0]?.tally, { rows: 2, passed: 1, failed: 1, skipped: 0, unknown: 0 });
    const label = formatScenarioHistoryPickLabel(
      view.rows[0]!,
      formatOutlineHistoryTally(view.rows[0]!.tally!, (key, params) => t("es", key, params)),
    );
    assert.match(label, /2 filas · 1 fallido, 1 correcto/);
    assert.doesNotMatch(label, /· failed$/);
  });

  it("lists a row only when the index and the cells match", () => {
    const history = [
      entry("run", 1000, [rowRecord(widget, "failed"), rowRecord(gadget, "passed")]),
    ];
    const view = buildScenarioHistoryView(history, requestForRow(gadget, ["gadget"]));
    assert.strictEqual(view.rows.length, 1);
    assert.strictEqual(view.rows[0]?.outcome, "passed");
    assert.strictEqual(view.rows[0]?.projectUnrecorded, false);
  });

  it("keeps duplicate cells on their own indexes", () => {
    const history = [
      entry("run", 1000, [rowRecord(widget, "failed"), rowRecord(widgetAgain, "passed")]),
    ];
    const first = buildScenarioHistoryView(history, requestForRow(widget, ["widget"]));
    const third = buildScenarioHistoryView(history, requestForRow(widgetAgain, ["widget"]));
    assert.strictEqual(first.rows[0]?.outcome, "failed");
    assert.strictEqual(third.rows[0]?.outcome, "passed");
    assert.notStrictEqual(first.key, third.key);
  });

  it("keeps two stored observations of the same row in one run", () => {
    const history = [
      entry("run", 1000, [rowRecord(widget, "failed"), rowRecord(widget, "passed")]),
    ];
    const view = buildScenarioHistoryView(history, requestForRow(widget, ["widget"]));
    assert.deepStrictEqual(view.rows.map((row) => row.outcome), ["failed", "passed"]);
  });

  it("does not move a fingerprint onto another index", () => {
    const displaced = scenarioRecord("Add item", 8, "failed", {
      rowIndex: 1,
      rowFingerprint: widget.fingerprint,
    });
    const view = buildScenarioHistoryView([entry("run", 1000, [displaced])], requestForRow(widget, ["widget"]));
    assert.deepStrictEqual(view.rows, []);
    assert.strictEqual(view.absence, "none-in-window");
  });

  it("does not list a row whose cells changed", () => {
    const changed = scenarioRecord("Add item", 8, "passed", {
      rowIndex: 0,
      rowFingerprint: gadget.fingerprint,
    });
    const view = buildScenarioHistoryView([entry("run", 1000, [changed])], requestForRow(widget, ["widget"]));
    assert.deepStrictEqual(view.rows, []);
    assert.strictEqual(view.absence, "identity-not-current");
  });

  it("leaves another project out and marks a missing project", () => {
    const history = [
      entry("other", 1000, [rowRecord(widget, "failed")], { projectKey: "other/Other.csproj" }),
      entry("bare", 2000, [rowRecord(widget, "passed")], { projectKey: undefined }),
    ];
    const view = buildScenarioHistoryView(history, requestForRow(widget, ["widget"]));
    assert.strictEqual(view.rows.length, 1);
    assert.strictEqual(view.rows[0]?.entryId, "bare");
    assert.strictEqual(view.rows[0]?.projectUnrecorded, true);
    const unnamed = buildScenarioHistoryView(history, requestForRow(widget, ["widget"], { projectKey: undefined }));
    assert.deepStrictEqual(unnamed.rows.map((row) => row.entryId), ["bare"]);
  });

  it("keeps a canceled observation in the list and marks it canceled", () => {
    const history = [
      entry("stop", 1000, [scenarioRecord("Login", 10, "failed")], { status: "canceled" }),
    ];
    const view = buildScenarioHistoryView(history, scenarioRequest());
    assert.strictEqual(view.rows[0]?.status, "canceled");
    assert.match(formatScenarioHistoryPickLabel(view.rows[0]!), /canceled/);
    assert.match(formatScenarioHistoryPickLabel(view.rows[0]!), /failed/);
  });

  it("says when the only match sits outside the visible 10", () => {
    const history = Array.from({ length: 12 }, (_, index) => entry(
      String(index),
      index,
      index === 0 ? [scenarioRecord("Login", 10, "passed")] : [scenarioRecord("Other", 4, "passed")],
    ));
    const view = buildScenarioHistoryView(history, scenarioRequest());
    assert.deepStrictEqual(view.rows, []);
    assert.strictEqual(view.absence, "retained-outside-window");
  });

  it("shows the newest 10 when the identity also exists further back", () => {
    const history = Array.from({ length: 12 }, (_, index) => entry(
      String(index),
      index,
      [scenarioRecord("Login", 10, index % 2 === 0 ? "passed" : "failed")],
    ));
    const view = buildScenarioHistoryView(history, scenarioRequest());
    assert.strictEqual(view.rows.length, 10);
    assert.strictEqual(view.rows[0]?.entryId, "11");
    assert.strictEqual(view.absence, undefined);
  });

  it("does not promote residue or an unattributed record to a demonstrated row", () => {
    const history = [
      entry("residue", 1000, [], {
        attribution: "reconciliation-v1",
        publication: "accepted",
        reconciliation: accepted({
          residueCounts: {
            notObserved: 0,
            ambiguous: 1,
            probable: 1,
            located: 1,
            insufficient: 1,
            unattributed: 0,
            unexpected: 0,
            outsideCatalog: 0,
          },
          residue: [
            { attribution: "probable", scope: "in-scope", outcome: "passed", featurePath: FEATURE, scenarioLine: 8, scenarioName: "Add item", rowIndex: 0 },
            { attribution: "located", scope: "in-scope", outcome: "failed", featurePath: FEATURE, scenarioLine: 8, scenarioName: "Add item", rowIndex: 0 },
            { attribution: "insufficient", scope: "in-scope", outcome: "passed", featurePath: FEATURE, scenarioLine: 8, scenarioName: "Add item", rowIndex: 0 },
            { attribution: "ambiguous", scope: "in-scope", outcome: "failed", featurePath: FEATURE, scenarioLine: 8, scenarioName: "Add item", rowIndex: 0 },
          ],
        }),
      }),
      entry("legacy", 2000, [scenarioRecord("Add item", 8, "passed")], { attribution: "none", projectKey: PROJECT }),
    ];
    const rowView = buildScenarioHistoryView(history, requestForRow(widget, ["widget"]));
    assert.deepStrictEqual(rowView.rows, []);
    assert.strictEqual(rowView.absence, "legacy-without-row-identity");
    const outlineView = buildScenarioHistoryView(history, outlineRequest());
    assert.strictEqual(outlineView.rows.length, 1);
    assert.strictEqual(outlineView.rows[0]?.withoutRowIdentity, true);
    assert.strictEqual(outlineView.rows[0]?.outcome, "passed");
    assert.strictEqual(outlineView.question, "retained-observations");
  });

  it("lists a retained row whose source revision is not current evidence", () => {
    const history = [
      entry("old-source", 1000, [rowRecord(widget, "failed")], {
        attribution: "reconciliation-v1",
        publication: "accepted",
        reconciliation: accepted({ sourceReview: "unchanged", sourceRevision: OTHER_REVISION }),
      }),
    ];
    const view = buildScenarioHistoryView(history, requestForRow(widget, ["widget"]));
    assert.strictEqual(view.rows.length, 1);
    assert.strictEqual(view.rows[0]?.outcome, "failed");
    assert.strictEqual(view.question, "retained-observations");
    const evidence = describeHistoricalRows({
      outline: declaredOutline([widget, gadget]),
      featurePath: FEATURE,
      projectKey: PROJECT,
      sourceRevision: REVISION,
      history,
    });
    assert.strictEqual(evidence.rows[0]?.observations, 0);
    assert.strictEqual(evidence.rows[0]?.availability, "none");
    assert.ok((evidence.rows[0]?.withheld ?? 0) >= 1);
    assert.strictEqual(evidence.limits.sourceIncompatibleRowRecords, 1);
  });

  it("agrees with compatible evidence on project, legacy, and a canceled identified row", () => {
    const history = [
      entry("other", 1000, [rowRecord(widget, "passed")], { projectKey: "other/Other.csproj" }),
      entry("legacy", 2000, [scenarioRecord("Add item", 8, "failed")]),
      entry("done", 3000, [rowRecord(widget, "passed", { durationMs: 4 })], {
        attribution: "reconciliation-v1",
        publication: "accepted",
        status: "canceled",
        reconciliation: accepted({ canceled: true }),
      }),
    ];
    const retained = buildScenarioHistoryView(history, requestForRow(widget, ["widget"]));
    assert.deepStrictEqual(retained.rows.map((row) => row.entryId), ["done"]);
    assert.strictEqual(retained.rows[0]?.status, "canceled");
    const evidence = describeHistoricalRows({
      outline: declaredOutline([widget]),
      featurePath: FEATURE,
      projectKey: PROJECT,
      sourceRevision: REVISION,
      history,
    });
    assert.strictEqual(evidence.rows[0]?.observations, 1);
    assert.strictEqual(evidence.rows[0]?.availability, "compatible");
    assert.strictEqual(evidence.rows[0]?.last?.executionStatus, "canceled");
    assert.strictEqual(evidence.limits.otherProjectRuns, 1);
    assert.strictEqual(evidence.limits.legacyRuns, 1);
    assert.strictEqual(evidence.rows[0]?.passed, 1);
  });

  it("separates an outline tally from a record that has no row index", () => {
    const history = [
      entry("run", 1000, [
        rowRecord(widget, "failed"),
        scenarioRecord("Add item", 8, "passed"),
      ]),
    ];
    const view = buildScenarioHistoryView(history, outlineRequest());
    assert.strictEqual(view.rows.length, 2);
    assert.deepStrictEqual(view.rows[0]?.tally, { rows: 1, passed: 0, failed: 1, skipped: 0, unknown: 0 });
    assert.strictEqual(view.rows[1]?.withoutRowIdentity, true);
    assert.strictEqual(view.rows[1]?.outcome, "passed");
    const scenario = buildScenarioHistoryView(history, scenarioRequest({
      scenarioLine: 8,
      scenarioName: "Add item",
    }));
    assert.deepStrictEqual(scenario.rows.map((row) => row.outcome), ["passed"]);
  });

  it("projects a retained history without a new store", () => {
    const rows = Array.from({ length: 20 }, (_, index) => declared(index, [`v${index}`]));
    const history = Array.from({ length: 50 }, (_, run) => entry(
      String(run),
      run,
      rows.map((row, index) => rowRecord(row, (run + index) % 5 === 0 ? "failed" : "passed")),
    ));
    const started = performance.now();
    for (let pass = 0; pass < 20; pass++) {
      buildScenarioHistoryView(history, requestForRow(rows[7]!, [`v7`]));
      buildScenarioHistoryView(history, outlineRequest());
      buildScenarioHistoryView(history, scenarioRequest());
    }
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 250, `historical projections ${elapsed.toFixed(1)} ms for 20 passes`);
    const sample = buildScenarioHistoryView(history, outlineRequest());
    assert.strictEqual(sample.rows[0]?.tally?.rows, 20);
    assert.strictEqual(sample.rows.length, 10);
  });
});
