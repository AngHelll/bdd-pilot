import * as assert from "assert";
import { describe, it } from "node:test";
import { computeDashboardTotals } from "../core/results/dashboardFormat";
import { formatDashboardScenarioLabel } from "../core/results/dashboardExampleLabel";
import {
  buildDashboardRegions,
  dashboardPaintKind,
  DashboardViewInput,
  renderDashboardShell,
} from "../core/results/dashboardView";
import { Diagnostic } from "../core/diagnostics/analyzer";
import { buildFlakyDashboardRows } from "../core/results/flakyDashboard";
import { t } from "../core/i18n";
import { RunHistoryEntry, scenarioHistoryKey } from "../core/results/runHistory";

function entry(partial: Partial<RunHistoryEntry> & Pick<RunHistoryEntry, "id" | "stage">): RunHistoryEntry {
  return {
    timestamp: 1,
    mode: "parallel",
    passed: 1,
    failed: 0,
    skipped: 0,
    total: 1,
    scenarios: [],
    ...partial,
  };
}

function regions(partial: Partial<DashboardViewInput> & Pick<DashboardViewInput, "history">) {
  return buildDashboardRegions({
    filter: { outcome: "all", runKind: "all" },
    locale: "en",
    context: {},
    ...partial,
  });
}

function tbodyRows(main: string): number {
  const body = main.split("<tbody>")[1]?.split("</tbody>")[0] ?? "";
  return body.match(/<tr/g)?.length ?? 0;
}

describe("dashboardView", () => {
  it("paints a shell until the document exists", () => {
    assert.strictEqual(dashboardPaintKind(false), "shell");
    assert.strictEqual(dashboardPaintKind(true), "patch");
  });

  it("shows the rehydrate chip only when a notice is present", () => {
    const hidden = regions({ history: [] }).header;
    assert.doesNotMatch(hidden, /rehydrate-chip/);

    const shown = regions({
      history: [],
      context: {
        rehydrateNotice: {
          trxFileName: "pilot-run.trx",
          mtimeMs: 1,
          passed: 1,
          failed: 0,
          skipped: 0,
          total: 1,
        },
      },
    }).header;
    assert.match(shown, /class="rehydrate-chip"/);
    assert.match(shown, /pilot-run\.trx/);
  });

  it("shows the canceled stat only when a run was canceled", () => {
    const open = regions({ history: [entry({ id: "1", stage: "test" })] }).header;
    assert.doesNotMatch(open, /canceled/);

    const canceled = regions({
      history: [entry({ id: "1", stage: "test", status: "canceled", passed: 0, total: 0 })],
    }).header;
    assert.match(canceled, /History · 1 run · 0 passed · 0 failed · 1 canceled/);
    assert.doesNotMatch(canceled, /stats--latest/);
  });

  it("marks only Re-run Failed as the primary action, including when disabled", () => {
    const idle = regions({ history: [] }).rail;
    assert.doesNotMatch(idle, /action-btn/);

    const rail = regions({
      history: [],
      context: {
        actions: {
          target: { kind: "session", failed: 2, stage: "test", mode: "debug", timestamp: 1 },
          canRerunFailed: false,
          canCopyForAi: false,
          aiEnabled: true,
        },
      },
    }).rail;
    assert.strictEqual(rail.match(/action-btn--primary/g)?.length, 1);
    assert.match(rail, /class="action-btn action-btn--primary" data-command="rerunFailed"[^>]*disabled/);
    assert.match(rail, /class="action-btn" data-command="showOutput"/);
    assert.match(rail, /class="action-btn" data-command="copyForAi"/);
  });

  it("presses the active history filter", () => {
    const main = regions({
      history: [entry({ id: "1", stage: "dev" }), entry({ id: "2", stage: "stg" })],
      filter: { stage: "stg", outcome: "canceled", runKind: "profile" },
    }).main;
    assert.doesNotMatch(main, /<select/);
    assert.match(main, /data-filter="stage" data-value="stg" aria-pressed="true"/);
    assert.match(main, /data-filter="outcome" data-value="canceled" aria-pressed="true"/);
    assert.match(main, /data-filter="runKind" data-value="profile" aria-pressed="true"/);
    assert.match(main, /data-filter="stage" data-value="all" aria-pressed="false"/);
  });

  it("keeps full-history totals and caps the table at 20", () => {
    const history = Array.from({ length: 25 }, (_, index) =>
      entry({
        id: String(index),
        stage: index === 0 ? "stg" : "test",
        timestamp: index,
        passed: index === 0 ? 0 : 1,
        failed: index === 0 ? 1 : 0,
        total: index === 0 ? 1 : 1,
      }),
    );
    const filtered = regions({
      history,
      filter: { stage: "stg", outcome: "all", runKind: "all" },
    });
    assert.strictEqual(computeDashboardTotals(history).runs, 25);
    assert.match(filtered.header, /History · 25 runs · 24 passed · 1 failed/);
    assert.strictEqual(tbodyRows(filtered.main), 1);

    const all = regions({ history });
    assert.strictEqual(tbodyRows(all.main), 20);
    assert.strictEqual(all.header.match(/data-bar="/g)?.length, 20);
    assert.match(all.header, /History · 25 runs · 24 passed · 1 failed/);
    assert.strictEqual(filtered.header.match(/data-bar="/g)?.length, 1);
    assert.match(filtered.header, /data-command="clearHistory"/);
    const none = regions({
      history,
      filter: { stage: "missing", outcome: "all", runKind: "all" },
    });
    assert.doesNotMatch(none.header, /<svg/);
    assert.match(none.header, /History · 25 runs · 24 passed · 1 failed/);
  });

  it("draws a chart only for the visible runs and keeps full totals", () => {
    const history = [
      entry({ id: "old", stage: "test", timestamp: 1, passed: 1, failed: 0, skipped: 0, total: 1 }),
      entry({ id: "new", stage: "stg", timestamp: 2, passed: 0, failed: 2, skipped: 1, total: 3 }),
    ];
    const shown = regions({ history });
    assert.match(shown.header, /History · 2 runs · 1 passed · 2 failed/);
    assert.match(shown.header, /<svg/);
    const bars = shown.header.match(/data-bar="(\d)"/g) ?? [];
    assert.deepStrictEqual(bars, ['data-bar="0"', 'data-bar="1"']);
    const passFirst = shown.header.indexOf('data-kind="pass"');
    const failAfter = shown.header.indexOf('data-kind="fail"');
    assert.ok(passFirst >= 0 && failAfter > passFirst);
  });

  it("offers clear history only when there is history, and disables it while running", () => {
    assert.doesNotMatch(regions({ history: [] }).header, /clearHistory/);
    const idle = regions({ history: [entry({ id: "1", stage: "test" })] }).header;
    assert.match(idle, /data-command="clearHistory"/);
    assert.doesNotMatch(idle, /data-command="clearHistory"[^>]*disabled/);
    const busy = regions({
      history: [entry({ id: "1", stage: "test" })],
      context: { running: true },
    }).header;
    assert.match(busy, /data-command="clearHistory"[^>]*disabled/);
  });

  it("describes flaky as a scenario signal over the last 10 runs of every project", () => {
    const rail = regions({ history: [] }).rail;
    assert.match(rail, /Flaky scenarios \(last 10 retained runs\)/);
    assert.match(rail, /two appearances in the last 10 retained runs/);
    assert.match(rail, /across every project/);
    assert.match(rail, /first stored record for that scenario/);
    assert.match(rail, /Source compatibility is not required/);
    assert.match(rail, /not a measurement of one row/);
    const spanish = buildDashboardRegions({
      history: [],
      filter: { outcome: "all", runKind: "all" },
      locale: "es",
      context: {},
    }).rail;
    assert.match(spanish, /últimas 10 corridas retenidas/);
    assert.match(spanish, /todos los proyectos/);
    assert.match(spanish, /primer registro guardado/);
    assert.match(spanish, /No exige compatibilidad de fuente/);
    assert.match(spanish, /No es una medición de una fila/);
  });

  it("opens a flaky scenario from its name without a link", () => {
    const scenario = {
      featurePath: "/tmp/pay.feature",
      scenarioLine: 4,
      scenarioName: "Guest pays",
      outcome: "failed" as const,
    };
    const history = [
      entry({
        id: "1",
        stage: "test",
        timestamp: 1,
        failed: 1,
        passed: 0,
        scenarios: [{ ...scenario, outcome: "failed" }],
      }),
      entry({
        id: "2",
        stage: "test",
        timestamp: 2,
        scenarios: [{ ...scenario, outcome: "passed" }],
      }),
    ];
    const rail = regions({ history }).rail;
    assert.match(
      rail,
      /class="case-open" data-feature-path="\/tmp\/pay\.feature" data-scenario-line="4"[^>]*>Guest pays</,
    );
    assert.doesNotMatch(rail, /<a[\s>]/);
    assert.doesNotMatch(rail, /flaky-open-btn/);
    assert.doesNotMatch(rail, /action-btn[^"]*" data-feature-path/);
  });

  it("builds one shell with both themes and the current regions", () => {
    const built = regions({ history: [] });
    const html = renderDashboardShell({
      nonce: "abc+/=",
      lang: "en",
      theme: "editor",
      regions: built,
      runsTabLabel: "Runs",
      detailTabLabel: "Detail",
    });
    assert.match(html, /script-src 'nonce-abc\+\/=';/);
    assert.match(html, /nonce="abc\+\/=/);
    assert.match(html, /data-theme="editor"/);
    assert.match(html, /id="dash-header"/);
    assert.match(html, /id="dash-main"/);
    assert.match(html, /id="dash-rail"/);
    assert.match(html, /id="dash-tabs"/);
    assert.match(html, /data-tab="runs"/);
    assert.match(html, /html\[data-theme="stage"\]/);
    assert.match(html, /html\[data-theme="editor"\]/);
    assert.match(html, /type: "ready"/);
    assert.doesNotMatch(html, /font-src/);
    assert.match(html, /No Gherkin runs recorded yet/);
    assert.match(html, /text-overflow: ellipsis/);
  });

  it("shows the resolved latest run before history and keeps example navigation", () => {
    const raw = 'Add two numbers(first: "5", second: "7", result: "12", exampleTags: [])';
    const scenario = {
      featurePath: "/tmp/pay.feature",
      scenarioLine: 12,
      scenarioName: raw,
      outcome: "failed" as const,
    };
    const history = [
      entry({
        id: "1",
        stage: "test",
        timestamp: 1,
        passed: 10,
        failed: 1,
        skipped: 0,
        total: 11,
        scenarios: [{ ...scenario, outcome: "failed" }],
      }),
      entry({
        id: "2",
        stage: "test",
        timestamp: 2,
        passed: 12,
        failed: 0,
        skipped: 1,
        total: 13,
        scenarios: [{ ...scenario, outcome: "passed" }],
      }),
    ];
    const built = regions({
      history,
      context: {
        lastKnown: {
          passed: 1,
          failed: 0,
          skipped: 2,
          provenance: "fromRehydrate",
          durationMs: Number.NaN,
        },
      },
    });
    const latestAt = built.header.indexOf("stats--latest");
    const historyAt = built.header.indexOf("history-totals");
    assert.ok(latestAt >= 0 && historyAt > latestAt);
    assert.match(built.header, /class="pass">1</);
    assert.match(built.header, /class="skip">2</);
    assert.match(built.header, /Restored from previously accepted TRX evidence \(not a new run\)/);
    assert.doesNotMatch(built.header, /Last run duration/);
    assert.match(built.header, /History · 2 runs · 22 passed · 1 failed/);
    assert.doesNotMatch(built.rail, /class="card last-known"/);

    const rows = buildFlakyDashboardRows(history);
    assert.strictEqual(rows[0]?.scenarioName, raw);
    assert.strictEqual(rows[0]?.key, scenarioHistoryKey("/tmp/pay.feature", 12, raw));
    assert.strictEqual(rows[0]?.featurePath, "/tmp/pay.feature");
    assert.strictEqual(rows[0]?.scenarioLine, 12);

    const visible = formatDashboardScenarioLabel(raw);
    assert.ok(built.rail.includes('data-feature-path="/tmp/pay.feature"'));
    assert.ok(built.rail.includes('data-scenario-line="12"'));
    assert.ok(built.rail.includes(`title="${visible.title}"`));
    assert.ok(built.rail.includes(`>${visible.label}<`));
    assert.doesNotMatch(built.rail, /exampleTags/);
    assert.doesNotMatch(built.header, /first-failure/);
    assert.doesNotMatch(built.header, /Last run:/);
  });

  it("shows the live clock and the first stored failure above history", () => {
    const raw = 'Add two numbers(first: "5", second: "7", result: "12", exampleTags: [])';
    const message = `Expected <script>alert(1)</script> ${"x".repeat(200)}`;
    const history = [
      entry({
        id: "older",
        stage: "test",
        timestamp: 1,
        passed: 0,
        failed: 1,
        scenarios: [
          {
            featurePath: "/tmp/old.feature",
            scenarioLine: 2,
            scenarioName: "Older failure",
            outcome: "failed",
            errorMessage: "old",
          },
        ],
      }),
      entry({
        id: "latest",
        stage: "test",
        projectKey: "aaaaaaaaaaaaaaaa/Pay.csproj",
        timestamp: Date.UTC(2026, 10, 6, 18, 0, 0),
        durationMs: 1600,
        passed: 1,
        failed: 2,
        scenarios: [
          {
            featurePath: "/tmp/pay.feature",
            scenarioLine: 4,
            scenarioName: "Pays",
            outcome: "passed",
          },
          {
            featurePath: "/tmp/pay.feature",
            scenarioLine: 12,
            scenarioName: raw,
            outcome: "failed",
            durationMs: 0,
            errorMessage: message,
          },
          {
            featurePath: "/tmp/other.feature",
            scenarioLine: 30,
            scenarioName: "Second",
            outcome: "failed",
            errorMessage: "second",
          },
        ],
      }),
    ];
    const diagnostic: Diagnostic = {
      code: "TEST_RUN_FAILED",
      severity: "error",
      title: "The test run failed.",
      hint: "Review the failing scenarios.",
    };
    const built = regions({
      history,
      context: {
        lastKnown: {
          passed: 1,
          failed: 2,
          skipped: 0,
          provenance: "fromLiveSession",
          durationMs: 1600,
          historyTimestamp: Date.UTC(2026, 10, 6, 18, 0, 0),
        },
        activeProjectKey: "aaaaaaaaaaaaaaaa/Pay.csproj",
        primaryDiagnostic: diagnostic,
      },
    });
    const whenAt = built.header.indexOf("Last run:");
    const durationAt = built.header.indexOf("Last run duration:");
    const cardAt = built.header.indexOf("first-failure");
    const historyAt = built.header.indexOf("history-totals");
    assert.ok(whenAt >= 0 && durationAt > whenAt && cardAt > durationAt && historyAt > cardAt);
    assert.match(built.header, /From current session outcomes/);
    assert.match(built.header, /Last run duration: 1\.6 s/);
    assert.match(built.header, /First stored failure · 1 of 2/);
    assert.match(built.header, /data-feature-path="\/tmp\/pay\.feature"/);
    assert.match(built.header, /data-scenario-line="12"/);
    assert.match(built.header, /Duration: 0 ms/);
    assert.match(built.header, /title="\/tmp\/pay\.feature"/);
    assert.match(built.header, />pay\.feature</);
    assert.match(built.header, /Expected &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(built.header, /title="Expected &lt;script&gt;alert\(1\)&lt;\/script&gt; x+/);
    assert.doesNotMatch(built.header, /exampleTags/);
    assert.doesNotMatch(built.header, /Older failure/);
    assert.match(built.rail, /Last run diagnostic/);
    assert.match(built.rail, /TEST_RUN_FAILED/);
    assert.doesNotMatch(built.rail, /first-failure/);
    assert.doesNotMatch(built.header, /Last run diagnostic/);
  });

  it("keeps one clock on a recorded run and omits an open button without a line", () => {
    const built = regions({
      history: [
        entry({
          id: "recorded",
          stage: "test",
          projectKey: "aaaaaaaaaaaaaaaa/Pay.csproj",
          timestamp: Date.UTC(2026, 0, 2, 3, 4, 5),
          durationMs: 500,
          passed: 0,
          failed: 1,
          scenarios: [
            {
              featurePath: "",
              scenarioLine: 0,
              scenarioName: "Unmapped.Failure",
              outcome: "failed",
            },
          ],
        }),
      ],
      context: {
        lastKnown: {
          passed: 0,
          failed: 1,
          skipped: 0,
          provenance: "fromHistory",
          durationMs: 500,
          historyTimestamp: Date.UTC(2026, 0, 2, 3, 4, 5),
        },
        activeProjectKey: "aaaaaaaaaaaaaaaa/Pay.csproj",
      },
    });
    assert.match(built.header, /From last recorded run \(/);
    assert.match(built.header, /Last run duration: 500 ms/);
    assert.strictEqual(built.header.match(/Last run duration/g)?.length, 1);
    assert.doesNotMatch(built.header, /Last run:/);
    assert.match(built.header, /class="example-label"/);
    assert.doesNotMatch(built.header, /data-feature-path/);
    assert.doesNotMatch(built.header, /data-scenario-line/);
  });

  it("escapes the history evidence detail and does not paint a canceled run as a pass", () => {
    const canceled = entry({
      id: "run-cancel",
      stage: "qa",
      status: "canceled",
      passed: 1,
      failed: 2,
      skipped: 3,
      publication: "accepted",
      source: "trx",
      authority: "trx",
      acceptanceReason: "trx-usable",
      scopeLabel: `<script>alert("x")</script>`,
      trxPath: "/secret/bdd-pilot-1.trx",
      authorityPath: "/secret/report.trx",
    });
    const built = regions({ history: [canceled] });
    assert.match(built.main, /<details class="run-evidence">/);
    assert.match(built.main, /<summary class="badge">Canceled · Accepted TRX<\/summary>/);
    assert.match(built.main, /&lt;script&gt;/);
    assert.doesNotMatch(built.main, /<script>/);
    assert.doesNotMatch(built.main, /\/secret\//);
    assert.match(built.header, /data-kind="canceled"/);
    assert.doesNotMatch(built.header, /data-kind="pass"/);
    assert.match(built.header, /Canceled · 1 passed, 2 failed, 3 skipped/);

    const legacy = regions({ history: [entry({ id: "old", stage: "qa" })] });
    assert.match(legacy.main, /Execution record/);
    assert.match(legacy.main, /does not contain reconciliation/);
    assert.doesNotMatch(legacy.main, /Accepted TRX/);
    assert.doesNotMatch(legacy.header, /data-kind="canceled"/);
  });

  it("shows the evidence phrase on the hero and leaves a legacy snapshot unlabeled", () => {
    const labeled = regions({
      history: [],
      context: {
        lastKnown: {
          passed: 2,
          failed: 0,
          skipped: 1,
          provenance: "fromLiveSession",
          evidenceCode: "current-cucumber",
        },
      },
    });
    assert.match(labeled.header, /Accepted Cucumber/);
    assert.doesNotMatch(labeled.header, /\/secret\//);
    const unlabeled = regions({
      history: [],
      context: {
        lastKnown: {
          passed: 2,
          failed: 0,
          skipped: 1,
          provenance: "fromHistory",
          evidenceCode: "unspecified",
        },
      },
    });
    assert.doesNotMatch(unlabeled.header, /Accepted TRX/);
    assert.doesNotMatch(unlabeled.header, /Accepted Cucumber/);

    const cucumber = regions({
      history: [
        entry({
          id: "run-cucumber",
          stage: "qa",
          status: "canceled",
          publication: "accepted",
          source: "cucumber",
          authority: "cucumber",
          acceptanceReason: "cucumber-during-run",
          authorityPath: "/secret/cucumber.json",
        }),
      ],
    });
    assert.match(cucumber.main, /Canceled · Accepted Cucumber/);
    assert.match(cucumber.main, /Accepted based on the report's modification time\./);
    assert.doesNotMatch(cucumber.main, /\/secret\//);
  });

  it("scopes totals to the active project and leaves the hero on that project when All is selected", () => {
    const active = "aaaaaaaaaaaaaaaa/A.csproj";
    const history = [
      entry({
        id: "a",
        stage: "test",
        projectKey: active,
        projectLabel: "A.csproj",
        passed: 2,
        failed: 0,
        total: 2,
      }),
      entry({
        id: "b",
        stage: "test",
        projectKey: "bbbbbbbbbbbbbbbb/B.csproj",
        projectLabel: "B.csproj",
        passed: 9,
        failed: 0,
        total: 9,
        status: "canceled",
      }),
    ];
    const context = {
      activeProjectKey: active,
      activeProjectLabel: "A.csproj",
      lastKnown: {
        passed: 7,
        failed: 1,
        skipped: 0,
        provenance: "fromHistory" as const,
      },
    };
    const activeView = regions({ history, context });
    const allView = regions({
      history,
      context,
      filter: { outcome: "all", runKind: "all", projectScope: "all" },
    });
    const narrowed = regions({
      history,
      context,
      filter: { outcome: "any_failure", runKind: "all", projectScope: "active" },
    });

    assert.match(activeView.header, /This project · A\.csproj · History · 1 run · 2 passed/);
    assert.doesNotMatch(activeView.header, /9 passed/);
    assert.match(activeView.header, /class="pass">7</);
    assert.match(allView.header, /All projects · History · 2 runs/);
    assert.match(allView.header, /class="pass">7</);
    assert.match(narrowed.header, /This project · A\.csproj · History · 1 run · 2 passed/);
    assert.match(narrowed.main, /No runs match the current filters/);
    assert.match(activeView.rail, /across every project/);
    assert.match(activeView.rail, /not a measurement of one row/);
    assert.match(activeView.header, /Clear all history/);
    assert.match(t("en", "dashboard.clearHistoryConfirm"), /every saved run in this workspace/);
    assert.match(t("es", "dashboard.clearHistoryConfirm"), /todas las corridas guardadas/);
    assert.doesNotMatch(activeView.main, /<td class="pass">9<\/td>/);
    assert.match(allView.main, /<td class="pass">9<\/td>/);
  });

  it("shows an empty project state without presenting another project's rows", () => {
    const view = regions({
      history: [entry({ id: "legacy", stage: "test", passed: 4, failed: 0, total: 4 })],
      context: { activeProjectKey: "aaaaaaaaaaaaaaaa/A.csproj", activeProjectLabel: "A.csproj" },
    });
    assert.match(view.main, /No saved runs for this project/);
    assert.match(view.main, /All and No project still show the other saved runs/);
    assert.doesNotMatch(view.main, /<td class="pass">4<\/td>/);
    assert.doesNotMatch(view.header, /History ·/);
  });

  it("does not attach a later entry's intervals to results painted by an earlier run", () => {
    const projectKey = "aaaaaaaaaaaaaaaa/A.csproj";
    const published = {
      publication: "accepted" as const,
      source: "trx" as const,
      acceptanceReason: "trx-usable" as const,
      authority: "trx" as const,
    };
    const painted = entry({
      id: "bbbbbbbbbbbbbbbb",
      stage: "test",
      projectKey,
      projectLabel: "A.csproj",
      durationMs: 100,
      ...published,
      intervals: [{ kind: "test-process", status: "measured", durationMs: 50 }],
    });
    const later = entry({
      id: "aaaaaaaaaaaaaaaa",
      stage: "test",
      projectKey,
      timestamp: 2,
      durationMs: 100,
      ...published,
      intervals: [{ kind: "list-tests", status: "measured", durationMs: 4321 }],
    });
    const history = [painted, later];
    const mismatched = regions({
      history,
      context: {
        activeProjectKey: projectKey,
        paintedExecutionId: painted.id,
        lastKnown: {
          passed: painted.passed,
          failed: 0,
          skipped: 0,
          provenance: "fromLiveSession",
          durationMs: later.durationMs,
          historyTimestamp: later.timestamp,
        },
      },
    });
    assert.doesNotMatch(mismatched.header, /4\.3 s/);
    assert.match(mismatched.main, /4\.3 s/);

    const matched = regions({
      history,
      context: {
        activeProjectKey: projectKey,
        paintedExecutionId: later.id,
        lastKnown: {
          passed: 1,
          failed: 0,
          skipped: 0,
          provenance: "fromLiveSession",
          durationMs: later.durationMs,
          historyTimestamp: later.timestamp,
        },
      },
    });
    assert.match(matched.header, /Longest observed: list-tests wait, 4\.3 s/);
    assert.match(matched.header, /title="Finished before the recorded duration\."/);
    assert.doesNotMatch(matched.header, /longest finished observed interval/);
    assert.match(matched.main, /class="timing-rows"/);
    assert.match(matched.main, /About these times/);
    assert.doesNotMatch(matched.main, /Longest observed/);
    assert.doesNotMatch(matched.main, /Project · A\.csproj/);
    assert.match(matched.main, /A\.csproj/);
  });

  it("omits the hero sentence for a rehydrated snapshot, another project, and a legacy entry", () => {
    const projectKey = "aaaaaaaaaaaaaaaa/A.csproj";
    const timed = entry({
      id: "aaaaaaaaaaaaaaaa",
      stage: "test",
      projectKey,
      projectLabel: "A.csproj",
      durationMs: 100,
      publication: "accepted",
      source: "trx",
      acceptanceReason: "trx-usable",
      authority: "trx",
      intervals: [{ kind: "list-tests", status: "measured", durationMs: 4321 }],
    });
    const rehydrated = regions({
      history: [timed],
      context: {
        activeProjectKey: projectKey,
        paintedExecutionId: timed.id,
        lastKnown: {
          passed: 1,
          failed: 0,
          skipped: 0,
          provenance: "fromRehydrate",
          durationMs: 100,
        },
      },
    });
    assert.doesNotMatch(rehydrated.header, /4\.3 s/);

    const other = regions({
      history: [
        timed,
        entry({
          id: "cccccccccccccccc",
          stage: "test",
          projectKey: "bbbbbbbbbbbbbbbb/B.csproj",
          durationMs: 20,
        }),
      ],
      context: {
        activeProjectKey: "bbbbbbbbbbbbbbbb/B.csproj",
        paintedExecutionId: "cccccccccccccccc",
        lastKnown: {
          passed: 1,
          failed: 0,
          skipped: 0,
          provenance: "fromLiveSession",
          durationMs: 20,
        },
      },
    });
    assert.doesNotMatch(other.header, /4\.3 s/);

    const legacy = regions({
      history: [
        entry({
          id: "legacylegacylegacy",
          stage: "test",
          projectKey,
          durationMs: 80,
          publication: "accepted",
          source: "trx",
          acceptanceReason: "trx-usable",
          authority: "trx",
        }),
      ],
      context: {
        activeProjectKey: projectKey,
        lastKnown: {
          passed: 1,
          failed: 0,
          skipped: 0,
          provenance: "fromHistory",
          durationMs: 80,
        },
      },
    });
    assert.doesNotMatch(legacy.header, /Longest observed/);
    assert.doesNotMatch(legacy.main, /timing-rows/);
    assert.match(legacy.main, /Accepted TRX/);
  });
});
