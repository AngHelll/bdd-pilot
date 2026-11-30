import * as assert from "assert";
import { describe, it } from "node:test";
import { discoverDomains } from "../core/gherkin/discovery";
import { DomainGroup } from "../core/gherkin/model";
import { resetTraceState, startTraceSession } from "../core/observability/lifecycleTrace";
import { featureClassName, sanitizeIdentifier } from "../core/runner/filterBuilder";
import { DEFAULT_FILTER_MAPPING, FilterMappingConfig } from "../core/runner/filterMapping";
import {
  assessRerunFinish,
  decideHistoryRerun,
  decideSessionRerun,
  opaqueReplayCompatible,
  performRerunDecision,
  RerunDecision,
  RerunFinishInput,
  RerunInstall,
  traceRerunRequest,
} from "../core/runner/rerunDecision";
import { RunTarget } from "../core/runner/runTarget";
import { UnifiedSummary } from "../core/results/resultLoader";
import { RunHistoryEntry } from "../core/results/runHistory";
import { resolveInvocationSelection } from "../core/runner/selectionResolver";

const feature = {
  name: "Orders",
  filePath: "/proj/Features/Orders.feature",
  tags: [],
  scenarios: [{ name: "Place order", tags: [], line: 12, isOutline: false }],
};

const scenarioTarget: RunTarget = {
  kind: "scenario",
  feature,
  scenario: feature.scenarios[0]!,
};

const domains: DomainGroup[] = [{ name: "Orders", features: [feature] }];

function summary(
  rows: Array<{ testName: string; outcome: "passed" | "failed" | "skipped" | "unknown" }>,
  overrides: Partial<Pick<UnifiedSummary, "total" | "passed" | "failed" | "skipped">> = {},
): UnifiedSummary {
  const passed = rows.filter((row) => row.outcome === "passed").length;
  const failed = rows.filter((row) => row.outcome === "failed").length;
  const skipped = rows.filter((row) => row.outcome === "skipped").length;
  return {
    source: "trx",
    total: overrides.total ?? rows.length,
    passed: overrides.passed ?? passed,
    failed: overrides.failed ?? failed,
    skipped: overrides.skipped ?? skipped,
    results: rows,
  };
}

function finish(overrides: Partial<RerunFinishInput> = {}): RerunFinishInput {
  return {
    canceled: false,
    publication: "accepted",
    runner: "vstest",
    mapping: DEFAULT_FILTER_MAPPING,
    mtpMode: "legacy",
    targets: [scenarioTarget],
    domains,
    projectKey: "orders/Orders.csproj",
    summary: summary([{ testName: "OrdersFeature.PlaceOrder", outcome: "failed" }]),
    ...overrides,
  };
}

describe("rerun decision", () => {
  it("resolves a recovered intention and asks the resolver for the strategy", async () => {
    const install = assessRerunFinish(finish());
    assert.strictEqual(install.action, "replace");
    if (install.action !== "replace") {
      return;
    }
    const decision = decideSessionRerun({
      slot: install.slot,
      activeProjectKey: "orders/Orders.csproj",
      domains,
      runner: "vstest",
      mapping: DEFAULT_FILTER_MAPPING,
    });
    assert.strictEqual(decision.kind, "resolved-intent");
    if (decision.kind !== "resolved-intent") {
      return;
    }
    const strategy = resolveInvocationSelection({
      targets: decision.targets,
      domains,
      mapping: DEFAULT_FILTER_MAPPING,
      runner: "vstest",
      facts: { generatorHint: "unverified", customConfig: false },
      projectDir: "/proj",
    });
    assert.ok(strategy.vstestFilter);
    const calls = { targets: 0, opaque: 0 };
    await performRerunDecision(decision, effects(calls));
    assert.strictEqual(calls.targets, 1);
    assert.strictEqual(calls.opaque, 0);
  });

  it("revalidates at request time after the action was enabled", async () => {
    const install = assessRerunFinish(finish());
    assert.strictEqual(install.action, "replace");
    if (install.action !== "replace") {
      return;
    }
    const enabled = decideSessionRerun({
      slot: install.slot,
      activeProjectKey: "orders/Orders.csproj",
      domains,
      runner: "vstest",
      mapping: DEFAULT_FILTER_MAPPING,
    });
    assert.strictEqual(enabled.kind, "resolved-intent");
    const stale = decideSessionRerun({
      slot: install.slot,
      activeProjectKey: "orders/Orders.csproj",
      domains: [],
      runner: "vstest",
      mapping: DEFAULT_FILTER_MAPPING,
    });
    assert.deepStrictEqual(stale, { kind: "unavailable", reason: "target-missing" });
    const calls = { targets: 0, opaque: 0 };
    await performRerunDecision(stale, effects(calls));
    assert.strictEqual(calls.targets, 0);
    assert.strictEqual(calls.opaque, 0);
  });

  it("refuses another project, a missing project, and a partial attribution", async () => {
    const install = assessRerunFinish(finish());
    assert.strictEqual(install.action, "replace");
    if (install.action !== "replace") {
      return;
    }
    assert.strictEqual(
      reasonOf(
        decideSessionRerun({
          slot: install.slot,
          activeProjectKey: "other/Other.csproj",
          domains,
          runner: "vstest",
          mapping: DEFAULT_FILTER_MAPPING,
        }),
      ),
      "project-mismatch",
    );
    const missing = assessRerunFinish(finish({ projectKey: undefined }));
    assert.deepStrictEqual(missing, { action: "replace", slot: { status: "blocked", reason: "project-missing" } });
    const partial = assessRerunFinish(
      finish({
        summary: summary([
          { testName: "OrdersFeature.PlaceOrder", outcome: "failed" },
          { testName: "HelperTests.Other", outcome: "failed" },
        ]),
        rawFilter: "Category=smoke",
        executedFilter: "Category=smoke",
      }),
    );
    assert.deepStrictEqual(partial, {
      action: "replace",
      slot: { status: "blocked", reason: "partial-attribution" },
    });
    await assertNoRun(asUnavailable(partial));
  });

  it("repeats an opaque filter and refuses skipped, partial, empty, and incompatible MTP input", async () => {
    const opaque = assessRerunFinish(
      finish({
        targets: [{ kind: "all" }],
        rawFilter: "Category=smoke",
        executedFilter: "Category=smoke",
        summary: summary([{ testName: "HelperTests.Other", outcome: "failed" }]),
      }),
    );
    assert.strictEqual(opaque.action, "replace");
    if (opaque.action !== "replace" || opaque.slot.status !== "ready") {
      assert.fail("opaque filter was not stored");
      return;
    }
    assert.strictEqual(opaque.slot.record.kind, "opaque");
    const decision = decideSessionRerun({
      slot: opaque.slot,
      activeProjectKey: "orders/Orders.csproj",
      domains,
      runner: "vstest",
      mapping: DEFAULT_FILTER_MAPPING,
    });
    assert.deepStrictEqual(decision, { kind: "opaque-filter", filter: "Category=smoke" });
    const calls = { targets: 0, opaque: 0 };
    await performRerunDecision(decision, effects(calls));
    assert.strictEqual(calls.opaque, 1);

    const skipped = assessRerunFinish(
      finish({
        targets: [{ kind: "all" }],
        rawFilter: "Category=smoke",
        executedFilter: "Category=smoke",
        summary: summary([
          { testName: "HelperTests.One", outcome: "failed" },
          { testName: "HelperTests.Two", outcome: "skipped" },
        ]),
      }),
    );
    assert.deepStrictEqual(skipped, {
      action: "replace",
      slot: { status: "blocked", reason: "incomplete-results" },
    });

    const partial = assessRerunFinish(
      finish({
        targets: [{ kind: "all" }],
        rawFilter: "Category=smoke",
        executedFilter: "Category=smoke",
        summary: summary([{ testName: "HelperTests.One", outcome: "failed" }], { total: 2, failed: 2 }),
      }),
    );
    assert.deepStrictEqual(partial, {
      action: "replace",
      slot: { status: "blocked", reason: "incomplete-results" },
    });

    const empty = assessRerunFinish(
      finish({
        targets: [{ kind: "all" }],
        rawFilter: "   ",
        executedFilter: undefined,
        summary: summary([{ testName: "HelperTests.One", outcome: "failed" }]),
      }),
    );
    assert.deepStrictEqual(empty, { action: "replace", slot: { status: "blocked", reason: "empty-filter" } });
    await assertNoRun(asUnavailable(empty));

    const dropped = assessRerunFinish(
      finish({
        targets: [{ kind: "all" }],
        runner: "mtp",
        rawFilter: "not a filter",
        executedFilter: "not a filter",
        summary: summary([{ testName: "HelperTests.One", outcome: "failed" }]),
      }),
    );
    assert.deepStrictEqual(dropped, {
      action: "replace",
      slot: { status: "blocked", reason: "mtp-incompatible" },
    });
    assert.strictEqual(opaqueReplayCompatible("Category=smoke", "mtp"), true);
    assert.strictEqual(opaqueReplayCompatible("not a filter", "mtp"), false);

    const resolved = assessRerunFinish(
      finish({
        targets: [{ kind: "all" }],
        runner: "mtp",
        mtpMode: "resolved",
        rawFilter: "Category=smoke",
        executedFilter: "Category=smoke",
        summary: summary([{ testName: "HelperTests.One", outcome: "failed" }]),
      }),
    );
    assert.deepStrictEqual(resolved, {
      action: "replace",
      slot: { status: "blocked", reason: "mtp-incompatible" },
    });
  });

  it("keeps the previous slot when a run is canceled before evidence and blocks a canceled acceptance", () => {
    assert.deepStrictEqual(
      assessRerunFinish(finish({ canceled: true, publication: undefined, summary: undefined })),
      { action: "keep" },
    );
    assert.deepStrictEqual(
      assessRerunFinish(finish({ canceled: true, publication: "partial-live", summary: undefined, observedFailed: 0 })),
      { action: "replace", slot: { status: "empty" } },
    );
    assert.deepStrictEqual(
      assessRerunFinish(
        finish({ canceled: true, publication: "partial-live", summary: undefined, observedFailed: 1 }),
      ),
      { action: "replace", slot: { status: "blocked", reason: "not-accepted" } },
    );
    assert.deepStrictEqual(
      assessRerunFinish(finish({ canceled: true })),
      { action: "replace", slot: { status: "blocked", reason: "canceled" } },
    );
    assert.deepStrictEqual(
      assessRerunFinish(finish({ publication: undefined, summary: undefined })),
      { action: "replace", slot: { status: "blocked", reason: "not-accepted" } },
    );
  });

  it("refuses history without a project, an outline, or a name-only identity", async () => {
    const entry = historyEntry();
    assert.strictEqual(
      reasonOf(decideHistoryRerun({ entry, activeProjectKey: "orders/Orders.csproj", domains })),
      "project-missing",
    );
    const owned = { ...entry, projectKey: "orders/Orders.csproj" };
    const decision = decideHistoryRerun({ entry: owned, activeProjectKey: "orders/Orders.csproj", domains });
    assert.strictEqual(decision.kind, "resolved-intent");
    assert.strictEqual(
      reasonOf(decideHistoryRerun({ entry: owned, activeProjectKey: "other/Other.csproj", domains })),
      "project-mismatch",
    );
    const outline = {
      ...owned,
      scenarios: owned.scenarios,
    };
    const outlineDomains: DomainGroup[] = [
      {
        name: "Orders",
        features: [
          {
            ...feature,
            scenarios: [{ ...feature.scenarios[0]!, isOutline: true, examples: [{ rowIndex: 0, line: 20, headers: ["a"], values: ["b"], label: "a=b" }] }],
          },
        ],
      },
    ];
    assert.strictEqual(
      reasonOf(
        decideHistoryRerun({ entry: outline, activeProjectKey: owned.projectKey, domains: outlineDomains }),
      ),
      "outline-unknown",
    );
    const nameless = {
      ...owned,
      scenarios: [{ ...owned.scenarios[0]!, featurePath: "", scenarioLine: 0 }],
    };
    assert.strictEqual(
      reasonOf(decideHistoryRerun({ entry: nameless, activeProjectKey: owned.projectKey, domains })),
      "target-missing",
    );
    await assertNoRun(
      decideHistoryRerun({ entry, activeProjectKey: "orders/Orders.csproj", domains }),
    );
  });

  it("does not rerun when the mapping or the runner changed", () => {
    const install = assessRerunFinish(
      finish({
        targets: [{ kind: "all" }],
        rawFilter: "Category=smoke",
        executedFilter: "Category=smoke",
        summary: summary([{ testName: "HelperTests.Other", outcome: "failed" }]),
      }),
    );
    assert.strictEqual(install.action, "replace");
    if (install.action !== "replace") {
      return;
    }
    const other: FilterMappingConfig = { ...DEFAULT_FILTER_MAPPING, tagTraitName: "TestCategory" };
    assert.strictEqual(
      reasonOf(
        decideSessionRerun({
          slot: install.slot,
          activeProjectKey: "orders/Orders.csproj",
          domains,
          runner: "vstest",
          mapping: other,
        }),
      ),
      "mapping-mismatch",
    );
    assert.strictEqual(
      reasonOf(
        decideSessionRerun({
          slot: install.slot,
          activeProjectKey: "orders/Orders.csproj",
          domains,
          runner: "mtp",
          mapping: DEFAULT_FILTER_MAPPING,
        }),
      ),
      "runner-mismatch",
    );
  });
});

function historyEntry(): RunHistoryEntry {
  return {
    id: "e1",
    timestamp: 1,
    stage: "test",
    mode: "parallel",
    passed: 0,
    failed: 1,
    skipped: 0,
    total: 1,
    filter: "FullyQualifiedName~ShouldNotBeRead",
    scenarios: [
      {
        featurePath: feature.filePath,
        scenarioLine: 12,
        scenarioName: "Place order",
        outcome: "failed",
      },
    ],
  };
}

function reasonOf(decision: RerunDecision): string {
  return decision.kind === "unavailable" ? decision.reason : decision.kind;
}

function asUnavailable(install: RerunInstall): RerunDecision {
  if (install.action === "replace" && install.slot.status === "blocked") {
    return { kind: "unavailable", reason: install.slot.reason };
  }
  return { kind: "unavailable", reason: "no-failure" };
}

async function assertNoRun(decision: RerunDecision): Promise<void> {
  const calls = { targets: 0, opaque: 0 };
  await performRerunDecision(decision, effects(calls));
  assert.strictEqual(calls.targets, 0);
  assert.strictEqual(calls.opaque, 0);
}

function effects(calls: { targets: number; opaque: number }) {
  return {
    executeTargets: () => {
      calls.targets += 1;
    },
    executeOpaque: () => {
      calls.opaque += 1;
    },
    notify: () => undefined,
  };
}

describe("minimal-bdd Run All rerun", () => {
  const projectKey = "sample/MinimalBdd.csproj";

  it("recovers the two failed Welcome user rows without running the suite", async () => {
    const { domains, projectDir, greetings, welcome, rowName } = sample();
    const rows = [
      { testName: rowName("Alice"), outcome: "failed" as const },
      { testName: rowName("Bob"), outcome: "failed" as const },
      { testName: "SmokeFeature.SystemIsReady", outcome: "passed" as const },
      { testName: "SmokeFeature.AddTwoNumbers", outcome: "passed" as const },
      { testName: "SmokeFeature.AddTwoNumbers", outcome: "passed" as const },
      { testName: "E_CommerceFeature.StoreIsAvailable", outcome: "passed" as const },
    ];
    const decision = decisionFor([{ kind: "all" }], domains, projectKey, rows);
    assert.strictEqual(decision.kind, "resolved-intent");
    if (decision.kind !== "resolved-intent") {
      return;
    }
    assert.deepStrictEqual(
      decision.targets.map((target) => (target.kind === "outlineRow" ? target.example.values.join(",") : target.kind)),
      ["Alice", "Bob"],
    );
    assert.ok(decision.targets.every((target) => target.kind === "outlineRow"));
    const strategy = resolveInvocationSelection({
      targets: decision.targets,
      domains,
      mapping: DEFAULT_FILTER_MAPPING,
      runner: "vstest",
      facts: { generatorHint: "unverified", customConfig: false },
      projectDir,
    });
    assert.ok(strategy.vstestFilter?.includes("DisplayName~"));
    assert.ok(strategy.vstestFilter?.includes("Alice"));
    assert.ok(strategy.vstestFilter?.includes("Bob"));
    assert.notStrictEqual(strategy.precision, "unfiltered");
    assert.notStrictEqual(strategy.vstestFilter, `FeatureTitle=${greetings.name}`);
    const calls = { targets: 0, opaque: 0 };
    const events: Array<{ event?: string; decision?: string; targetKinds?: string; surface?: string }> = [];
    startTraceSession((line) => {
      events.push(JSON.parse(line) as { event?: string; decision?: string; targetKinds?: string; surface?: string });
    });
    traceRerunRequest("command", decision);
    resetTraceState();
    await performRerunDecision(decision, effects(calls));
    assert.strictEqual(calls.targets, 1);
    assert.strictEqual(calls.opaque, 0);
    const traced = events.find((event) => event.event === "rerun.requested");
    assert.strictEqual(traced?.surface, "command");
    assert.strictEqual(traced?.decision, "resolved-intent");
    assert.strictEqual(traced?.targetKinds, "outlineRow:2");
    assert.ok(welcome);
  });

  it("keeps both failed rows when the run was the Greetings feature", () => {
    const { domains, greetings, rowName } = sample();
    const decision = decisionFor(
      [{ kind: "feature", feature: greetings }],
      domains,
      projectKey,
      [
        { testName: rowName("Alice"), outcome: "failed" },
        { testName: rowName("Bob"), outcome: "failed" },
      ],
    );
    assert.strictEqual(decision.kind, "resolved-intent");
    if (decision.kind !== "resolved-intent") {
      return;
    }
    assert.deepStrictEqual(
      decision.targets.map((target) => (target.kind === "outlineRow" ? target.example.values[0] : target.kind)),
      ["Alice", "Bob"],
    );
  });

  it("reruns only the failed Welcome user row", () => {
    const { domains, rowName } = sample();
    const decision = decisionFor(
      [{ kind: "all" }],
      domains,
      projectKey,
      [
        { testName: rowName("Alice"), outcome: "failed" },
        { testName: rowName("Bob"), outcome: "passed" },
      ],
    );
    assert.strictEqual(decision.kind, "resolved-intent");
    if (decision.kind !== "resolved-intent") {
      return;
    }
    assert.strictEqual(decision.targets.length, 1);
    assert.strictEqual(decision.targets[0]?.kind, "outlineRow");
    if (decision.targets[0]?.kind === "outlineRow") {
      assert.deepStrictEqual(decision.targets[0].example.values, ["Alice"]);
    }
  });

  it("reruns the failed Add two numbers rows from the observed feature TRX", async () => {
    const { domains, projectDir, smoke } = sample();
    const first =
      'Add two numbers(first: "1", second: "2", result: "3", __pickleIndex: "1", exampleTags: [])';
    const second =
      'Add two numbers(first: "5", second: "7", result: "12", __pickleIndex: "2", exampleTags: [])';
    const decision = decisionFor(
      [{ kind: "feature", feature: smoke }],
      domains,
      projectKey,
      [
        { testName: first, outcome: "failed" },
        { testName: second, outcome: "failed" },
        { testName: "System is ready", outcome: "passed" },
      ],
    );
    assert.strictEqual(decision.kind, "resolved-intent");
    if (decision.kind !== "resolved-intent") {
      return;
    }
    assert.deepStrictEqual(
      decision.targets.map((target) => (target.kind === "outlineRow" ? target.example.values.join("/") : target.kind)),
      ["1/2/3", "5/7/12"],
    );
    const doubled = decisionFor(
      [{ kind: "feature", feature: smoke }],
      [...domains, ...domains],
      projectKey,
      [
        { testName: first, outcome: "failed" },
        { testName: second, outcome: "failed" },
        { testName: "System is ready", outcome: "passed" },
      ],
    );
    assert.strictEqual(doubled.kind, "resolved-intent");
    const strategy = resolveInvocationSelection({
      targets: decision.targets,
      domains,
      mapping: DEFAULT_FILTER_MAPPING,
      runner: "vstest",
      facts: { generatorHint: "unverified", customConfig: false },
      projectDir,
    });
    assert.ok(strategy.vstestFilter?.includes("DisplayName~"));
    assert.ok(strategy.vstestFilter?.includes("%2212%22"));
    assert.notStrictEqual(strategy.precision, "unfiltered");
    const calls = { targets: 0, opaque: 0 };
    await performRerunDecision(decision, effects(calls));
    assert.strictEqual(calls.targets, 1);
    assert.strictEqual(calls.opaque, 0);
  });

  it("reruns only the failed Add two numbers row", () => {
    const { domains, smoke } = sample();
    const decision = decisionFor(
      [{ kind: "feature", feature: smoke }],
      domains,
      projectKey,
      [
        {
          testName:
            'Add two numbers(first: "1", second: "2", result: "3", __pickleIndex: "1", exampleTags: [])',
          outcome: "failed",
        },
        {
          testName:
            'Add two numbers(first: "5", second: "7", result: "12", __pickleIndex: "2", exampleTags: [])',
          outcome: "passed",
        },
        { testName: "System is ready", outcome: "passed" },
      ],
    );
    assert.strictEqual(decision.kind, "resolved-intent");
    if (decision.kind !== "resolved-intent") {
      return;
    }
    assert.deepStrictEqual(
      decision.targets.map((target) =>
        target.kind === "outlineRow" ? target.example.values.join("/") : target.kind,
      ),
      ["1/2/3"],
    );
  });

  it("keeps two different features ambiguous", () => {
    const { domains, smoke } = sample();
    const copy = {
      ...smoke,
      filePath: smoke.filePath.replace(/Smoke\.feature$/, "SmokeCopy.feature"),
      scenarios: smoke.scenarios.map((scenario) => ({
        ...scenario,
        examples: scenario.examples?.map((example) => ({ ...example })),
      })),
    };
    const doubled: DomainGroup[] = domains.map((group) => ({
      ...group,
      features: [...group.features, copy],
    }));
    const decision = decisionFor(
      [{ kind: "all" }],
      doubled,
      projectKey,
      [
        {
          testName:
            'Add two numbers(first: "5", second: "7", result: "12", __pickleIndex: "2", exampleTags: [])',
          outcome: "failed",
        },
      ],
    );
    assert.deepStrictEqual(decision, {
      kind: "unavailable",
      reason: "target-ambiguous",
      ambiguity: "attribution",
    });
  });

  it("clears the rerun slot after a later passing run", () => {
    const { domains } = sample();
    const cleared = assessRerunFinish(
      finish({
        targets: [{ kind: "all" }],
        domains,
        projectKey,
        summary: summary([
          { testName: "SmokeFeature.SystemIsReady", outcome: "passed" },
          { testName: "E_CommerceFeature.StoreIsAvailable", outcome: "passed" },
        ]),
      }),
    );
    assert.strictEqual(cleared.action, "replace");
    if (cleared.action !== "replace") {
      return;
    }
    assert.deepStrictEqual(cleared.slot, { status: "empty" });
    const decision = decideSessionRerun({
      slot: cleared.slot,
      activeProjectKey: projectKey,
      domains,
      runner: "vstest",
      mapping: DEFAULT_FILTER_MAPPING,
    });
    assert.deepStrictEqual(decision, { kind: "unavailable", reason: "no-failure" });
  });
});

function sample() {
  const projectDir = `${process.cwd()}/samples/minimal-bdd`;
  const domains = discoverDomains(projectDir);
  const greetings = domains.flatMap((group) => group.features).find((item) => item.name === "Greetings");
  if (!greetings) {
    throw new Error("Greetings feature was not discovered");
  }
  const welcome = greetings.scenarios.find((scenario) => scenario.name === "Welcome user");
  const smoke = domains.flatMap((group) => group.features).find((item) => item.name === "Smoke");
  if (!welcome || !smoke) {
    throw new Error("minimal-bdd scenarios were not discovered");
  }
  const rowName = (value: string) =>
    `${featureClassName(greetings.name)}.${sanitizeIdentifier(welcome.name)}(name: "${value}", exampleTags: [])`;
  return { domains, projectDir, greetings, welcome, smoke, rowName };
}

function decisionFor(
  targets: RunTarget[],
  domains: DomainGroup[],
  projectKey: string,
  rows: Array<{ testName: string; outcome: "passed" | "failed" }>,
): RerunDecision {
  const install = assessRerunFinish(
    finish({
      targets,
      domains,
      projectKey,
      summary: summary(rows),
    }),
  );
  assert.strictEqual(install.action, "replace");
  if (install.action !== "replace") {
    return { kind: "unavailable", reason: "not-accepted" };
  }
  return decideSessionRerun({
    slot: install.slot,
    activeProjectKey: projectKey,
    domains,
    runner: "vstest",
    mapping: DEFAULT_FILTER_MAPPING,
  });
}
