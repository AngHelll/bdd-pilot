import * as assert from "assert";
import * as fs from "fs";
import { createRequire } from "module";
import * as os from "os";
import * as path from "path";
import { afterEach, before, beforeEach, describe, it, mock } from "node:test";
import type * as vscode from "vscode";
import type { createRunExecutor as CreateRunExecutor, RunExecutionDeps } from "../activation/runExecution";
import type { PostRunFeedbackRequest } from "../core/feedback/postRunFeedback";
import type { DomainGroup, FeatureInfo, OutlineExample, ScenarioInfo } from "../core/gherkin/model";
import { isTraceEnabled, resetTraceState, startTraceSession } from "../core/observability/lifecycleTrace";
import type { RunTarget } from "../core/runner/runTarget";
import { PROGRESS_QUIET_AFTER_MS, type LiveProgressState, type TestCompletionEvent } from "../core/runner/liveProgress";
import { scenarioKey } from "../core/runner/runScope";
import { OutcomeStore } from "../providers/outcomeStore";
import {
  abortOwnedRun,
  acquireManagedRunLock,
  createRunOwnershipState,
  forceReleaseOwnedRun,
  type RunOwnershipState,
} from "../core/runner/runOwnership";
import type { LocaleService } from "../providers/localeService";
import type { AcquireProjectKnowledgeInput } from "../core/runner/acquireProjectKnowledge";
import type { ProjectSnapshot } from "../core/project/projectSnapshot";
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

let host: FakeVscodeHost;
let createRunExecutor: typeof CreateRunExecutor;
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
  store: OutcomeStore;
  evidenceKey: string;
  preflight: (req: RunRequest) => Promise<PreflightResult>;
  execute: (req: RunRequest) => Promise<RunServiceResult>;
  run: (target?: RunTarget | RunTarget[]) => Promise<void>;
}

function createHarness(options?: {
  domains?: DomainGroup[];
  onClearResults?: (state: RunOwnershipState) => void;
  acquireKnowledge?: (input: AcquireProjectKnowledgeInput) => Promise<ProjectSnapshot>;
  /** Wires the real OutcomeStore behind the tree-provider evidence methods. */
  trackEvidence?: boolean;
  /** Invoked only if the executor paints. Used to show a skipped paint does not write the store. */
  onApplySummary?: (store: OutcomeStore) => void;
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
    store: new OutcomeStore(),
    evidenceKey: scenarioKey(feature, scenario),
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
    clearResultsForRunScope: () => {
      harness.calls.push("clearResultsForRunScope");
      options?.onClearResults?.(harness.state);
    },
    applyLiveResult: note("applyLiveResult"),
    ...(options?.trackEvidence
      ? {
          beginOutcomeEvidence: () => {
            harness.calls.push("beginOutcomeEvidence");
            return harness.store.beginExclusiveWrite();
          },
          commitOutcomeEvidence: (token: number, evidence: Parameters<OutcomeStore["commitExclusiveEvidence"]>[1], executionId?: string) => {
            harness.calls.push("commitOutcomeEvidence");
            return harness.store.commitExclusiveEvidence(token, evidence, executionId);
          },
          abandonOutcomeEvidence: (token: number) => {
            harness.calls.push("abandonOutcomeEvidence");
            harness.store.abandonExclusiveWrite(token);
          },
        }
      : {}),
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
    applyRunSummaryToTree: () => {
      harness.calls.push("applyRunSummaryToTree");
      options?.onApplySummary?.(harness.store);
    },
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
    ...(options?.acquireKnowledge ? { acquireKnowledge: options.acquireKnowledge } : {}),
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

/** Composition double: a finished RunService result. Not an Extension Host reproduction. */
function shapedResult(failed: number): RunServiceResult {
  return {
    exitCode: failed === 0 ? 0 : 1,
    canceled: false,
    trxPath: "",
    outputBuffer: "",
    summary: {
      total: 1,
      passed: failed === 0 ? 1 : 0,
      failed,
      skipped: 0,
      results: [],
      source: "trx",
    } as RunServiceResult["summary"],
    publication: { publication: "partial-live" },
  };
}

const OPERATIONAL_AFTER_LOSS = [
  "applyRunSummaryToTree",
  "persistHistory",
  "commitOutcomeEvidence",
  "setActiveLiveProgress",
  "applyLiveResult",
  "scheduleProgressSummaryRefresh",
] as const;

describe("createRunExecutor — run ownership (Hardening 002/003)", { concurrency: false }, () => {
  before(() => {
    host = installFakeVscodeHost();
    createRunExecutor = (nodeRequire("../activation/runExecution") as typeof import("../activation/runExecution"))
      .createRunExecutor;
  });

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-pilot-ownership-"));
    host.config = {};
    host.terminalText.length = 0;
    host.onWarning = async () => undefined;
    events = [];
    startTraceSession((line) => events.push(JSON.parse(line) as TraceEvent));
  });

  afterEach(() => {
    mock.timers.reset();
    resetTraceState();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe("project acquisition", () => {
    it("a cancel during acquisition does not spawn dotnet and releases the lock", async () => {
      const gate = deferred<void>();
      let calls = 0;
      const h = createHarness({
        acquireKnowledge: (input) => {
          calls += 1;
          return gate.promise.then(() => ({
            evaluation: input.signal.aborted ? "skipped" : "failed",
            failure: input.signal.aborted ? "canceled" : "failed",
            rootNamespace: { origin: "unknown" },
            assemblyName: { origin: "unknown" },
            targetPath: { origin: "unknown" },
            targetFramework: { origin: "unknown" },
            targetFrameworks: { origin: "unknown" },
            projectDirFact: { origin: "unknown" },
            frameworkIndeterminate: false,
            generator: {
              references: [],
              reqnrollReferences: [],
              referenceObserved: false,
              contradictory: false,
              pluginsImported: false,
              pluginDisposition: "not-imported",
            },
            facts: { generatorHint: "unverified", config: { admission: "admitted", causes: [] } },
            trace: input.signal.aborted ? [] : ["evaluation-failed"],
          }));
        },
      });
      const done = h.run();
      await flushPromises();
      assert.strictEqual(calls, 1);
      abortOwnedRun(h.state);
      gate.resolve();
      await done;
      assert.strictEqual(h.executions.length, 0);
      assert.strictEqual(h.state.activeRun, undefined);
      assert.ok(host.terminalText.join("").includes("canceled"));
    });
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

    it("an outline without Examples does not wait for list-tests", async () => {
      const outline: ScenarioInfo = {
        name: "Pay",
        tags: [],
        line: 4,
        isOutline: true,
        stepParams: ["amount"],
      };
      const feature = featureIn(tempDir);
      feature.scenarios = [outline];
      const h = createHarness({ domains: [{ name: "Orders", features: [feature] }] });
      await h.run({ kind: "scenario", feature, scenario: outline });
      assert.strictEqual(h.executions.length, 1);
      assert.deepStrictEqual(h.executions[0]?.timing?.listTests, [
        { kind: "list-tests", status: "not-applicable" },
      ]);
      assert.strictEqual(h.calls.includes("enrichTheoryRows"), false);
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
      const h = createHarness();
      await h.run();
      assert.strictEqual(h.executions.length, 1);
      assert.deepStrictEqual(h.executions[0]?.timing?.listTests, [
        { kind: "list-tests", status: "not-applicable" },
      ]);
      assert.strictEqual(h.calls.includes("enrichTheoryRows"), false);
    });

    it("records not-applicable for Run All", async () => {
      const h = createHarness();
      await h.run({ kind: "all" });
      assert.deepStrictEqual(h.executions[0]?.timing?.listTests, [
        { kind: "list-tests", status: "not-applicable" },
      ]);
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

    it("does not list tests while resolving a selection", async () => {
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
      const h = createHarness({ domains });
      for (const plan of plans) {
        await h.run(plan.targets.length === 1 ? plan.targets[0] : plan.targets);
        const request = h.executions.at(-1);
        assert.ok(request, plan.name);
        assert.deepStrictEqual(request.timing?.listTests, [
          { kind: "list-tests", status: "not-applicable" },
        ]);
      }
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

  describe("006.B operational ownership", () => {
    function armStale(h: Harness): AbortController {
      const newer = forceUnlockAndStartNewRun(h.state);
      h.store.beginExclusiveWrite();
      h.store.set(h.evidenceKey, "failed");
      return newer;
    }

    function assertNoOperationalEffects(h: Harness, callsBefore: number, newer: AbortController): void {
      const later = h.calls.slice(callsBefore);
      for (const name of OPERATIONAL_AFTER_LOSS) {
        assert.ok(!later.includes(name), name);
      }
      assert.deepStrictEqual(h.feedback, []);
      assert.strictEqual(h.store.get(h.evidenceKey), "failed");
      assert.strictEqual(h.store.hasOpenExclusiveWrite(), true);
      assert.strictEqual(h.state.activeRun, newer);
      assert.strictEqual(newer.signal.aborted, false);
      assert.ok(later.includes("abandonOutcomeEvidence"));
      assert.strictEqual(staleSkips("results"), 1);
    }

    it("a late successful result after force-unlock does not paint, commit, or notify", async () => {
      const h = createHarness({
        trackEvidence: true,
        onApplySummary: (store) => store.set(h.evidenceKey, "passed"),
      });
      const result = deferred<RunServiceResult>();
      h.execute = () => result.promise;
      const done = h.run();
      await flushPromises();
      const callsBefore = h.calls.length;
      const newer = armStale(h);
      result.resolve(shapedResult(0));
      await done;
      assertNoOperationalEffects(h, callsBefore, newer);
    });

    it("a late failed non-canceled result after force-unlock does not paint", async () => {
      const h = createHarness({
        trackEvidence: true,
        onApplySummary: (store) => store.set(h.evidenceKey, "passed"),
      });
      const result = deferred<RunServiceResult>();
      h.execute = () => result.promise;
      const done = h.run();
      await flushPromises();
      const callsBefore = h.calls.length;
      const newer = armStale(h);
      result.resolve(shapedResult(1));
      await done;
      assertNoOperationalEffects(h, callsBefore, newer);
      assert.ok(!h.feedback.some((item) => item.exitCode === 1));
    });

    it("a late exception after force-unlock does not notify and leaves the new lock", async () => {
      const h = createHarness({ trackEvidence: true });
      const result = deferred<RunServiceResult>();
      h.execute = () => result.promise;
      const done = h.run();
      await flushPromises();
      const callsBefore = h.calls.length;
      const newer = armStale(h);
      result.reject(new Error("spawn failed"));
      await done;
      assertNoOperationalEffects(h, callsBefore, newer);
      assert.ok(host.terminalText.join("").includes("spawn failed"));
    });

    it("a late canceled result after force-unlock does not paint", async () => {
      const h = createHarness({ trackEvidence: true });
      const result = deferred<RunServiceResult>();
      h.execute = () => result.promise;
      const done = h.run();
      await flushPromises();
      const callsBefore = h.calls.length;
      const newer = armStale(h);
      result.resolve(canceledResult);
      await done;
      assertNoOperationalEffects(h, callsBefore, newer);
    });

    it("late progress after force-unlock is not published, including when the result is successful", async () => {
      const h = createHarness({
        trackEvidence: true,
        onApplySummary: (store) => store.set(h.evidenceKey, "passed"),
      });
      const result = deferred<RunServiceResult>();
      h.execute = () => result.promise;
      const done = h.run();
      await flushPromises();
      h.executions[0].onProgress!(progressState(0));
      assert.ok(h.calls.includes("setActiveLiveProgress"));
      const callsBefore = h.calls.length;
      const newer = armStale(h);
      h.executions[0].onProgress!(progressState(1), event());
      result.resolve(shapedResult(0));
      await done;
      assertNoOperationalEffects(h, callsBefore, newer);
      assert.strictEqual(staleSkips("progress"), 1);
    });

    it("an owned successful result paints, commits evidence, notifies, and releases", async () => {
      const h = createHarness({ trackEvidence: true });
      h.execute = async () => shapedResult(0);
      await h.run();
      assert.ok(h.calls.includes("applyRunSummaryToTree"));
      assert.ok(h.calls.includes("commitOutcomeEvidence"));
      assert.ok(h.calls.includes("persistHistory"));
      assert.ok(!h.calls.includes("abandonOutcomeEvidence"));
      assert.strictEqual(h.store.evidence()?.kind, "run");
      assert.strictEqual(h.feedback.length, 1);
      assert.strictEqual(h.feedback[0].canceled, false);
      assert.strictEqual(h.feedback[0].exitCode, 0);
      assert.strictEqual(h.state.activeRun, undefined);
      assert.strictEqual(events.filter((entry) => entry.event === "run.stale.skipped").length, 0);
    });

    it("an owned failed result paints and notifies", async () => {
      const h = createHarness({ trackEvidence: true });
      h.execute = async () => shapedResult(1);
      await h.run();
      assert.ok(h.calls.includes("applyRunSummaryToTree"));
      assert.ok(h.calls.includes("persistHistory"));
      assert.strictEqual(h.feedback.length, 1);
      assert.strictEqual(h.feedback[0].canceled, false);
      assert.strictEqual(h.feedback[0].exitCode, 1);
      assert.strictEqual(h.state.activeRun, undefined);
    });

    it("an owned exception notifies, abandons its evidence, and releases", async () => {
      const h = createHarness({ trackEvidence: true });
      h.execute = () => Promise.reject(new Error("spawn failed"));
      await h.run();
      assert.ok(!h.calls.includes("applyRunSummaryToTree"));
      assert.ok(!h.calls.includes("commitOutcomeEvidence"));
      assert.ok(h.calls.includes("abandonOutcomeEvidence"));
      assert.strictEqual(h.feedback.length, 1);
      assert.strictEqual(h.feedback[0].canceled, false);
      assert.strictEqual(h.feedback[0].exitCode, 1);
      assert.ok(String(h.feedback[0].fallbackMessage).includes("spawn failed"));
      assert.strictEqual(h.state.activeRun, undefined);
    });

    it("an owned cancellation notifies once and releases", async () => {
      const h = createHarness({ trackEvidence: true });
      h.execute = async () => canceledResult;
      await h.run();
      assert.ok(h.calls.includes("applyRunSummaryToTree"));
      assert.ok(!h.calls.includes("persistHistory"));
      assert.ok(h.calls.includes("abandonOutcomeEvidence"));
      assert.strictEqual(h.feedback.length, 1);
      assert.strictEqual(h.feedback[0].canceled, true);
      assert.strictEqual(h.state.activeRun, undefined);
    });
  });
});
