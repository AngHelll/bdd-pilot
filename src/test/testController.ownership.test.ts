import * as assert from "assert";
import * as fs from "fs";
import { createRequire } from "module";
import * as os from "os";
import * as path from "path";
import { afterEach, before, beforeEach, describe, it } from "node:test";
import type * as vscode from "vscode";
import { DEFAULT_SETTINGS } from "../core/config/types";
import type { PostRunFeedbackRequest } from "../core/feedback/postRunFeedback";
import type { DomainGroup, FeatureInfo, ScenarioInfo } from "../core/gherkin/model";
import { isTraceEnabled, resetTraceState, startTraceSession } from "../core/observability/lifecycleTrace";
import type { LiveProgressState } from "../core/runner/liveProgress";
import {
  abortOwnedRun,
  acquireManagedRunLock,
  createRunOwnershipState,
  forceReleaseOwnedRun,
  ownsRun,
  releaseManagedRunLock,
  type RunOwnershipState,
} from "../core/runner/runOwnership";
import type { ReconciliationReport } from "../core/results/reconciliation";
import { scenarioKey } from "../core/runner/runScope";
import { OutcomeStore } from "../providers/outcomeStore";
import type { RunRequest, RunService, RunServiceResult } from "../providers/runService";
import type { ControllerDeps, ProjectContext } from "../providers/testController";
import {
  deferred,
  FakeCancellationToken,
  flushPromises,
  installFakeVscodeHost,
  type FakeTestRun,
  type FakeVscodeHost,
} from "./helpers/fakeVscodeHost";

/**
 * Hardening 002 guards on the real Test Explorer `runHandler`, wired to the same
 * ownership helpers the extension passes as `acquireRunLock` / `releaseRunLock` / `isRunOwner`.
 */

const nodeRequire = createRequire(__filename);

type TraceEvent = { event: string; phase?: string };

let host: FakeVscodeHost;
let createManagedController: typeof import("../providers/testController").createManagedController;
let tempDir: string;
let events: TraceEvent[] = [];

const scenario: ScenarioInfo = { name: "Place order", tags: [], line: 12, isOutline: false };

const progress = (completed: number): LiveProgressState => ({
  passed: completed,
  failed: 0,
  skipped: 0,
  completed,
  totalExpected: 1,
});

const passedEvent = { testName: "OrdersFeature.PlaceOrder", outcome: "passed" as const };

const canceledResult: RunServiceResult = { exitCode: null, canceled: true, trxPath: "", outputBuffer: "" };

interface Harness {
  state: RunOwnershipState;
  store: OutcomeStore;
  key: string;
  executions: RunRequest[];
  results: Array<ReturnType<typeof deferred<RunServiceResult>>>;
  resultsApplied: number;
  feedback: PostRunFeedbackRequest[];
  /** Starts a Test Explorer run of the whole tree; resolves once the handler reached dotnet. */
  start: () => Promise<{ run: FakeTestRun; token: FakeCancellationToken; lock: AbortController }>;
}

function createHarness(): Harness {
  const feature: FeatureInfo = {
    name: "Orders",
    filePath: path.join(tempDir, "Features", "Orders.feature"),
    tags: [],
    scenarios: [scenario],
  };
  const domains: DomainGroup[] = [{ name: "Orders", features: [feature] }];
  const project = {
    projectDir: tempDir,
    testTarget: path.join(tempDir, "Orders.csproj"),
    discoveryRoot: tempDir,
    label: "Orders",
    selectedKind: "csproj",
  } as ProjectContext;
  const state = createRunOwnershipState();
  const store = new OutcomeStore();
  const h: Harness = {
    state,
    store,
    key: scenarioKey(feature, scenario),
    executions: [],
    results: [],
    resultsApplied: 0,
    feedback: [],
    start: async () => {
      throw new Error("not wired");
    },
  };
  const runService = {
    runPreflight: async () => ({ proceed: true }),
    runExecution: (req: RunRequest) => {
      h.executions.push(req);
      const result = deferred<RunServiceResult>();
      h.results.push(result);
      return result.promise;
    },
    buildFailureMessage: () => ({ message: "failed" }),
  };
  const deps: ControllerDeps = {
    getProjectContext: () => project,
    getStage: () => "test",
    getMode: () => "parallel",
    getSettings: () => ({ ...DEFAULT_SETTINGS }),
    output: { appendLine: () => undefined, append: () => undefined } as unknown as vscode.OutputChannel,
    runService: runService as unknown as RunService,
    outcomeStore: store,
    getDomains: () => domains,
    getTagGroups: () => [],
    getTreeGroupBy: () => "domain",
    getLocale: () => "en",
    getAnalyzeOptions: () => ({ locale: "en" }),
    getBindingGate: () => "off" as never,
    onResultsApplied: () => {
      h.resultsApplied += 1;
    },
    onPostRunFeedback: (request) => {
      h.feedback.push(request);
    },
    acquireRunLock: () => acquireManagedRunLock(state),
    releaseRunLock: (owner) => {
      releaseManagedRunLock(state, owner);
    },
    isRunOwner: (owner) => ownsRun(state, owner),
    setRunNotStartedNotice: () => undefined,
    clearRunNotStartedNotice: () => undefined,
    suspendOutputWatch: () => undefined,
    resumeOutputWatch: () => undefined,
    noteExecutionEntered: () => undefined,
    noteBuildContended: () => undefined,
  };
  createManagedController(deps);
  const controller = host.testController;
  assert.ok(controller);
  const runProfile = controller.profiles.find((p) => p.kind === 1);
  assert.ok(runProfile);
  h.start = async () => {
    const token = new FakeCancellationToken();
    const before = controller.runs.length;
    runProfile.handler({ include: undefined, exclude: [] }, token);
    await flushPromises();
    const run = controller.runs[before];
    assert.ok(run, "TestRun created");
    const lock = state.activeRun;
    assert.ok(lock, "lock claimed");
    return { run, token, lock };
  };
  return h;
}

function forceUnlockAndStartNewRun(state: RunOwnershipState): AbortController {
  abortOwnedRun(state);
  forceReleaseOwnedRun(state);
  const newer = acquireManagedRunLock(state);
  assert.ok(newer);
  return newer;
}

async function settle(h: Harness, run: FakeTestRun, result: RunServiceResult): Promise<void> {
  h.results.at(-1)!.resolve(result);
  await run.ended;
  await flushPromises();
}

const staleSkips = (phase: string) =>
  events.filter((e) => e.event === "run.stale.skipped" && e.phase === phase).length;

describe("Test Explorer runHandler — run ownership (Hardening 002)", { concurrency: false }, () => {
  before(() => {
    host = installFakeVscodeHost();
    createManagedController = (nodeRequire("../providers/testController") as typeof import("../providers/testController"))
      .createManagedController;
  });

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-pilot-te-ownership-"));
    events = [];
    startTraceSession((line) => events.push(JSON.parse(line) as TraceEvent));
  });

  afterEach(() => {
    resetTraceState();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("the run's controller is both the lock and the process signal", async () => {
    const h = createHarness();
    const { run, lock } = await h.start();

    assert.strictEqual(h.executions[0].signal, lock.signal);
    await settle(h, run, { ...canceledResult, canceled: false, exitCode: 0 });
  });

  it("native Stop on the older TestRun after force-unlock aborts only its own controller", async () => {
    const h = createHarness();
    const { run, token, lock } = await h.start();
    const newer = forceUnlockAndStartNewRun(h.state);

    token.cancel();

    assert.strictEqual(lock.signal.aborted, true);
    assert.strictEqual(newer.signal.aborted, false);
    assert.strictEqual(h.state.activeRun, newer);
    await settle(h, run, canceledResult);
    assert.strictEqual(h.state.activeRun, newer, "late release of the older run keeps the newer lock");
  });

  it("late progress and canceled results do not overwrite the newer run's outcomes", async () => {
    const h = createHarness();
    const { run } = await h.start();
    forceUnlockAndStartNewRun(h.state);
    h.store.set(h.key, "failed");

    h.executions[0].onProgress!(progress(1), passedEvent);
    h.executions[0].onProgress!(progress(1), passedEvent);
    await settle(h, run, {
      ...canceledResult,
      summary: { total: 1, passed: 1, failed: 0, skipped: 0, results: [], source: "trx" } as never,
    });

    assert.strictEqual(h.store.get(h.key), "failed");
    assert.strictEqual(h.store.getSkipReason(h.key), undefined);
    assert.ok(!run.calls.some((c) => c.kind === "passed" || c.kind === "skipped"));
    assert.strictEqual(h.resultsApplied, 0);
    assert.deepStrictEqual(h.feedback, []);
    assert.strictEqual(staleSkips("progress"), 1);
    assert.strictEqual(staleSkips("results"), 1);
  });

  it("an owned run applies live outcomes and the canceled result, then releases", async () => {
    const h = createHarness();
    const { run, token, lock } = await h.start();

    h.executions[0].onProgress!(progress(1), passedEvent);
    assert.strictEqual(h.store.get(h.key), undefined);
    assert.ok(!run.calls.some((c) => c.kind === "passed"));

    token.cancel();
    assert.strictEqual(lock.signal.aborted, true);
    await settle(h, run, canceledResult);

    assert.strictEqual(h.feedback.length, 1);
    assert.strictEqual(h.feedback[0].canceled, true);
    assert.strictEqual(h.state.activeRun, undefined);
    assert.strictEqual(events.filter((e) => e.event === "run.stale.skipped").length, 0);
  });

  it("sends one not-applicable list-tests interval and does not measure a discovery", async () => {
    resetTraceState();
    assert.strictEqual(isTraceEnabled(), false);
    const h = createHarness();
    const { run } = await h.start();
    assert.deepStrictEqual(h.executions[0]?.timing?.listTests, [
      { kind: "list-tests", status: "not-applicable" },
    ]);
    await settle(h, run, { ...canceledResult, canceled: false, exitCode: 0 });
  });

  describe("006.B operational ownership", () => {
    function reconciled(outcome: "passed" | "failed", key: string): RunServiceResult {
      const failed = outcome === "failed" ? 1 : 0;
      const report: ReconciliationReport = {
        version: 1,
        evidence: "accepted-trx",
        integrity: "complete",
        scope: "known",
        canceled: false,
        sourceReview: "unchanged",
        counts: { passed: failed === 0 ? 1 : 0, failed, skipped: 0, total: 1 },
        items: [{ attribution: "demonstrated", scope: "in-scope", key, outcome }],
      };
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
          results: failed === 0 ? [] : [{ outcome: "failed" }],
          source: "trx",
        } as RunServiceResult["summary"],
        reconciliation: report,
        publication: { publication: "partial-live" },
      };
    }

    function published(run: FakeTestRun): string[] {
      return run.calls.filter((call) => call.kind !== "started" && call.kind !== "end").map((call) => call.kind);
    }

    it("a late successful result after force-unlock does not publish on the TestRun or the store", async () => {
      const h = createHarness();
      const { run } = await h.start();
      const newer = forceUnlockAndStartNewRun(h.state);
      const open = h.store.beginExclusiveWrite();
      h.store.set(h.key, "failed");
      await settle(h, run, reconciled("passed", h.key));
      assert.strictEqual(h.store.get(h.key), "failed");
      assert.strictEqual(h.store.hasOpenExclusiveWrite(), true);
      assert.notStrictEqual(open, 0);
      assert.deepStrictEqual(published(run), []);
      assert.ok(run.calls.some((call) => call.kind === "end"));
      assert.strictEqual(h.resultsApplied, 0);
      assert.deepStrictEqual(h.feedback, []);
      assert.strictEqual(h.state.activeRun, newer);
      assert.strictEqual(newer.signal.aborted, false);
      assert.strictEqual(staleSkips("results"), 1);
    });

    it("a late failed non-canceled result after force-unlock does not publish", async () => {
      const h = createHarness();
      const { run } = await h.start();
      const newer = forceUnlockAndStartNewRun(h.state);
      h.store.set(h.key, "passed");
      await settle(h, run, reconciled("failed", h.key));
      assert.strictEqual(h.store.get(h.key), "passed");
      assert.deepStrictEqual(published(run), []);
      assert.strictEqual(h.resultsApplied, 0);
      assert.deepStrictEqual(h.feedback, []);
      assert.strictEqual(h.state.activeRun, newer);
    });

    it("a late exception after force-unlock does not errored the TestRun and keeps the new lock", async () => {
      const h = createHarness();
      const { run } = await h.start();
      const newer = forceUnlockAndStartNewRun(h.state);
      h.results.at(-1)!.reject(new Error("spawn failed"));
      await run.ended;
      await flushPromises();
      assert.deepStrictEqual(published(run), []);
      assert.ok(run.calls.some((call) => call.kind === "end"));
      assert.deepStrictEqual(h.feedback, []);
      assert.strictEqual(h.state.activeRun, newer);
      assert.strictEqual(newer.signal.aborted, false);
      assert.strictEqual(staleSkips("results"), 1);
    });

    it("a late canceled result and late progress leave the newer outcome in place", async () => {
      const h = createHarness();
      const { run } = await h.start();
      const newer = forceUnlockAndStartNewRun(h.state);
      h.store.set(h.key, "failed");
      h.executions[0].onProgress!(progress(1), passedEvent);
      await settle(h, run, {
        ...canceledResult,
        summary: { total: 1, passed: 1, failed: 0, skipped: 0, results: [], source: "trx" } as never,
      });
      assert.strictEqual(h.store.get(h.key), "failed");
      assert.deepStrictEqual(published(run), []);
      assert.strictEqual(h.resultsApplied, 0);
      assert.deepStrictEqual(h.feedback, []);
      assert.strictEqual(h.state.activeRun, newer);
      assert.strictEqual(staleSkips("progress"), 1);
      assert.strictEqual(staleSkips("results"), 1);
    });

    it("an owned successful result publishes, notifies, and releases", async () => {
      const h = createHarness();
      const { run } = await h.start();
      await settle(h, run, reconciled("passed", h.key));
      assert.strictEqual(h.store.get(h.key), "passed");
      assert.ok(published(run).includes("passed"));
      assert.strictEqual(h.resultsApplied, 1);
      assert.strictEqual(h.feedback.length, 1);
      assert.strictEqual(h.feedback[0].canceled, false);
      assert.strictEqual(h.feedback[0].exitCode, 0);
      assert.strictEqual(h.store.evidence()?.kind, "run");
      assert.strictEqual(h.state.activeRun, undefined);
      assert.strictEqual(events.filter((entry) => entry.event === "run.stale.skipped").length, 0);
    });

    it("an owned failed result publishes and notifies", async () => {
      const h = createHarness();
      const { run } = await h.start();
      await settle(h, run, reconciled("failed", h.key));
      assert.strictEqual(h.store.get(h.key), "failed");
      assert.ok(published(run).includes("failed"));
      assert.strictEqual(h.feedback.length, 1);
      assert.strictEqual(h.feedback[0].exitCode, 1);
      assert.strictEqual(h.state.activeRun, undefined);
    });

    it("an owned exception errored its TestRun and releases", async () => {
      const h = createHarness();
      const { run } = await h.start();
      h.results.at(-1)!.reject(new Error("spawn failed"));
      await run.ended;
      await flushPromises();
      assert.ok(published(run).includes("errored"));
      assert.deepStrictEqual(h.feedback, []);
      assert.strictEqual(h.state.activeRun, undefined);
    });

    it("an owned cancellation notifies and releases", async () => {
      const h = createHarness();
      const { run, token } = await h.start();
      token.cancel();
      await settle(h, run, canceledResult);
      assert.strictEqual(h.feedback.length, 1);
      assert.strictEqual(h.feedback[0].canceled, true);
      assert.strictEqual(h.state.activeRun, undefined);
      assert.strictEqual(events.filter((entry) => entry.event === "run.stale.skipped").length, 0);
    });
  });
});
