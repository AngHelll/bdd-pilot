import * as assert from "assert";
import * as fs from "fs";
import { createRequire } from "module";
import * as os from "os";
import * as path from "path";
import { afterEach, before, beforeEach, describe, it } from "node:test";
import type * as vscode from "vscode";
import type { createRunExecutor as CreateRunExecutor, RunExecutionDeps } from "../activation/runExecution";
import { parseFeature } from "../core/gherkin/parser";
import { outlineWithRowsContextValue, contextValueAllowsRunAndDebug, TREE_ITEM_CONTEXT } from "../core/gherkin/treeIdentity";
import { readDeclaredOutline, queryDeclaredRows } from "../core/gherkin/theoryKnowledge";
import { freezeCatalog } from "../core/results/frozenCatalog";
import { demonstratedScenarios, reconcile } from "../core/results/reconciliation";
import { readSourceRevision } from "../core/results/rowIdentity";
import {
  conductDeclaredRowSelection,
  DeclaredRowRunContext,
  DeclaredSelectionGate,
  planDeclaredRowRun,
  reviewDeclaredSelectionGate,
} from "../core/runner/declaredRowSelection";
import { DEFAULT_FILTER_MAPPING } from "../core/runner/filterMapping";
import { buildFilter } from "../core/runner/filterBuilder";
import { collectOutcomeKeysForTargets } from "../core/runner/runScope";
import { createRunOwnershipState, type RunOwnershipState } from "../core/runner/runOwnership";
import { ProjectSelectionFacts } from "../core/runner/selectionFacts";
import { resolveInvocationSelection, shouldWarnApproximateSelection } from "../core/runner/selectionResolver";
import { readTestRunner } from "../core/runner/testRunner";
import { sanitize } from "../security/sanitizer";
import { installFakeVscodeHost, type FakeVscodeHost } from "./helpers/fakeVscodeHost";
import type { DomainGroup, FeatureInfo } from "../core/gherkin/model";
import type { RunRequest, RunService } from "../providers/runService";
import type { LocaleService } from "../providers/localeService";
import type { ProjectContext } from "../providers/testController";
import type { TestTreeProvider } from "../providers/testTreeProvider";

const facts: ProjectSelectionFacts = { generatorHint: "unverified", config: { admission: "admitted", causes: [] } };
const reqnroll: ProjectSelectionFacts = {
  generatorHint: "reqnroll",
  config: { admission: "admitted", causes: [] },
  rootNamespace: "Sample",
};

function feature(text: string, filePath = "/proj/Features/Pay.feature"): FeatureInfo {
  return parseFeature(filePath, text);
}

function contextOf(parsed: FeatureInfo, sourceRevision = "rev"): DeclaredRowRunContext {
  const scenario = parsed.scenarios[0];
  return {
    feature: parsed,
    scenario,
    outline: readDeclaredOutline(parsed, scenario),
    sourceRevision,
    projectDir: "/proj",
    testTarget: "/proj/Pay.csproj",
    runner: "vstest",
    facts,
    mapping: DEFAULT_FILTER_MAPPING,
  };
}

const identical = `Feature: Pay
  Scenario Outline: Amount
    Then <currency>
    @negative
    Examples:
      | currency |
      | MXN |
    Examples:
      | currency |
      | MXN |
`;

const mixedEmpty = `Feature: Pay
  Scenario Outline: Amount
    Then <currency>
    @negative
    Examples:
      | currency |
      | MXN |
      |  |
`;

const cased = `Feature: Pay
  Scenario Outline: Amount
    Then <currency> <note>
    Examples:
      | currency | note |
      | MXN | |
      | mxn | ok |
      | USD |
`;

const duplicateHeader = `Feature: Pay
  Scenario Outline: Amount
    Then <a>
    Examples:
      | a | a |
      | MXN | other |
`;

describe("declared row query", () => {
  it("keeps case, empty present cells, and declared order", () => {
    const parsed = feature(cased);
    const outline = readDeclaredOutline(parsed, parsed.scenarios[0]);
    const mxn = queryDeclaredRows(outline, { kind: "parameter", header: "currency", value: "MXN" });
    const folded = queryDeclaredRows(outline, { kind: "parameter", header: "currency", value: "mxn" });
    const emptyNote = queryDeclaredRows(outline, { kind: "parameter", header: "note", value: "" });
    const missing = queryDeclaredRows(outline, { kind: "parameter", header: "absent", value: "MXN" });
    assert.deepStrictEqual(mxn.matches.map((match) => match.row.rowIndex), [0]);
    assert.deepStrictEqual(folded.matches.map((match) => match.row.rowIndex), [1]);
    assert.deepStrictEqual(emptyNote.matches.map((match) => match.row.rowIndex), [0]);
    assert.strictEqual(missing.matches.length, 0);
    assert.notStrictEqual(mxn.matches[0]?.row.fingerprint, folded.matches[0]?.row.fingerprint);
  });

  it("matches a repeated header by any present cell and does not match a padded cell", () => {
    const parsed = feature(duplicateHeader);
    const outline = readDeclaredOutline(parsed, parsed.scenarios[0]);
    const matched = queryDeclaredRows(outline, { kind: "parameter", header: "a", value: "MXN" });
    assert.strictEqual(matched.matches.length, 1);
    assert.strictEqual(outline.losses.some((loss) => loss.kind === "duplicate-header"), true);
    const padded = feature(cased);
    const paddedOutline = readDeclaredOutline(padded, padded.scenarios[0]);
    const noteOnShortRow = queryDeclaredRows(paddedOutline, { kind: "parameter", header: "note", value: "" });
    assert.deepStrictEqual(noteOnShortRow.matches.map((match) => match.row.rowIndex), [0]);
  });
});

describe("declared row plan", () => {
  it("keeps only the tagged row and warns about the identical row in another block", () => {
    const current = contextOf(feature(identical));
    const plan = planDeclaredRowRun(current, { kind: "exampleTag", tag: "Negative" });
    assert.strictEqual(plan.status, "ready");
    if (plan.status !== "ready") {
      return;
    }
    assert.deepStrictEqual(plan.targets.map((target) => target.kind === "outlineRow" && target.example.rowIndex), [0]);
    assert.strictEqual(plan.alsoIncludedKeys.length, 1);
    assert.strictEqual(plan.alsoIncludedKeys[0]?.endsWith("::row1"), true);
    assert.strictEqual(plan.notice.extraRowIndexes[0], 2);
    assert.strictEqual(plan.strategy.precision, "approximate");
    assert.strictEqual(plan.strategy.reason, "row-unmodified");
    assert.strictEqual(shouldWarnApproximateSelection(plan.strategy), false);
    const keys = collectOutcomeKeysForTargets(plan.targets, [{ name: "Pay", features: [current.feature] }]);
    assert.ok(keys instanceof Set);
    assert.strictEqual(keys.size, 1);
    assert.strictEqual([...keys][0]?.endsWith("::row0"), true);
  });

  it("blocks the whole selection when one requested row has no cell the filter can name", () => {
    const plan = planDeclaredRowRun(contextOf(feature(mixedEmpty)), { kind: "exampleTag", tag: "negative" });
    assert.strictEqual(plan.status, "not-representable");
  });

  it("does not widen Run by Tag when the tag exists only on Examples", () => {
    const parsed = feature(identical);
    const domains = [{ name: "Pay", features: [parsed] }];
    const strategy = resolveInvocationSelection({
      targets: [{ kind: "tag", tag: "negative" }],
      domains,
      mapping: DEFAULT_FILTER_MAPPING,
      runner: "vstest",
      facts: reqnroll,
      projectDir: "/proj",
    });
    assert.strictEqual(strategy.precision, "specific");
    assert.strictEqual(strategy.vstestFilter, "Category=negative");
    const tagKeys = collectOutcomeKeysForTargets([{ kind: "tag", tag: "negative" }], domains);
    assert.ok(tagKeys instanceof Set);
    assert.strictEqual(tagKeys.size, 0);
  });
});

describe("declared row interaction", () => {
  function stable(current: DeclaredRowRunContext) {
    return {
      started: current,
      kind: "exampleTag" as const,
      pick: async () => "negative",
      confirm: async () => true,
      reload: () => current,
    };
  }

  it("does not run when confirmation is declined", async () => {
    const current = contextOf(feature(identical));
    let confirmed = false;
    const result = await conductDeclaredRowSelection({
      ...stable(current),
      confirm: async (notice) => {
        confirmed = true;
        assert.strictEqual(notice.requestedCount, 1);
        assert.strictEqual(notice.extraCount, 1);
        assert.strictEqual(notice.precision, "approximate");
        return false;
      },
    });
    assert.strictEqual(confirmed, true);
    assert.deepStrictEqual(result, { action: "stop", reason: "canceled" });
  });

  it("stops when the feature changes while the Quick Pick is open", async () => {
    const current = contextOf(feature(identical));
    let picks = 0;
    const result = await conductDeclaredRowSelection({
      ...stable(current),
      pick: async () => {
        picks += 1;
        return "negative";
      },
      reload: () => ({ ...current, sourceRevision: "changed" }),
      confirm: async () => {
        throw new Error("confirm");
      },
    });
    assert.strictEqual(picks, 1);
    assert.deepStrictEqual(result, { action: "stop", reason: "stale-pick" });
  });

  it("stops when the feature changes during confirmation", async () => {
    const current = contextOf(feature(identical));
    let accepted = false;
    const result = await conductDeclaredRowSelection({
      ...stable(current),
      confirm: async () => {
        accepted = true;
        return true;
      },
      reload: () => (accepted ? { ...current, sourceRevision: "changed" } : current),
    });
    assert.deepStrictEqual(result, { action: "stop", reason: "stale-confirm" });
  });

  it("stops before confirmation when any requested row is not representable", async () => {
    const current = contextOf(feature(mixedEmpty));
    let confirmed = false;
    const result = await conductDeclaredRowSelection({
      ...stable(current),
      confirm: async () => {
        confirmed = true;
        return true;
      },
    });
    assert.strictEqual(confirmed, false);
    assert.deepStrictEqual(result, { action: "stop", reason: "not-representable" });
  });
});

describe("declared selection gate", () => {
  function gateFor(current: DeclaredRowRunContext): DeclaredSelectionGate {
    const plan = planDeclaredRowRun(current, { kind: "exampleTag", tag: "negative" });
    assert.strictEqual(plan.status, "ready");
    if (plan.status !== "ready") {
      throw new Error("plan");
    }
    return {
      featurePath: current.feature.filePath,
      scenarioLine: current.scenario.line,
      scenarioName: current.scenario.name,
      sourceRevision: current.sourceRevision,
      requested: plan.requested,
      projectDir: current.projectDir,
      testTarget: current.testTarget,
      runner: current.runner,
      strategy: {
        precision: plan.strategy.precision,
        reason: plan.strategy.reason,
        vstestFilter: plan.strategy.vstestFilter,
      },
    };
  }

  it("accepts the same source, project, runner, and strategy", () => {
    const current = contextOf(feature(identical));
    const verdict = reviewDeclaredSelectionGate(gateFor(current), {
      source: { readable: true, revision: current.sourceRevision },
      projectDir: current.projectDir,
      testTarget: current.testTarget,
      runner: current.runner,
      mapping: current.mapping,
      facts: current.facts,
      feature: current.feature,
      scenario: current.scenario,
    });
    assert.deepStrictEqual(verdict, { ok: true });
  });

  it("rejects a source, project, runner, or strategy change", () => {
    const current = contextOf(feature(identical));
    const gate = gateFor(current);
    const base = {
      source: { readable: true, revision: current.sourceRevision },
      projectDir: current.projectDir,
      testTarget: current.testTarget,
      runner: current.runner,
      mapping: current.mapping,
      facts: current.facts,
      feature: current.feature,
      scenario: current.scenario,
    };
    assert.strictEqual(reviewDeclaredSelectionGate(gate, { ...base, source: { readable: true, revision: "other" } }).ok, false);
    assert.strictEqual(reviewDeclaredSelectionGate(gate, { ...base, projectDir: "/other" }).ok, false);
    assert.strictEqual(reviewDeclaredSelectionGate(gate, { ...base, runner: "mtp" }).ok, false);
    assert.strictEqual(
      reviewDeclaredSelectionGate(gate, { ...base, mapping: { ...DEFAULT_FILTER_MAPPING, outlineRowFilter: "scenarioOnly" } }).ok,
      false,
    );
  });
});

describe("reconciliation keeps an indistinguishable row ambiguous", () => {
  it("does not demonstrate the requested row when another row has the same cells", () => {
    const parsed = feature(
      `Feature: Smoke
  Scenario Outline: Add two numbers
    Then <a> <b> <sum>
    @negative
    Examples:
      | a | b | sum |
      | 1 | 2 | 3 |
    Examples:
      | a | b | sum |
      | 1 | 2 | 3 |
`,
      "/proj/Features/Smoke.feature",
    );
    const domains: DomainGroup[] = [{ name: "Shop", features: [parsed] }];
    const leaves = freezeCatalog(domains, reqnroll, "/proj");
    const requested = leaves.find((leaf) => leaf.rowIndex === 0);
    assert.ok(requested);
    const report = reconcile({
      evidence: "accepted-trx",
      canceled: false,
      scope: "known",
      expectedKeys: new Set([requested.key]),
      catalog: leaves,
      facts: reqnroll,
      sourceReview: "unchanged",
      sourceRevision: "rev-a",
      counts: { passed: 0, failed: 1, skipped: 0, total: 1 },
      results: [
        {
          testName: 'Add two numbers(a: "1", b: "2", sum: "3")',
          outcome: "failed",
          testId: "row",
          compiled: {
            className: "Sample.Features.SmokeFeature",
            method: "AddTwoNumbers",
            assemblyInProject: true,
          },
        },
      ],
    });
    assert.strictEqual(demonstratedScenarios(report).length, 0);
    assert.strictEqual(report.items.some((item) => item.reason === "row-unseparated"), true);
    assert.strictEqual(report.items.some((item) => item.attribution === "demonstrated" && item.rowIndex === 0), false);
  });
});

describe("declared selection privacy", () => {
  it("does not add a criterion field to persisted consumers", () => {
    const root = path.resolve(__dirname, "../..");
    const files = [
      "src/core/results/executionRecord.ts",
      "src/core/results/runHistory.ts",
      "src/core/results/reconciliationPersist.ts",
      "src/core/observability/lifecycleTrace.ts",
      "src/core/diagnostics/failureSnapshotFromArtifacts.ts",
      "src/core/diagnostics/aiFailureContext.ts",
      "scripts/pilot-cli.js",
      "scripts/pilot-mcp-server.js",
    ];
    for (const relative of files) {
      const text = fs.readFileSync(path.join(root, relative), "utf8");
      assert.strictEqual(text.includes("queryDeclaredRows"), false, relative);
      assert.strictEqual(text.includes("DeclaredSelectionGate"), false, relative);
      assert.strictEqual(text.includes("alsoIncludedKeys"), false, relative);
    }
    const selector = fs.readFileSync(path.join(root, "src/core/runner/declaredRowSelection.ts"), "utf8");
    assert.strictEqual(selector.includes("executionRecord"), false);
    assert.strictEqual(selector.includes("runHistory"), false);
    assert.strictEqual(selector.includes("lifecycleTrace"), false);
    assert.strictEqual(selector.includes("list-tests"), false);
    assert.strictEqual(selector.includes("listDotnetTests"), false);
  });

  it("records that a cell value can remain inside the existing row filter", () => {
    const parsed = feature(`Feature: Pay
  Scenario Outline: Amount
    Then <note>
    Examples:
      | note |
      | hunter2 |
`);
    const example = parsed.scenarios[0].examples?.[0];
    assert.ok(example);
    const filter = buildFilter({
      kind: "outlineRow",
      feature: parsed,
      scenario: parsed.scenarios[0],
      example,
    });
    assert.ok(filter?.includes("hunter2"));
    assert.strictEqual(sanitize(filter ?? "").includes("hunter2"), true);
  });
});

describe("outline command context", () => {
  it("keeps Run and Debug available and adds the selection tokens only on rows", () => {
    const withTag = outlineWithRowsContextValue({ examples: [{ tags: ["negative"] }] });
    const plain = outlineWithRowsContextValue({ examples: [{ tags: [] }] });
    const none = outlineWithRowsContextValue({ examples: [] });
    assert.strictEqual(contextValueAllowsRunAndDebug(withTag), true);
    assert.strictEqual(withTag.startsWith(TREE_ITEM_CONTEXT.scenario), true);
    assert.strictEqual(withTag.includes("bddOutlineWithRows"), true);
    assert.strictEqual(withTag.includes("bddOutlineExampleTags"), true);
    assert.strictEqual(plain.includes("bddOutlineExampleTags"), false);
    assert.strictEqual(none, TREE_ITEM_CONTEXT.scenario);
  });
});

describe("declared selection at the execution boundary", { concurrency: false }, () => {
  const nodeRequire = createRequire(__filename);
  let host: FakeVscodeHost;
  let createRunExecutor: typeof CreateRunExecutor;
  let tempDir: string;

  before(() => {
    host = installFakeVscodeHost();
    createRunExecutor = (nodeRequire("../activation/runExecution") as typeof import("../activation/runExecution"))
      .createRunExecutor;
  });

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-pilot-declared-"));
    host.config = {};
    host.warningMessages.length = 0;
    host.onWarning = async () => undefined;
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function prepared(text: string) {
    const filePath = path.join(tempDir, "Pay.feature");
    fs.writeFileSync(filePath, text);
    const parsed = feature(text, filePath);
    const project = {
      projectDir: tempDir,
      testTarget: path.join(tempDir, "Pay.csproj"),
      discoveryRoot: tempDir,
      label: "Pay",
      selectedKind: "csproj",
    } as ProjectContext;
    const current = contextOf(parsed, readSourceRevision([filePath]).revision ?? "");
    current.projectDir = project.projectDir;
    current.testTarget = project.testTarget;
    current.runner = readTestRunner(project.projectDir, process.env);
    const plan = planDeclaredRowRun(current, { kind: "exampleTag", tag: "negative" });
    assert.strictEqual(plan.status, "ready");
    if (plan.status !== "ready") {
      throw new Error("plan");
    }
    const gate: DeclaredSelectionGate = {
      featurePath: parsed.filePath,
      scenarioLine: parsed.scenarios[0].line,
      scenarioName: parsed.scenarios[0].name,
      sourceRevision: current.sourceRevision,
      requested: plan.requested,
      projectDir: project.projectDir,
      testTarget: project.testTarget,
      runner: current.runner,
      strategy: {
        precision: plan.strategy.precision,
        reason: plan.strategy.reason,
        vstestFilter: plan.strategy.vstestFilter,
      },
    };
    return { parsed, project, plan, gate };
  }

  function harness(preparedRun: ReturnType<typeof prepared>, mutate?: () => void) {
    const state: RunOwnershipState = createRunOwnershipState();
    const calls: string[] = [];
    const executions: RunRequest[] = [];
    const domains: DomainGroup[] = [{ name: "Pay", features: [preparedRun.parsed] }];
    const runService = {
      isDebugActive: () => false,
      runPreflight: async () => {
        mutate?.();
        return { proceed: true };
      },
      runExecution: async (request: RunRequest) => {
        executions.push(request);
        return { exitCode: 0, canceled: false, trxPath: "", outputBuffer: "" };
      },
    };
    const deps: RunExecutionDeps = {
      context: {} as vscode.ExtensionContext,
      output: {} as vscode.OutputChannel,
      localeService: { getLocale: () => "en" } as unknown as LocaleService,
      runService: runService as unknown as RunService,
      treeProvider: {
        getDomains: () => domains,
        getTagGroups: () => [],
        clearResultsForRunScope: () => calls.push("clearResultsForRunScope"),
        applyLiveResult: () => undefined,
      } as unknown as TestTreeProvider,
      tr: (key) => key,
      getStage: () => "test",
      getMode: () => "parallel",
      getActiveRun: () => state.activeRun,
      setActiveRun: (controller) => {
        state.activeRun = controller;
      },
      clearActiveLiveProgress: () => undefined,
      scheduleProgressSummaryRefresh: () => undefined,
      setActiveLiveProgress: () => undefined,
      refreshUi: () => undefined,
      getProjectContext: () => preparedRun.project,
      selectProject: async () => true,
      applyRunSummaryToTree: () => undefined,
      notifyPostRunFeedback: () => undefined,
      persistHistory: () => undefined,
      setRunNotStartedNotice: () => undefined,
      clearRunNotStartedNotice: () => undefined,
      suspendOutputWatch: () => undefined,
      resumeOutputWatch: () => undefined,
      noteExecutionEntered: () => calls.push("noteExecutionEntered"),
      noteBuildContended: () => undefined,
    };
    return { state, calls, executions, run: createRunExecutor(deps) };
  }

  it("runs only the requested row when the precondition still holds", async () => {
    const ready = prepared(identical);
    const h = harness(ready);
    await h.run(ready.plan.targets, { declaredSelection: ready.gate, origin: "tree" });
    assert.strictEqual(h.executions.length, 1);
    assert.strictEqual(h.executions[0]?.targets.length, 1);
    assert.strictEqual(h.executions[0]?.targets[0]?.kind, "outlineRow");
    if (h.executions[0]?.targets[0]?.kind === "outlineRow") {
      assert.strictEqual(h.executions[0].targets[0].example.rowIndex, 0);
    }
    assert.strictEqual(JSON.stringify(h.executions[0]).includes("alsoIncludedKeys"), false);
    assert.strictEqual(h.calls.includes("noteExecutionEntered"), true);
    assert.strictEqual(h.state.activeRun, undefined);
  });

  it("releases the lock and does not start when the feature changes during preflight", async () => {
    const ready = prepared(identical);
    const h = harness(ready, () => {
      fs.writeFileSync(ready.parsed.filePath, `${identical}\n# changed\n`);
    });
    await h.run(ready.plan.targets, { declaredSelection: ready.gate, origin: "tree" });
    assert.strictEqual(h.executions.length, 0);
    assert.strictEqual(h.calls.includes("noteExecutionEntered"), false);
    assert.strictEqual(h.calls.includes("clearResultsForRunScope"), false);
    assert.strictEqual(h.state.activeRun, undefined);
    assert.ok(host.warningMessages.includes("toast.declaredSelectionStale"));
  });

  it("does not start when the project or the strategy changes after confirmation", async () => {
    const projectChanged = prepared(identical);
    const projectRun = harness(projectChanged, () => {
      projectChanged.project.projectDir = path.join(tempDir, "other");
    });
    await projectRun.run(projectChanged.plan.targets, { declaredSelection: projectChanged.gate, origin: "tree" });
    assert.strictEqual(projectRun.executions.length, 0);
    assert.strictEqual(projectRun.state.activeRun, undefined);

    const strategyChanged = prepared(identical);
    const strategyRun = harness(strategyChanged, () => {
      host.config["filter.outlineRowFilter"] = "scenarioOnly";
    });
    await strategyRun.run(strategyChanged.plan.targets, { declaredSelection: strategyChanged.gate, origin: "tree" });
    assert.strictEqual(strategyRun.executions.length, 0);
    assert.strictEqual(strategyRun.calls.includes("clearResultsForRunScope"), false);
    assert.strictEqual(strategyRun.state.activeRun, undefined);
  });
});
