import * as assert from "assert";
import * as fs from "fs";
import { createRequire } from "module";
import * as os from "os";
import * as path from "path";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import type * as vscode from "vscode";
import type { createRunExecutor as CreateRunExecutor, RunExecutionDeps } from "../activation/runExecution";
import type { PostRunFeedbackRequest } from "../core/feedback/postRunFeedback";
import type { DomainGroup, FeatureInfo, OutlineExample, ScenarioInfo } from "../core/gherkin/model";
import { isTraceEnabled, resetTraceState, startTraceSession } from "../core/observability/lifecycleTrace";
import type { RunTarget } from "../core/runner/filterBuilder";
import { resolveExecutionFilter } from "../core/runner/executeTestRun";
import { PROGRESS_QUIET_AFTER_MS, type LiveProgressState, type TestCompletionEvent } from "../core/runner/liveProgress";
import {
  abortOwnedRun,
  acquireManagedRunLock,
  createRunOwnershipState,
  forceReleaseOwnedRun,
  type RunOwnershipState,
} from "../core/runner/runOwnership";
import type { LocaleService } from "../providers/localeService";
import type { RunRequest, RunService, RunServiceResult } from "../providers/runService";
import type { ProjectContext } from "../providers/testController";
import type { TestTreeProvider } from "../providers/testTreeProvider";
import { deferred, flushPromises, installFakeVscodeHost, type FakeVscodeHost } from "./helpers/fakeVscodeHost";

/**
 * Hardening 002/003 on the real command-path consumer (`createRunExecutor`).
 * Ownership is driven through the same helpers the extension wires into `bddPilot.cancel`.
 */

const nodeRequire = createRequire(__filename);

type TraceEvent = { event: string; phase?: string; source?: string };
type PreflightResult = Awaited<ReturnType<RunService["runPreflight"]>>;
type ListTests = (...args: unknown[]) => Promise<string[]>;

let host: FakeVscodeHost;
let createRunExecutor: typeof CreateRunExecutor;
let listTestsModule: { listDotnetTestsWithBudget: ListTests };
let originalListTests: ListTests;
let tempDir: string;
let events: TraceEvent[] = [];

const scenario: ScenarioInfo = { name: "Place order", tags: [], line: 12, isOutline: false };

function featureIn(dir: string): FeatureInfo {
  return {
    name: "Orders",
    filePath: path.join(dir, "Features", "Orders.feature"),
    tags: [],
    scenarios: [scenario],
  };
}

const event = (outcome: "passed" | "failed" = "passed"): TestCompletionEvent => ({
  testName: "OrdersFeature.PlaceOrder",
  outcome,
});

const progressState = (completed: number, totalExpected = 1): LiveProgressState => ({
  passed: completed,
  failed: 0,
  skipped: 0,
  completed,
  totalExpected,
});

const canceledResult: RunServiceResult = {
  exitCode: null,
  canceled: true,
  trxPath: "",
  outputBuffer: "",
  summary: { total: 1, passed: 1, failed: 0, skipped: 0, results: [], source: "trx" } as never,
};

interface Harness {
  state: RunOwnershipState;
  calls: string[];
  feedback: PostRunFeedbackRequest[];
  executions: RunRequest[];
  preflight: (req: RunRequest) => Promise<PreflightResult>;
  execute: (req: RunRequest) => Promise<RunServiceResult>;
  run: (target?: RunTarget | RunTarget[]) => Promise<void>;
}

function createHarness(options?: {
  needsTheoryDiscovery?: boolean;
  domains?: DomainGroup[];
  enrich?: (signal?: AbortSignal) => Promise<void>;
  onClearResults?: (state: RunOwnershipState) => void;
}): Harness {
  const feature = featureIn(tempDir);
  const domains: DomainGroup[] = options?.domains ?? [{ name: "Orders", features: [feature] }];
  const project = {
    projectDir: tempDir,
    testTarget: path.join(tempDir, "Orders.csproj"),
    discoveryRoot: tempDir,
    label: "Orders",
    selectedKind: "csproj",
  } as ProjectContext;
  const harness: Harness = {
    state: createRunOwnershipState(),
    calls: [],
    feedback: [],
    executions: [],
    preflight: async () => ({ proceed: true }),
    execute: async () => ({ exitCode: 0, canceled: false, trxPath: "", outputBuffer: "" }),
    run: async () => undefined,
  };
  const note = (name: string) => () => {
    harness.calls.push(name);
  };
  const runService = {
    isDebugActive: () => false,
    runPreflight: (req: RunRequest) => harness.preflight(req),
    runExecution: (req: RunRequest) => {
      harness.executions.push(req);
      return harness.execute(req);
    },
  };
  const treeProvider = {
    getDomains: () => domains,
    getTagGroups: () => [],
    needsTheoryDiscovery: () => options?.needsTheoryDiscovery === true,
    clearResultsForRunScope: () => {
      harness.calls.push("clearResultsForRunScope");
      options?.onClearResults?.(harness.state);
    },
    applyLiveResult: note("applyLiveResult"),
  };
  const deps: RunExecutionDeps = {
    context: {} as vscode.ExtensionContext,
    output: {} as vscode.OutputChannel,
    localeService: { getLocale: () => "en" } as unknown as LocaleService,
    runService: runService as unknown as RunService,
    treeProvider: treeProvider as unknown as TestTreeProvider,
    tr: (key) => key,
    getStage: () => "test",
    getMode: () => "parallel",
    getActiveRun: () => harness.state.activeRun,
    setActiveRun: (controller) => {
      harness.state.activeRun = controller;
    },
    clearActiveLiveProgress: note("clearActiveLiveProgress"),
    scheduleProgressSummaryRefresh: note("scheduleProgressSummaryRefresh"),
    setActiveLiveProgress: note("setActiveLiveProgress"),
    refreshUi: () => undefined,
    getProjectContext: () => project,
    selectProject: async () => true,
    enrichTheoryRows: async (signal) => {
      harness.calls.push("enrichTheoryRows");
      await options?.enrich?.(signal);
    },
    applyRunSummaryToTree: note("applyRunSummaryToTree"),
    notifyPostRunFeedback: (request) => {
      harness.feedback.push(request);
    },
    persistHistory: note("persistHistory"),
    setRunNotStartedNotice: note("setRunNotStartedNotice"),
    clearRunNotStartedNotice: note("clearRunNotStartedNotice"),
    suspendOutputWatch: () => undefined,
    resumeOutputWatch: () => undefined,
    noteExecutionEntered: note("noteExecutionEntered"),
    noteBuildContended: () => undefined,
  };
  const executeRun = createRunExecutor(deps);
  harness.run = (target = { kind: "scenario", feature, scenario }) => executeRun(target);
  return harness;
}

/** What `bddPilot.cancel` does twice, then a second run claims the lock. */
function forceUnlockAndStartNewRun(state: RunOwnershipState): AbortController {
  abortOwnedRun(state);
  forceReleaseOwnedRun(state);
  const newer = acquireManagedRunLock(state);
  assert.ok(newer);
  return newer;
}

function staleSkips(phase: string): number {
  return events.filter((e) => e.event === "run.stale.skipped" && e.phase === phase).length;
}

describe("createRunExecutor — run ownership (Hardening 002/003)", { concurrency: false }, () => {
  before(() => {
    host = installFakeVscodeHost();
    createRunExecutor = (nodeRequire("../activation/runExecution") as typeof import("../activation/runExecution"))
      .createRunExecutor;
    listTestsModule = nodeRequire("../core/runner/listTests") as typeof listTestsModule;
    originalListTests = listTestsModule.listDotnetTestsWithBudget;
  });

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-pilot-ownership-"));
    host.config = {};
    host.terminalText.length = 0;
    host.onWarning = async () => undefined;
    listTestsModule.listDotnetTestsWithBudget = async () => ["OrdersFeature.PlaceOrder"];
    events = [];
    startTraceSession((line) => events.push(JSON.parse(line) as TraceEvent));
  });

  afterEach(() => {
    mock.timers.reset();
    resetTraceState();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  after(() => {
    listTestsModule.listDotnetTestsWithBudget = originalListTests;
  });

  describe("V3 pre-start cancellation", () => {
    it("force-unlock during preflight: no dotnet, no shared effects, the newer run keeps the lock", async () => {
      const h = createHarness();
      const preflight = deferred<PreflightResult>();
      h.preflight = () => preflight.promise;

      const done = h.run();
      await flushPromises();
      const older = h.state.activeRun;
      assert.ok(older);
      const newer = forceUnlockAndStartNewRun(h.state);
      const callsBefore = h.calls.length;
      preflight.resolve({ proceed: true });
      await done;

      assert.strictEqual(h.executions.length, 0);
      assert.deepStrictEqual(h.calls.slice(callsBefore), []);
      assert.deepStrictEqual(h.feedback, []);
      assert.strictEqual(h.state.activeRun, newer);
      assert.strictEqual(newer.signal.aborted, false);
      assert.ok(host.terminalText.join("").includes("canceled"));
      assert.strictEqual(staleSkips("pre-start"), 1);
    });

    it("a declined preflight after force-unlock does not set the shared not-started notice", async () => {
      const h = createHarness();
      const preflight = deferred<PreflightResult>();
      h.preflight = () => preflight.promise;

      const done = h.run();
      await flushPromises();
      forceUnlockAndStartNewRun(h.state);
      preflight.resolve({ proceed: false, reason: "gate-declined" });
      await done;

      assert.ok(!h.calls.includes("setRunNotStartedNotice"));
      assert.strictEqual(h.executions.length, 0);
    });

    it("a single cancel during preflight: canceled feedback once, no dotnet, lock released", async () => {
      const h = createHarness();
      const preflight = deferred<PreflightResult>();
      h.preflight = () => preflight.promise;

      const done = h.run();
      await flushPromises();
      abortOwnedRun(h.state);
      preflight.resolve({ proceed: true });
      await done;

      assert.strictEqual(h.executions.length, 0);
      assert.strictEqual(h.feedback.length, 1);
      assert.strictEqual(h.feedback[0].canceled, true);
      assert.strictEqual(h.state.activeRun, undefined);
      assert.strictEqual(staleSkips("pre-start"), 0);
    });

    it("force-unlock while the outputs-missing warning is open: accepting it starts nothing", async () => {
      host.config = { "run.noBuild": true };
      const h = createHarness();
      const answer = deferred<unknown>();
      host.onWarning = () => answer.promise;

      const done = h.run();
      await flushPromises();
      assert.strictEqual(host.warningMessages.length > 0, true, "outputs-missing warning shown");
      const newer = forceUnlockAndStartNewRun(h.state);
      answer.resolve("action.runAndBuild");
      await done;

      assert.strictEqual(h.executions.length, 0);
      assert.ok(!h.calls.includes("clearResultsForRunScope"));
      assert.ok(!h.calls.includes("clearRunNotStartedNotice"));
      assert.strictEqual(h.state.activeRun, newer);
    });

    it("force-unlock during theory enrich: no dotnet test and no history", async () => {
      const probe = deferred<void>();
      const h = createHarness({
        needsTheoryDiscovery: true,
        enrich: () => probe.promise,
      });

      const done = h.run();
      await flushPromises();
      assert.ok(h.calls.includes("enrichTheoryRows"));
      assert.strictEqual(h.executions.length, 0);
      const newer = forceUnlockAndStartNewRun(h.state);
      const callsBefore = h.calls.length;
      probe.resolve();
      await done;

      assert.strictEqual(h.executions.length, 0);
      assert.strictEqual(h.feedback.length, 0);
      assert.ok(!h.calls.includes("persistHistory"));
      assert.deepStrictEqual(h.calls.slice(callsBefore), []);
      assert.strictEqual(h.state.activeRun, newer);
    });
  });

  describe("Hardening 002 guards after the process started", () => {
    it("late progress and canceled results of the older run are not published", async () => {
      const h = createHarness();
      const result = deferred<RunServiceResult>();
      h.execute = () => result.promise;

      const done = h.run();
      await flushPromises();
      assert.strictEqual(h.executions.length, 1);
      const onProgress = h.executions[0].onProgress!;
      onProgress(progressState(0));
      assert.ok(h.calls.includes("setActiveLiveProgress"));

      forceUnlockAndStartNewRun(h.state);
      const callsBefore = h.calls.length;
      onProgress(progressState(1), event());
      onProgress(progressState(1), event("failed"));
      result.resolve(canceledResult);
      await done;

      assert.deepStrictEqual(h.calls.slice(callsBefore), []);
      assert.deepStrictEqual(h.feedback, []);
      assert.strictEqual(staleSkips("progress"), 1);
      assert.strictEqual(staleSkips("results"), 1);
    });

    it("the quiet timer armed while owner does not publish after force-unlock", async () => {
      mock.timers.enable({ apis: ["setTimeout"] });
      const h = createHarness();
      const result = deferred<RunServiceResult>();
      h.execute = () => result.promise;

      const done = h.run();
      await flushPromises();
      // Quiet wording only applies while tests remain (completed < expected).
      h.executions[0].onProgress!(progressState(1, 3), event());
      assert.ok(h.calls.includes("applyLiveResult"));

      forceUnlockAndStartNewRun(h.state);
      const callsBefore = h.calls.length;
      mock.timers.tick(PROGRESS_QUIET_AFTER_MS);
      assert.deepStrictEqual(h.calls.slice(callsBefore), []);

      result.resolve(canceledResult);
      await done;
    });
  });

  describe("regressions of the owned flow", () => {
    it("accepting the outputs-missing warning without a cancel runs with build", async () => {
      host.config = { "run.noBuild": true };
      const h = createHarness();
      host.onWarning = async () => "action.runAndBuild";

      await h.run();

      assert.strictEqual(h.executions.length, 1);
      assert.strictEqual(h.executions[0].settings.runNoBuild, false);
    });

    it("the quiet timer publishes while the run still owns the lock", async () => {
      mock.timers.enable({ apis: ["setTimeout"] });
      const h = createHarness();
      const result = deferred<RunServiceResult>();
      h.execute = () => result.promise;

      const done = h.run();
      await flushPromises();
      h.executions[0].onProgress!(progressState(1, 3), event());
      const callsBefore = h.calls.length;
      mock.timers.tick(PROGRESS_QUIET_AFTER_MS);
      assert.deepStrictEqual(h.calls.slice(callsBefore), ["setActiveLiveProgress", "scheduleProgressSummaryRefresh"]);

      result.resolve({ ...canceledResult, canceled: false, exitCode: 0 });
      await done;
    });

    it("an owned run applies live results, the summary, feedback and history, then releases", async () => {
      const h = createHarness();
      const result = deferred<RunServiceResult>();
      h.execute = () => result.promise;

      const done = h.run();
      await flushPromises();
      const req = h.executions[0];
      assert.strictEqual(req.signal?.aborted, false);
      req.onProgress!(progressState(1), event());
      result.resolve({ ...canceledResult, canceled: false, exitCode: 0 });
      await done;

      for (const name of [
        "clearResultsForRunScope",
        "setActiveLiveProgress",
        "applyLiveResult",
        "applyRunSummaryToTree",
        "persistHistory",
      ]) {
        assert.ok(h.calls.includes(name), `expected ${name}`);
      }
      assert.strictEqual(h.feedback.length, 1);
      assert.strictEqual(h.feedback[0].canceled, false);
      assert.strictEqual(h.state.activeRun, undefined);
      assert.strictEqual(events.filter((e) => e.event === "run.stale.skipped").length, 0);
    });
  });

  describe("observed list-tests waits", () => {
    it("records not-applicable for a filtered command and does not call list-tests", async () => {
      resetTraceState();
      assert.strictEqual(isTraceEnabled(), false);
      let listed = 0;
      listTestsModule.listDotnetTestsWithBudget = async () => {
        listed += 1;
        return ["OrdersFeature.PlaceOrder"];
      };
      const h = createHarness();
      await h.run();
      assert.strictEqual(listed, 0);
      assert.strictEqual(h.executions.length, 1);
      assert.deepStrictEqual(h.executions[0]?.timing?.listTests, [
        { kind: "list-tests", status: "not-applicable" },
      ]);
      assert.strictEqual(h.calls.includes("enrichTheoryRows"), false);
    });

    it("records not-applicable for Run All", async () => {
      let listed = 0;
      listTestsModule.listDotnetTestsWithBudget = async () => {
        listed += 1;
        return [];
      };
      const h = createHarness();
      await h.run({ kind: "all" });
      assert.strictEqual(listed, 0);
      assert.deepStrictEqual(h.executions[0]?.timing?.listTests, [
        { kind: "list-tests", status: "not-applicable" },
      ]);
    });

    it("records one measured wait when theory enrichment still runs", async () => {
      let listed = 0;
      listTestsModule.listDotnetTestsWithBudget = async () => {
        listed += 1;
        return ["OrdersFeature.PlaceOrder"];
      };
      const h = createHarness({ needsTheoryDiscovery: true });
      const feature = featureIn(tempDir);
      await h.run({ kind: "scenario", feature, scenario });
      assert.strictEqual(listed, 0);
      assert.deepStrictEqual(
        h.calls.filter((name) => name === "enrichTheoryRows"),
        ["enrichTheoryRows"],
      );
      const waits = h.executions[0]?.timing?.listTests ?? [];
      assert.strictEqual(waits.length, 1);
      assert.strictEqual(waits[0]?.kind, "list-tests");
      assert.strictEqual(waits[0]?.status, "measured");
    });
  });

  describe("filtered execution does not list tests", () => {
    const row: OutlineExample = {
      rowIndex: 0,
      line: 8,
      headers: ["first", "second", "result"],
      values: ["1", "2", "3"],
      label: "first=1, second=2 +1",
    };

    function smokeFeature(): FeatureInfo {
      return {
        name: "Smoke",
        filePath: path.join(tempDir, "Features", "Smoke.feature"),
        tags: ["bdd-pilot-smoke"],
        scenarios: [
          { name: "System is ready", tags: ["smoke"], line: 6, isOutline: false },
          {
            name: "Add two numbers",
            tags: [],
            line: 10,
            isOutline: true,
            examples: [row],
          },
        ],
      };
    }

    function greetingsFeature(): FeatureInfo {
      return {
        name: "Greetings",
        filePath: path.join(tempDir, "Features", "Greetings.feature"),
        tags: [],
        scenarios: [
          {
            name: "Welcome user",
            tags: [],
            line: 3,
            isOutline: true,
            examples: [
              {
                rowIndex: 0,
                line: 8,
                headers: ["name"],
                values: ["Alice"],
                label: "name=Alice",
              },
            ],
          },
        ],
      };
    }

    function commerceFeature(): FeatureInfo {
      return {
        name: "E-Commerce",
        filePath: path.join(tempDir, "Features", "E-Commerce.feature"),
        tags: ["bdd-pilot-smoke"],
        scenarios: [{ name: "Store is available", tags: ["smoke"], line: 5, isOutline: false }],
      };
    }

    it("keeps the same filter for feature, scenario, tag, row, domain, and a combined selection", async () => {
      const smoke = smokeFeature();
      const greetings = greetingsFeature();
      const commerce = commerceFeature();
      const ready = smoke.scenarios[0];
      const add = smoke.scenarios[1];
      const welcome = greetings.scenarios[0];
      const domains: DomainGroup[] = [{ name: "General", features: [commerce, greetings, smoke] }];
      const plans: Array<{ name: string; targets: RunTarget[] }> = [
        { name: "feature", targets: [{ kind: "feature", feature: smoke }] },
        { name: "scenario", targets: [{ kind: "scenario", feature: smoke, scenario: ready }] },
        { name: "tag", targets: [{ kind: "tag", tag: "smoke" }] },
        {
          name: "row",
          targets: [{ kind: "outlineRow", feature: smoke, scenario: add, example: row }],
        },
        { name: "domain", targets: [{ kind: "domain", group: domains[0] }] },
        {
          name: "combined",
          targets: [
            { kind: "scenario", feature: smoke, scenario: ready },
            { kind: "scenario", feature: greetings, scenario: welcome },
          ],
        },
      ];
      const expected: Record<string, string> = {
        feature: "FullyQualifiedName~SmokeFeature",
        scenario: "FullyQualifiedName~SmokeFeature.SystemIsReady",
        tag: "Category=smoke",
        row: '(FullyQualifiedName~SmokeFeature.AddTwoNumbers&DisplayName~first: %221%22, second: %222%22, result: %223%22)',
        domain:
          "FullyQualifiedName~E_CommerceFeature|FullyQualifiedName~GreetingsFeature|FullyQualifiedName~SmokeFeature",
        combined:
          "FullyQualifiedName~SmokeFeature.SystemIsReady|FullyQualifiedName~GreetingsFeature.WelcomeUser",
      };
      let listed = 0;
      listTestsModule.listDotnetTestsWithBudget = async () => {
        listed += 1;
        return [];
      };
      const h = createHarness({ domains });
      for (const plan of plans) {
        await h.run(plan.targets.length === 1 ? plan.targets[0] : plan.targets);
        const request = h.executions.at(-1);
        assert.ok(request, plan.name);
        assert.deepStrictEqual(
          resolveExecutionFilter({
            targets: request.targets,
            filterMapping: request.settings.filterMapping,
          }),
          expected[plan.name],
          plan.name,
        );
        assert.deepStrictEqual(request.timing?.listTests, [
          { kind: "list-tests", status: "not-applicable" },
        ]);
      }
      assert.strictEqual(listed, 0);
    });
  });

  it("abort while clearing the run scope does not start the process", async () => {
    const h = createHarness({
      onClearResults: (state) => {
        abortOwnedRun(state);
      },
    });
    await h.run();
    assert.strictEqual(h.executions.length, 0);
    assert.strictEqual(h.feedback.length, 1);
    assert.strictEqual(h.feedback[0].canceled, true);
    assert.ok(!h.calls.includes("persistHistory"));
  });
});
