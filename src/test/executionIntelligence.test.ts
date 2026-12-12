import * as assert from "assert";
import { performance } from "perf_hooks";
import { describe, it } from "node:test";
import { t } from "../core/i18n";
import {
  describeExecutionIntelligence,
  ExecutionIntelligence,
  presentExecutionIntelligence,
} from "../core/results/executionIntelligence";
import { RunHistoryEntry } from "../core/results/runHistory";
import { buildDashboardRegions } from "../core/results/dashboardView";

const PROJECT = "sample/App.csproj";
const OTHER = "other/Other.csproj";
const PRIOR = "e0123456789abcdef";

function counts(partial?: Partial<RunHistoryEntry["reconciliation"]> extends never ? never : object): RunHistoryEntry["reconciliation"] {
  return {
    version: 1,
    evidence: "accepted-trx",
    integrity: "complete",
    scope: "known",
    canceled: false,
    sourceReview: "unchanged",
    sourceRevision: "a".repeat(64),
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
    ...partial,
  } as RunHistoryEntry["reconciliation"];
}

function entry(partial: Partial<RunHistoryEntry> & Pick<RunHistoryEntry, "id">): RunHistoryEntry {
  return {
    timestamp: 10,
    stage: "test",
    mode: "parallel",
    passed: 1,
    failed: 0,
    skipped: 0,
    total: 1,
    scenarios: [],
    status: "completed",
    projectKey: PROJECT,
    ...partial,
  };
}

function text(model: ExecutionIntelligence): string {
  return presentExecutionIntelligence(model, "en").sections
    .flatMap((section) => [section.title, ...section.notes, ...section.facts.map((fact) => `${fact.label} ${fact.value}`)])
    .join("\n");
}

describe("execution intelligence", () => {
  it("keeps a demonstrated failure on the same record and does not turn it into a share of the total", () => {
    const item = entry({
      id: "run",
      passed: 2,
      failed: 1,
      skipped: 0,
      total: 3,
      targetKeys: [{ kind: "scenario", path: "/secret/Pay.feature", name: "Pay <now>", line: 4 }],
      precision: "specific",
      runner: "vstest",
      attribution: "reconciliation-v1",
      publication: "accepted",
      source: "trx",
      authority: "trx",
      acceptanceReason: "trx-usable",
      scenarios: [{ featurePath: "/secret/Pay.feature", scenarioLine: 4, scenarioName: "Pay <now>", outcome: "failed" }],
      reconciliation: counts(),
      trxPath: "/secret/run.trx",
      authorityPath: "/secret/run.trx",
      mtpArgs: ["--secret-token"],
    });
    const model = describeExecutionIntelligence(item);
    assert.strictEqual(model.subjectId, "run");
    assert.strictEqual(model.intent.state, "recorded");
    assert.strictEqual(model.results.failed, 1);
    assert.strictEqual(model.reconciliation.demonstratedScenarios, 1);
    assert.strictEqual(model.selection.precision, "specific");
    const rendered = text(model);
    assert.match(rendered, /Pay <now>/);
    assert.match(rendered, /not a share of the observed results/);
    assert.doesNotMatch(rendered, /\/secret\//);
    assert.doesNotMatch(rendered, /secret-token/);
    assert.doesNotMatch(rendered, /%/);
    assert.match(t("es", "intelligence.reconciliation.notAShare"), /no son una proporción/);
  });

  it("says accepted results were not attributed, without calling that zero scenarios a percentage", () => {
    const model = describeExecutionIntelligence(entry({
      id: "bare",
      passed: 4,
      failed: 0,
      skipped: 0,
      total: 4,
      precision: "approximate",
      reason: "config-identity",
      attribution: "reconciliation-v1",
      publication: "accepted",
      source: "trx",
      authority: "trx",
      acceptanceReason: "trx-usable",
      reconciliation: counts({
        residueCounts: {
          notObserved: 0,
          ambiguous: 0,
          probable: 0,
          located: 0,
          insufficient: 4,
          unattributed: 0,
          unexpected: 0,
          outsideCatalog: 0,
        },
        residue: [{ attribution: "insufficient", scope: "in-scope", reason: "config-identity" }],
      }),
    }));
    const rendered = text(model);
    assert.match(rendered, /none of them is a demonstrated scenario/);
    assert.match(rendered, /withheld verified names/);
    assert.match(rendered, /Approximate/);
    assert.match(rendered, /can change compiled names/);
    assert.strictEqual(model.reconciliation.demonstratedScenarios, 0);
    assert.doesNotMatch(rendered, /0%/);
  });

  it("keeps assembly, join, and mixed reasons as separate facts", () => {
    const rendered = text(describeExecutionIntelligence(entry({
      id: "mix",
      attribution: "reconciliation-v1",
      publication: "accepted",
      source: "trx",
      authority: "trx",
      acceptanceReason: "trx-usable",
      scenarios: [{ featurePath: "/f.feature", scenarioLine: 1, scenarioName: "One", outcome: "passed" }],
      reconciliation: counts({
        residueCounts: {
          notObserved: 1,
          ambiguous: 1,
          probable: 0,
          located: 0,
          insufficient: 1,
          unattributed: 0,
          unexpected: 2,
          outsideCatalog: 1,
        },
        residue: [
          { attribution: "insufficient", scope: "in-scope", reason: "assembly-contradictory" },
          { attribution: "insufficient", scope: "in-scope", reason: "join-contradictory" },
          { attribution: "ambiguous", scope: "in-scope", reason: "config-identity" },
        ],
      }),
    })));
    assert.match(rendered, /assembly path contradicted/);
    assert.match(rendered, /join contradicted/);
    assert.match(rendered, /withheld verified names/);
    assert.match(rendered, /Not observed: 1/);
    assert.match(rendered, /Ambiguous: 1/);
    assert.match(rendered, /Outside the requested set: 2/);
    assert.match(rendered, /Outside the catalog: 1/);
    assert.doesNotMatch(rendered, /one explanation/);
  });

  it("does not treat an accepted Cucumber report as demonstrated identity", () => {
    const model = describeExecutionIntelligence(entry({
      id: "cuke",
      publication: "accepted",
      source: "cucumber",
      authority: "cucumber",
      acceptanceReason: "cucumber-during-run",
      attribution: "none",
    }));
    const rendered = text(model);
    assert.match(rendered, /does not, by itself, demonstrate scenario identity/);
    assert.match(rendered, /modification time/);
    assert.strictEqual(model.reconciliation.demonstratedScenarios, undefined);
    assert.strictEqual(model.reconciliation.state, "none");
  });

  it("separates a canceled partial record from a canceled record with no evidence", () => {
    const partial = text(describeExecutionIntelligence(entry({
      id: "partial",
      status: "canceled",
      publication: "partial-live",
      passed: 1,
      failed: 0,
      skipped: 0,
      total: 1,
    })));
    assert.match(partial, /keeps partial evidence/);
    assert.match(partial, /before an accepted report/);
    const empty = text(describeExecutionIntelligence(entry({
      id: "none",
      status: "canceled",
      passed: 0,
      failed: 0,
      skipped: 0,
      total: 0,
    })));
    assert.match(empty, /no accepted evidence/);
    assert.match(empty, /not a result of zero/);
  });

  it("does not invent reconciliation, intent, or timings on a legacy record", () => {
    const legacy = entry({
      id: "old",
      status: undefined,
      projectKey: undefined,
      passed: 3,
      failed: 1,
      skipped: 0,
      total: 4,
    });
    const model = describeExecutionIntelligence(legacy);
    assert.strictEqual(model.intent.state, "unknown");
    assert.strictEqual(model.selection.precision, "not-stored");
    assert.strictEqual(model.reconciliation.state, "not-stored");
    assert.strictEqual(model.reconciliation.demonstratedScenarios, undefined);
    assert.strictEqual(model.timing.state, "not-stored");
    assert.strictEqual(model.results.status, "not-stored");
    assert.strictEqual(model.results.passed, 3);
    const rendered = text(model);
    assert.match(rendered, /does not contain reconciliation/);
    assert.match(rendered, /was not stored/);
    assert.doesNotMatch(rendered, /Demonstrated scenarios/);
    assert.doesNotMatch(rendered, /0 ms/);
  });

  it("names a truncated residue without treating the visible reasons as the full set", () => {
    const model = describeExecutionIntelligence(entry({
      id: "cut",
      attribution: "reconciliation-v1",
      publication: "accepted",
      source: "trx",
      authority: "trx",
      acceptanceReason: "trx-usable",
      reconciliation: counts({
        residueTruncated: true,
        residueCounts: {
          notObserved: 9,
          ambiguous: 0,
          probable: 0,
          located: 0,
          insufficient: 0,
          unattributed: 0,
          unexpected: 0,
          outsideCatalog: 0,
        },
        residue: [{ attribution: "insufficient", scope: "in-scope", reason: "display-only" }],
      }),
    }));
    const rendered = text(model);
    assert.match(rendered, /Not observed: 9/);
    assert.match(rendered, /truncated/);
    assert.match(rendered, /Stored reason display-only: 1/);
    assert.strictEqual(model.reconciliation.residueTruncated, true);
  });

  it("keeps a prior run as another record, including a different project", () => {
    const prior = entry({ id: PRIOR, passed: 8, failed: 2, skipped: 1, total: 11, projectKey: OTHER });
    const current = entry({
      id: "now",
      passed: 1,
      failed: 0,
      skipped: 0,
      total: 1,
      priorExecutionId: PRIOR,
    });
    const model = describeExecutionIntelligence(current, [prior, current]);
    assert.strictEqual(model.results.passed, 1);
    assert.strictEqual(model.lineage?.state, "retained");
    assert.strictEqual(model.lineage?.otherProject, true);
    assert.strictEqual(model.lineage?.passed, 8);
    const rendered = text(model);
    assert.match(rendered, /not a comparison/);
    assert.match(rendered, /different project/);
    assert.match(rendered, /8 passed, 2 failed, 1 skipped/);
    const missing = describeExecutionIntelligence(entry({ id: "lost", priorExecutionId: "eabcdefabcdefabcd" }));
    assert.strictEqual(missing.lineage?.state, "missing");
    const invalid = describeExecutionIntelligence(entry({ id: "bad", priorExecutionId: "/secret/prior" }));
    assert.strictEqual(invalid.lineage?.state, "invalid");
    assert.doesNotMatch(text(invalid), /\/secret\//);
  });

  it("does not copy a later record into an earlier subject", () => {
    const early = entry({ id: "early", timestamp: 1, passed: 1, failed: 0, skipped: 0, total: 1 });
    const late = entry({ id: "late", timestamp: 2, passed: 9, failed: 4, skipped: 0, total: 13, status: "completed" });
    const rendered = text(describeExecutionIntelligence(early, [early, late]));
    assert.match(rendered, /1 passed, 0 failed, 0 skipped/);
    assert.doesNotMatch(rendered, /9 passed/);
    assert.strictEqual(describeExecutionIntelligence(early, [early, late]).lineage, undefined);
  });

  it("withholds a modified source and does not read the current tree", () => {
    const model = describeExecutionIntelligence(entry({
      id: "edited",
      attribution: "reconciliation-v1",
      publication: "accepted",
      source: "trx",
      authority: "trx",
      acceptanceReason: "trx-usable",
      reconciliation: counts({ sourceReview: "modified", sourceRevision: "b".repeat(64) }),
    }));
    assert.strictEqual(model.reconciliation.sourceReview, "modified");
    assert.match(text(model), /did not match when this run was reconciled/);
    assert.doesNotMatch(JSON.stringify(model), new RegExp("b".repeat(16)));
  });

  it("disagrees when the stored cancellation marks disagree", () => {
    const model = describeExecutionIntelligence(entry({
      id: "marks",
      status: "completed",
      attribution: "reconciliation-v1",
      reconciliation: counts({ canceled: true }),
    }));
    assert.strictEqual(model.reconciliation.cancellationAgrees, false);
    assert.match(text(model), /do not agree/);
  });

  it("renders one subject in the dashboard and escapes recorded text", () => {
    const history = [
      entry({
        id: "row",
        passed: 1,
        failed: 0,
        skipped: 0,
        total: 1,
        scopeLabel: `<script>alert("x")</script>`,
        targetKeys: [{ kind: "tag", tag: `<img>` }],
        precision: "unfiltered",
      }),
    ];
    const main = buildDashboardRegions({
      history,
      filter: { outcome: "all", runKind: "all" },
      locale: "en",
      context: {
        lastKnown: { passed: 7, failed: 0, skipped: 0, provenance: "fromHistory" },
      },
    }).main;
    assert.match(main, /1 passed, 0 failed, 0 skipped/);
    assert.match(main, /&lt;script&gt;/);
    assert.match(main, /&lt;img&gt;/);
    assert.doesNotMatch(main, /<script>/);
    assert.doesNotMatch(main, /7 passed, 0 failed, 0 skipped/);
    const spanish = buildDashboardRegions({
      history,
      filter: { outcome: "all", runKind: "all" },
      locale: "es",
      context: {},
    }).main;
    assert.match(spanish, /Intención solicitada/);
    assert.match(spanish, /no quedó guardada/);
  });

  it("does not invent a history subject for an unrecorded finish", () => {
    const main = buildDashboardRegions({
      history: [],
      filter: { outcome: "all", runKind: "all" },
      locale: "en",
      context: {
        lastKnown: {
          passed: 0,
          failed: 0,
          skipped: 0,
          provenance: "fromHistory",
          evidenceCode: "no-evidence",
        },
      },
    }).main;
    assert.doesNotMatch(main, /run-evidence/);
    assert.doesNotMatch(main, /Demonstrated scenarios/);
  });

  it("keeps an incomplete interval unfinished and does not invent process time", () => {
    const main = buildDashboardRegions({
      history: [
        entry({
          id: "inc",
          durationMs: undefined,
          intervals: [
            { kind: "list-tests", status: "not-applicable" },
            { kind: "test-process", status: "incomplete" },
            { kind: "result-read", status: "not-observed" },
          ],
        }),
      ],
      filter: { outcome: "all", runKind: "all" },
      locale: "en",
      context: {},
    }).main;
    assert.match(main, /Not finished/);
    assert.match(main, /No process duration is recorded/);
    assert.doesNotMatch(main, /Observed timings were not stored/);
    assert.doesNotMatch(main, /overhead/);
  });

  it("projects a full retained window without reading artifacts", () => {
    const history = Array.from({ length: 50 }, (_, index) => entry({
      id: `e${index.toString(16).padStart(16, "0")}`,
      timestamp: index,
      passed: index,
      failed: 0,
      skipped: 0,
      total: index,
      attribution: "reconciliation-v1",
      publication: "accepted",
      source: "trx",
      authority: "trx",
      acceptanceReason: "trx-usable",
      intervals: [{ kind: "test-process", status: "measured", durationMs: 12 }],
      reconciliation: counts({
        residue: Array.from({ length: 12 }, () => ({
          attribution: "insufficient" as const,
          scope: "in-scope" as const,
          reason: "config-identity" as const,
        })),
        residueCounts: {
          notObserved: 0,
          ambiguous: 0,
          probable: 0,
          located: 0,
          insufficient: 12,
          unattributed: 0,
          unexpected: 0,
          outsideCatalog: 0,
        },
      }),
    }));
    const started = performance.now();
    let bytes = 0;
    for (let pass = 0; pass < 20; pass++) {
      for (const item of history) {
        const model = describeExecutionIntelligence(item, history);
        const presented = presentExecutionIntelligence(model, "en");
        bytes = Buffer.byteLength(JSON.stringify(presented), "utf8");
      }
    }
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 250, `execution intelligence ${elapsed.toFixed(1)} ms`);
    assert.ok(bytes < 8000, `projected view ${bytes} bytes`);
    const painted = performance.now();
    buildDashboardRegions({
      history,
      filter: { outcome: "all", runKind: "all" },
      locale: "en",
      context: {},
    });
    const paintMs = performance.now() - painted;
    assert.ok(paintMs < 250, `dashboard paint ${paintMs.toFixed(1)} ms`);
  });
});
