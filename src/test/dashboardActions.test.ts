import * as assert from "assert";
import { describe, it } from "node:test";
import { LastRunSnapshot } from "../core/diagnostics/aiFailureContext";
import { DomainGroup } from "../core/gherkin/model";
import { decideHistoryRerun } from "../core/runner/rerunDecision";
import {
  buildDashboardActionsViewModel,
  canRerunFailedForTarget,
  canClearDashboardHistory,
  parseDashboardWebviewMessage,
  resolveDashboardActionTarget,
} from "../core/results/dashboardActions";
import { RunHistoryEntry } from "../core/results/runHistory";

describe("dashboardActions", () => {
  const domains: DomainGroup[] = [
    {
      name: "General",
      features: [
        {
          name: "Smoke",
          filePath: "/proj/Features/Smoke.feature",
          tags: [],
          scenarios: [{ name: "Add two numbers", tags: [], line: 5, isOutline: false }],
        },
      ],
    },
  ];

  it("resolveDashboardActionTarget prefers session snapshot", () => {
    const snapshot = baseSnapshot({ failed: 2 });
    const target = resolveDashboardActionTarget([], snapshot);
    assert.strictEqual(target?.kind, "session");
    assert.strictEqual(target?.failed, 2);
  });

  it("resolveDashboardActionTarget falls back to latest completed history with failures", () => {
    const history = [
      makeHistoryEntry("1", { failed: 0 }),
      makeHistoryEntry("2", { failed: 3, status: "completed" }),
    ];
    const target = resolveDashboardActionTarget(history, undefined);
    assert.strictEqual(target?.kind, "history");
    assert.strictEqual(target?.entryId, "2");
  });

  it("resolveDashboardActionTarget uses canceled entry when no completed failures", () => {
    const history = [makeHistoryEntry("c", { failed: 1, status: "canceled" })];
    const target = resolveDashboardActionTarget(history, undefined);
    assert.strictEqual(target?.kind, "history");
    assert.strictEqual(target?.entryId, "c");
  });

  it("history rerun resolves both failed scenarios when the project matches", () => {
    const entry = makeHistoryEntry("1", {
      failed: 2,
      projectKey: "proj/App.csproj",
      scenarios: [
        {
          featurePath: "/proj/Features/Smoke.feature",
          scenarioLine: 5,
          scenarioName: "Add two numbers",
          outcome: "failed",
        },
        {
          featurePath: "/proj/Features/Smoke.feature",
          scenarioLine: 10,
          scenarioName: "Other",
          outcome: "failed",
        },
      ],
    });
    const withOther = domains.map((group) => ({
      ...group,
      features: group.features.map((feature) => ({
        ...feature,
        scenarios: [
          ...feature.scenarios,
          { name: "Other", tags: [], line: 10, isOutline: false },
        ],
      })),
    }));
    const decision = decideHistoryRerun({
      entry,
      activeProjectKey: "proj/App.csproj",
      domains: withOther,
    });
    assert.strictEqual(decision.kind, "resolved-intent");
    if (decision.kind === "resolved-intent") {
      assert.strictEqual(decision.targets.length, 2);
      assert.ok(decision.targets.every((target) => target.kind === "scenario"));
    }
  });

  it("canRerunFailedForTarget follows the session decision", () => {
    const target = resolveDashboardActionTarget([], baseSnapshot())!;
    assert.strictEqual(
      canRerunFailedForTarget(
        target,
        { kind: "resolved-intent", targets: [{ kind: "tag", tag: "smoke" }] },
        undefined,
        domains,
        "proj/App.csproj",
      ),
      true,
    );
    assert.strictEqual(
      canRerunFailedForTarget(
        target,
        { kind: "unavailable", reason: "no-failure" },
        undefined,
        domains,
        "proj/App.csproj",
      ),
      false,
    );
  });

  it("buildDashboardActionsViewModel disables copy for history target", () => {
    const history = [makeHistoryEntry("1", { failed: 1, projectKey: "proj/App.csproj" })];
    const vm = buildDashboardActionsViewModel({
      history,
      sessionDecision: { kind: "unavailable", reason: "no-failure" },
      activeProjectKey: "proj/App.csproj",
      domains,
      aiEnabled: true,
    });
    assert.strictEqual(vm.target?.kind, "history");
    assert.strictEqual(vm.canCopyForAi, false);
    assert.strictEqual(vm.canRerunFailed, true);
  });

  it("parseDashboardWebviewMessage whitelists commands", () => {
    assert.strictEqual(parseDashboardWebviewMessage({ command: "showOutput" }), "showOutput");
    assert.strictEqual(parseDashboardWebviewMessage({ command: "clearHistory" }), "clearHistory");
    assert.strictEqual(parseDashboardWebviewMessage({ command: "evil" }), undefined);
    assert.strictEqual(canClearDashboardHistory(true), false);
    assert.strictEqual(canClearDashboardHistory(false), true);
  });
});

function baseSnapshot(overrides: Partial<LastRunSnapshot["summary"]> = {}): LastRunSnapshot {
  return {
    timestamp: 1000,
    stage: "test",
    mode: "debug",
    scopeLabels: ["all tests"],
    projectDir: "/proj",
    exitCode: 1,
    summary: { passed: 0, failed: 1, skipped: 0, total: 1, ...overrides },
    outputForAnalysis: "",
    failedScenarios: [],
    evidence: [],
  };
}

function makeHistoryEntry(
  id: string,
  opts: {
    failed?: number;
    status?: "completed" | "canceled";
    projectKey?: string;
    scenarios?: RunHistoryEntry["scenarios"];
  } = {},
): RunHistoryEntry {
  return {
    id,
    timestamp: Date.now(),
    stage: "test",
    mode: "debug",
    passed: 0,
    failed: opts.failed ?? 1,
    skipped: 0,
    total: opts.failed ?? 1,
    status: opts.status,
    ...(opts.projectKey ? { projectKey: opts.projectKey } : {}),
    scenarios: opts.scenarios ?? [
      {
        featurePath: "/proj/Features/Smoke.feature",
        scenarioLine: 5,
        scenarioName: "Add two numbers",
        outcome: "failed",
      },
    ],
  };
}
