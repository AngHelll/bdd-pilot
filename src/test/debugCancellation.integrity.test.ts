import * as assert from "assert";
import * as fs from "fs";
import { createRequire } from "module";
import { getEventListeners } from "node:events";
import * as os from "os";
import * as path from "path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import type * as vscode from "vscode";
import { DEFAULT_SETTINGS } from "../core/config/types";
import type { DomainGroup, FeatureInfo, ScenarioInfo } from "../core/gherkin/model";
import { acquisitionBlocksSpawn, type ProjectSnapshot } from "../core/project/projectSnapshot";
import type { ExecutionOrigin } from "../core/results/runHistory";
import {
  abortOwnedRun,
  acquireManagedRunLock,
  createRunOwnershipState,
  forceReleaseOwnedRun,
  ownsRun,
  releaseManagedRunLock,
  type RunOwnershipState,
} from "../core/runner/runOwnership";
import { resolveCancelIntent, type CancelIntent } from "../core/runner/processTree";
import { OutcomeStore } from "../providers/outcomeStore";
import type { RunService } from "../providers/runService";
import type { ProjectContext } from "../providers/testController";
import {
  deferred,
  FakeCancellationToken,
  flushPromises,
  installFakeVscodeHost,
  type FakeVscodeHost,
} from "./helpers/fakeVscodeHost";

/**
 * 006.A — Pilot Cancel reaches the debug process signal.
 * The three branches mirror `bddPilot.cancel`: abort, force-unlock, stopDebug.
 * `runDotnetTest` is replaced in this process. An aborted signal is not a waited process exit.
 */

const nodeRequire = createRequire(__filename);

type CreateRunExecutor = typeof import("../activation/runExecution").createRunExecutor;
type CreateManagedController = typeof import("../providers/testController").createManagedController;
type RunServiceCtor = new () => RunService;

interface CapturedSignal {
  signal: AbortSignal;
}

const captures: CapturedSignal[] = [];
const scenario: ScenarioInfo = { name: "Place order", tags: [], line: 12, isOutline: false };
type ProcessOutcome = "follow-abort" | "resolve" | "reject";
let processOutcome: ProcessOutcome = "follow-abort";

let host: FakeVscodeHost;
let createRunExecutor: CreateRunExecutor;
let createManagedController: CreateManagedController;
let RunServiceCtor: RunServiceCtor;
let originalRequire: ((this: unknown, id: string) => unknown) | undefined;
let tempDir: string;
let previousRunner: string | undefined;
let runnerWasSet = false;

function featureIn(dir: string): FeatureInfo {
  return {
    name: "Orders",
    filePath: path.join(dir, "Features", "Orders.feature"),
    tags: [],
    scenarios: [scenario],
  };
}

function knowledge(): ProjectSnapshot {
  return {
    evaluation: "skipped",
    failure: "none",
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
    trace: [],
  };
}

function shimDotnet(loaded: unknown): unknown {
  if (!loaded || typeof loaded !== "object") {
    return loaded;
  }
  const mod = loaded as {
    runDotnetTest?: unknown;
    buildArgs?: unknown;
    __debugCancelShim?: boolean;
  };
  if (mod.__debugCancelShim || typeof mod.runDotnetTest !== "function" || typeof mod.buildArgs !== "function") {
    return loaded;
  }
  mod.runDotnetTest = (_req: unknown, callbacks: { onStart?: (cmd: string) => void }, signal: AbortSignal) => {
    captures.push({ signal });
    callbacks.onStart?.("dotnet test");
    const outcome = processOutcome;
    processOutcome = "follow-abort";
    return new Promise((resolve, reject) => {
      if (outcome === "reject") {
        reject(new Error("dotnet failed"));
        return;
      }
      const finish = () =>
        resolve({
          exitCode: outcome === "resolve" ? 0 : null,
          canceled: signal.aborted,
          forced: false,
          trxPath: "",
        });
      if (outcome === "resolve" || signal.aborted) {
        finish();
        return;
      }
      signal.addEventListener("abort", finish, { once: true });
    });
  };
  mod.__debugCancelShim = true;
  return loaded;
}

function installShim(): void {
  const Module = nodeRequire("module") as {
    prototype: { require: (this: unknown, id: string) => unknown };
  };
  if (!originalRequire) {
    originalRequire = Module.prototype.require;
  }
  const current = Module.prototype.require;
  Module.prototype.require = function (this: unknown, id: string): unknown {
    return shimDotnet(current.call(this, id));
  };
}

/** Same dispatch as `bddPilot.cancel`. Does not arm the debug watchdog. */
function applyPilotCancel(input: {
  state: RunOwnershipState;
  debugActive: boolean;
  cancelDebug: () => void;
}): { intent: CancelIntent; stoppedDebug: boolean; releasedLock: boolean } {
  const active = input.state.activeRun;
  const intent = resolveCancelIntent({
    hasActiveRun: !!active,
    runAlreadyAborted: active?.signal.aborted === true,
    debugActive: input.debugActive,
  });
  if (intent === "abort") {
    abortOwnedRun(input.state);
    return { intent, stoppedDebug: false, releasedLock: false };
  }
  if (intent === "forceUnlock") {
    forceReleaseOwnedRun(input.state);
    return { intent, stoppedDebug: false, releasedLock: true };
  }
  if (intent === "stopDebug") {
    input.cancelDebug();
    return { intent, stoppedDebug: true, releasedLock: false };
  }
  return { intent, stoppedDebug: false, releasedLock: false };
}

function project(dir: string): ProjectContext {
  return {
    projectDir: dir,
    testTarget: path.join(dir, "Orders.csproj"),
    discoveryRoot: dir,
    label: "Orders",
    selectedKind: "csproj",
  };
}

interface ExplorerDebug {
  state: RunOwnershipState;
  runService: RunService;
  token: FakeCancellationToken;
  managed: ReturnType<CreateManagedController>;
}

async function startExplorer(
  dir: string,
  debug: boolean,
  holdExecution?: Promise<void>,
): Promise<ExplorerDebug> {
  const feature = featureIn(dir);
  const domains: DomainGroup[] = [{ name: "Orders", features: [feature] }];
  const state = createRunOwnershipState();
  const runService = new RunServiceCtor();
  const managed = createManagedController({
    getProjectContext: () => project(dir),
    getStage: () => "test",
    getMode: () => "parallel",
    getSettings: () => ({ ...DEFAULT_SETTINGS }),
    output: { appendLine() {}, append() {} } as unknown as vscode.OutputChannel,
    runService,
    outcomeStore: new OutcomeStore(),
    getDomains: () => domains,
    getTagGroups: () => [],
    getTreeGroupBy: () => "domain",
    getLocale: () => "en",
    getAnalyzeOptions: () => ({ locale: "en" }),
    getBindingGate: () => "off",
    acquireRunLock: () => {
      if (state.activeRun || runService.isDebugActive()) {
        return undefined;
      }
      return acquireManagedRunLock(state);
    },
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
  });
  if (holdExecution) {
    const execute = runService.runExecution.bind(runService);
    (runService as { runExecution: typeof execute }).runExecution = (req) => holdExecution.then(() => execute(req));
  }
  const kind = debug ? 2 : 1;
  const profile = host.testController?.profiles.find((item) => item.kind === kind);
  assert.ok(profile, "run profile registered");
  const token = new FakeCancellationToken();
  const seen = captures.length;
  profile.handler({ include: undefined, exclude: [] }, token);
  const ready = holdExecution ? () => state.activeRun !== undefined : () => captures.length > seen;
  for (let turn = 0; turn < 8 && !ready(); turn += 1) {
    await flushPromises();
  }
  return { state, runService, token, managed };
}

function abortListeners(signal: AbortSignal): number {
  return getEventListeners(signal, "abort").length;
}

async function debugWithSignal(signal: AbortSignal): Promise<RunService> {
  const feature = featureIn(tempDir);
  const runService = new RunServiceCtor();
  await runService.runExecution({
    targets: [{ kind: "scenario", feature, scenario }],
    stage: "test",
    mode: "parallel",
    settings: { ...DEFAULT_SETTINGS },
    projectDir: tempDir,
    testTarget: path.join(tempDir, "Orders.csproj"),
    debug: true,
    locale: "en",
    signal,
    domains: [{ name: "Orders", features: [feature] }],
    onOutput: () => undefined,
  });
  return runService;
}

function releaseFinishedDebug(started: ExplorerDebug): void {
  const finished = started.runService.finishDebugSession();
  assert.ok(finished, "historical finish still runs");
  started.managed.finalizePendingDebugRun(finished.summary, finished.completionKind, "");
}

async function startCommandDebug(dir: string, origin: ExecutionOrigin): Promise<{
  state: RunOwnershipState;
  runService: RunService;
}> {
  const feature = featureIn(dir);
  const domains: DomainGroup[] = [{ name: "Orders", features: [feature] }];
  const state = createRunOwnershipState();
  const runService = new RunServiceCtor();
  const executeRun = createRunExecutor({
    context: {} as vscode.ExtensionContext,
    output: {} as vscode.OutputChannel,
    localeService: { getLocale: () => "en" } as unknown as import("../providers/localeService").LocaleService,
    runService,
    treeProvider: {
      getDomains: () => domains,
      getTagGroups: () => [],
    } as unknown as import("../providers/testTreeProvider").TestTreeProvider,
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
    getProjectContext: () => project(dir),
    selectProject: async () => true,
    applyRunSummaryToTree: () => undefined,
    notifyPostRunFeedback: () => undefined,
    persistHistory: () => undefined,
    setRunNotStartedNotice: () => undefined,
    clearRunNotStartedNotice: () => undefined,
    suspendOutputWatch: () => undefined,
    resumeOutputWatch: () => undefined,
    noteExecutionEntered: () => undefined,
    noteBuildContended: () => undefined,
    acquireKnowledge: async () => knowledge(),
  });
  await executeRun({ kind: "scenario", feature, scenario }, { debug: true, origin });
  return { state, runService };
}

describe("006.A debug cancellation integrity", { concurrency: false }, () => {
  before(() => {
    host = installFakeVscodeHost();
    installShim();
    const vscode = nodeRequire("vscode") as {
      debug: { startDebugging: () => Promise<boolean>; stopDebugging: () => Promise<void> };
      workspace: { workspaceFolders?: Array<{ uri: { fsPath: string } }> };
    };
    vscode.debug.startDebugging = async () => true;
    vscode.debug.stopDebugging = async () => undefined;
    createRunExecutor = (nodeRequire("../activation/runExecution") as typeof import("../activation/runExecution"))
      .createRunExecutor;
    createManagedController = (
      nodeRequire("../providers/testController") as typeof import("../providers/testController")
    ).createManagedController;
    RunServiceCtor = (nodeRequire("../providers/runService") as typeof import("../providers/runService")).RunService;
  });

  beforeEach(() => {
    captures.length = 0;
    processOutcome = "follow-abort";
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-pilot-006a-"));
    fs.mkdirSync(path.join(tempDir, "Features"), { recursive: true });
    fs.writeFileSync(path.join(tempDir, "Orders.csproj"), "<Project></Project>");
    const vscode = nodeRequire("vscode") as {
      workspace: { workspaceFolders?: Array<{ uri: { fsPath: string } }> };
    };
    vscode.workspace.workspaceFolders = [{ uri: { fsPath: tempDir } }];
    runnerWasSet = Object.prototype.hasOwnProperty.call(process.env, "DOTNET_TEST_RUNNER");
    previousRunner = process.env.DOTNET_TEST_RUNNER;
    process.env.DOTNET_TEST_RUNNER = "";
    host.terminalText.length = 0;
    host.warningMessages.length = 0;
  });

  afterEach(() => {
    if (runnerWasSet) {
      process.env.DOTNET_TEST_RUNNER = previousRunner;
    } else {
      delete process.env.DOTNET_TEST_RUNNER;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  after(() => {
    if (!originalRequire) {
      return;
    }
    const Module = nodeRequire("module") as {
      prototype: { require: (this: unknown, id: string) => unknown };
    };
    Module.prototype.require = originalRequire;
  });

  it("debug with a held lock is stopDebug, including a second Cancel and an already-aborted lock", () => {
    assert.strictEqual(resolveCancelIntent({ hasActiveRun: true, debugActive: true }), "stopDebug");
    assert.strictEqual(
      resolveCancelIntent({ hasActiveRun: true, runAlreadyAborted: true, debugActive: true }),
      "stopDebug",
    );
    assert.strictEqual(resolveCancelIntent({ hasActiveRun: false, debugActive: true }), "stopDebug");
    assert.strictEqual(resolveCancelIntent({ hasActiveRun: true, debugActive: false }), "abort");
    assert.strictEqual(
      resolveCancelIntent({ hasActiveRun: true, runAlreadyAborted: true, debugActive: false }),
      "forceUnlock",
    );
    assert.strictEqual(resolveCancelIntent({ hasActiveRun: false, debugActive: false }), "none");
  });

  it("Test Explorer debug: Cancel stops the process signal, repeats stopDebug, and releases only on finish", async () => {
    const started = await startExplorer(tempDir, true);
    const lock = started.state.activeRun;
    const processSignal = captures[0]?.signal;
    try {
      assert.ok(lock, "debug holds the operational lock");
      assert.ok(processSignal, "runDotnetTest received a signal");
      assert.notStrictEqual(processSignal, lock.signal);
      assert.strictEqual(started.runService.isDebugActive(), true);

      const first = applyPilotCancel({
        state: started.state,
        debugActive: started.runService.isDebugActive(),
        cancelDebug: () => started.runService.cancelDebug(),
      });
      assert.strictEqual(first.intent, "stopDebug");
      assert.strictEqual(first.stoppedDebug, true);
      assert.strictEqual(first.releasedLock, false);
      assert.strictEqual(processSignal.aborted, true);
      assert.strictEqual(lock.signal.aborted, false);
      assert.strictEqual(started.state.activeRun, lock);

      const second = applyPilotCancel({
        state: started.state,
        debugActive: started.runService.isDebugActive(),
        cancelDebug: () => started.runService.cancelDebug(),
      });
      assert.strictEqual(second.intent, "stopDebug");
      assert.strictEqual(second.releasedLock, false);
      assert.strictEqual(processSignal.aborted, true);
      assert.strictEqual(started.state.activeRun, lock);

      const ended = deferred<void>();
      started.runService.onDebugEnded(() => ended.resolve());
      await ended.promise;
      assert.strictEqual(started.state.activeRun, lock, "process settle does not drop the lock");

      const finished = started.runService.finishDebugSession();
      assert.ok(finished, "historical finish still runs");
      assert.strictEqual(started.runService.isDebugActive(), false);
      assert.strictEqual(started.runService.hasUnrecordedFinish(), true);
      started.managed.finalizePendingDebugRun(finished.summary, finished.completionKind, "");
      assert.strictEqual(started.state.activeRun, undefined);

      const newer = acquireManagedRunLock(started.state);
      assert.ok(newer);
      const stale = releaseManagedRunLock(started.state, lock);
      assert.strictEqual(stale.matched, false);
      assert.strictEqual(started.state.activeRun, newer);
      assert.strictEqual(newer.signal.aborted, false);
    } finally {
      processSignal?.addEventListener("abort", () => undefined);
      if (processSignal && !processSignal.aborted) {
        started.runService.cancelDebug();
      }
    }
  });

  it("native Stop on Test Explorer debug aborts the process signal and keeps the slot", async () => {
    const started = await startExplorer(tempDir, true);
    const lock = started.state.activeRun;
    const processSignal = captures[0]?.signal;
    try {
      assert.ok(lock);
      assert.ok(processSignal);
      started.token.cancel();
      assert.strictEqual(lock.signal.aborted, true);
      assert.strictEqual(processSignal.aborted, true);
      assert.strictEqual(started.state.activeRun, lock);
      assert.strictEqual(started.runService.isDebugActive(), true);
    } finally {
      if (processSignal && !processSignal.aborted) {
        started.runService.cancelDebug();
      }
    }
  });

  it("Pilot Cancel after native Stop reaches the process and does not force-unlock", async () => {
    const started = await startExplorer(tempDir, true);
    const lock = started.state.activeRun;
    const processSignal = captures[0]?.signal;
    try {
      assert.ok(lock);
      assert.ok(processSignal);
      started.token.cancel();
      const cancel = applyPilotCancel({
        state: started.state,
        debugActive: started.runService.isDebugActive(),
        cancelDebug: () => started.runService.cancelDebug(),
      });
      assert.strictEqual(cancel.intent, "stopDebug");
      assert.strictEqual(cancel.releasedLock, false);
      assert.strictEqual(processSignal.aborted, true);
      assert.strictEqual(started.state.activeRun, lock);
    } finally {
      if (processSignal && !processSignal.aborted) {
        started.runService.cancelDebug();
      }
    }
  });

  it("native Stop on a normal Test Explorer run aborts the signal runDotnetTest received", async () => {
    const started = await startExplorer(tempDir, false);
    const lock = started.state.activeRun;
    const processSignal = captures[0]?.signal;
    try {
      assert.ok(lock);
      assert.strictEqual(processSignal, lock.signal);
      started.token.cancel();
      assert.strictEqual(processSignal?.aborted, true);
      assert.strictEqual(started.state.activeRun, lock);
    } finally {
      lock?.abort();
    }
  });

  for (const origin of ["tree", "codeLens"] as const) {
    it(`debug from ${origin} does not hold the lock and Cancel aborts the process signal`, async () => {
      const started = await startCommandDebug(tempDir, origin);
      const processSignal = captures.at(-1)?.signal;
      try {
        assert.strictEqual(started.state.activeRun, undefined);
        assert.strictEqual(started.runService.isDebugActive(), true);
        assert.ok(processSignal);
        const cancel = applyPilotCancel({
          state: started.state,
          debugActive: started.runService.isDebugActive(),
          cancelDebug: () => started.runService.cancelDebug(),
        });
        assert.strictEqual(cancel.intent, "stopDebug");
        assert.strictEqual(processSignal.aborted, true);
        assert.strictEqual(started.state.activeRun, undefined);
      } finally {
        if (processSignal && !processSignal.aborted) {
          started.runService.cancelDebug();
        }
      }
    });
  }

  it("a normal run still aborts once and force-unlocks on the second Cancel", () => {
    const state = createRunOwnershipState();
    const controller = new AbortController();
    state.activeRun = controller;
    const first = applyPilotCancel({
      state,
      debugActive: false,
      cancelDebug: () => {
        throw new Error("normal run must not stop debug");
      },
    });
    assert.strictEqual(first.intent, "abort");
    assert.strictEqual(controller.signal.aborted, true);
    assert.strictEqual(state.activeRun, controller);

    const second = applyPilotCancel({
      state,
      debugActive: false,
      cancelDebug: () => {
        throw new Error("normal run must not stop debug");
      },
    });
    assert.strictEqual(second.intent, "forceUnlock");
    assert.strictEqual(second.releasedLock, true);
    assert.strictEqual(state.activeRun, undefined);

    const newer = acquireManagedRunLock(state);
    assert.ok(newer);
    assert.strictEqual(newer.signal.aborted, false);
    const stale = releaseManagedRunLock(state, controller);
    assert.strictEqual(stale.matched, false);
    assert.strictEqual(state.activeRun, newer);
  });

  it("Cancel with nothing active does not abort a controller", () => {
    const state = createRunOwnershipState();
    const cancel = applyPilotCancel({
      state,
      debugActive: false,
      cancelDebug: () => {
        throw new Error("idle cancel must not stop debug");
      },
    });
    assert.strictEqual(cancel.intent, "none");
    assert.strictEqual(state.activeRun, undefined);
  });

  it("a late debug finish does not abort or release the lock that replaced it", async () => {
    const started = await startExplorer(tempDir, true);
    const lock = started.state.activeRun;
    const processSignal = captures[0]?.signal;
    try {
      assert.ok(lock);
      assert.ok(processSignal);
      const cancel = applyPilotCancel({
        state: started.state,
        debugActive: started.runService.isDebugActive(),
        cancelDebug: () => started.runService.cancelDebug(),
      });
      assert.strictEqual(cancel.intent, "stopDebug");
      const ended = deferred<void>();
      started.runService.onDebugEnded(() => ended.resolve());
      await ended.promise;

      forceReleaseOwnedRun(started.state);
      const newer = acquireManagedRunLock(started.state);
      assert.ok(newer);
      const finished = started.runService.finishDebugSession();
      assert.ok(finished);
      assert.strictEqual(newer.signal.aborted, false);
      assert.strictEqual(started.state.activeRun, newer);
      started.managed.finalizePendingDebugRun(finished.summary, finished.completionKind, "");
      assert.strictEqual(started.state.activeRun, newer);
      assert.strictEqual(started.runService.hasUnrecordedFinish(), true);
    } finally {
      if (processSignal && !processSignal.aborted) {
        started.runService.cancelDebug();
      }
    }
  });

  it("006.A.1 native Stop aborts the captured process signal and releases only that lock", async () => {
    const started = await startExplorer(tempDir, true);
    const lock = started.state.activeRun;
    const processSignal = captures[0]?.signal;
    try {
      assert.ok(lock);
      assert.ok(processSignal);
      assert.notStrictEqual(processSignal, lock.signal);
      const listenersBefore = abortListeners(lock.signal);
      const ended = deferred<void>();
      started.runService.onDebugEnded(() => ended.resolve());
      started.token.cancel();
      started.token.cancel();
      assert.strictEqual(listenersBefore, 1);
      assert.strictEqual(processSignal.aborted, true);
      assert.strictEqual(lock.signal.aborted, true);
      assert.strictEqual(started.state.activeRun, lock);
      assert.strictEqual(started.runService.isDebugActive(), true);
      await ended.promise;
      assert.strictEqual(abortListeners(lock.signal), 0);
      releaseFinishedDebug(started);
      assert.strictEqual(started.state.activeRun, undefined);
      const newer = acquireManagedRunLock(started.state);
      assert.ok(newer);
      const stale = releaseManagedRunLock(started.state, lock);
      assert.strictEqual(stale.matched, false);
      assert.strictEqual(started.state.activeRun, newer);
      assert.strictEqual(newer.signal.aborted, false);
    } finally {
      if (processSignal && !processSignal.aborted) {
        started.runService.cancelDebug();
      }
    }
  });

  it("006.A.1 an already aborted request signal aborts the debug process signal", async () => {
    const request = new AbortController();
    request.abort();
    const runService = await debugWithSignal(request.signal);
    const processSignal = captures.at(-1)?.signal;
    try {
      assert.ok(processSignal);
      assert.notStrictEqual(processSignal, request.signal);
      assert.strictEqual(processSignal.aborted, true);
    } finally {
      if (processSignal && !processSignal.aborted) {
        runService.cancelDebug();
      }
    }
  });

  it("006.A.1 Stop after subscribe and before runDebug aborts the process signal", async () => {
    const gate = deferred<void>();
    const started = await startExplorer(tempDir, true, gate.promise);
    const lock = started.state.activeRun;
    try {
      assert.ok(lock);
      assert.strictEqual(captures.length, 0);
      started.token.cancel();
      assert.strictEqual(lock.signal.aborted, true);
      gate.resolve();
      for (let turn = 0; turn < 8 && captures.length === 0; turn += 1) {
        await flushPromises();
      }
      const processSignal = captures[0]?.signal;
      assert.ok(processSignal);
      assert.strictEqual(processSignal.aborted, true);
      assert.strictEqual(started.state.activeRun, lock);
      await flushPromises();
      assert.strictEqual(abortListeners(lock.signal), 0);
      releaseFinishedDebug(started);
      assert.strictEqual(started.state.activeRun, undefined);
    } finally {
      gate.resolve();
      const processSignal = captures[0]?.signal;
      if (processSignal && !processSignal.aborted) {
        started.runService.cancelDebug();
      }
    }
  });

  it("006.A.1 Pilot Cancel then native Stop keeps the process aborted and the slot", async () => {
    const started = await startExplorer(tempDir, true);
    const lock = started.state.activeRun;
    const processSignal = captures[0]?.signal;
    try {
      assert.ok(lock);
      assert.ok(processSignal);
      const cancel = applyPilotCancel({
        state: started.state,
        debugActive: started.runService.isDebugActive(),
        cancelDebug: () => started.runService.cancelDebug(),
      });
      assert.strictEqual(cancel.intent, "stopDebug");
      assert.strictEqual(processSignal.aborted, true);
      assert.strictEqual(lock.signal.aborted, false);
      started.token.cancel();
      assert.strictEqual(processSignal.aborted, true);
      assert.strictEqual(lock.signal.aborted, true);
      assert.strictEqual(started.state.activeRun, lock);
      const again = applyPilotCancel({
        state: started.state,
        debugActive: started.runService.isDebugActive(),
        cancelDebug: () => started.runService.cancelDebug(),
      });
      assert.strictEqual(again.intent, "stopDebug");
      assert.strictEqual(again.releasedLock, false);
    } finally {
      if (processSignal && !processSignal.aborted) {
        started.runService.cancelDebug();
      }
    }
  });

  it("006.A.1 a finished invocation's token does not abort the next run", async () => {
    const started = await startExplorer(tempDir, true);
    const lock = started.state.activeRun;
    const processSignal = captures[0]?.signal;
    try {
      assert.ok(lock);
      assert.ok(processSignal);
      const ended = deferred<void>();
      started.runService.onDebugEnded(() => ended.resolve());
      started.runService.cancelDebug();
      await ended.promise;
      await flushPromises();
      assert.strictEqual(abortListeners(lock.signal), 0);
      releaseFinishedDebug(started);
      const ownerAfterFinish = started.state.activeRun;
      assert.strictEqual(ownerAfterFinish, undefined);

      const profiles = (
        started.managed.controller as unknown as {
          profiles: Array<{ kind: number; handler: (request: unknown, token: FakeCancellationToken) => void }>;
        }
      ).profiles;
      const profile = profiles.find((item) => item.kind === 2);
      assert.ok(profile);
      const nextToken = new FakeCancellationToken();
      const before = captures.length;
      profile.handler({ include: undefined, exclude: [] }, nextToken);
      for (let turn = 0; turn < 8 && captures.length === before; turn += 1) {
        await flushPromises();
      }
      const nextProcess = captures.at(-1)?.signal;
      const nextLock = started.state.activeRun;
      assert.ok(nextProcess);
      assert.ok(nextLock);
      started.token.cancel();
      assert.strictEqual(nextProcess.aborted, false);
      assert.strictEqual(nextLock.signal.aborted, false);
      assert.strictEqual(started.state.activeRun, nextLock);
      nextToken.cancel();
      assert.strictEqual(nextProcess.aborted, true);
      assert.strictEqual(started.state.activeRun, nextLock);
    } finally {
      started.runService.cancelDebug();
    }
  });

  it("006.A.1 the request listener is gone after a clean finish and after a process error", async () => {
    processOutcome = "resolve";
    const clean = await startExplorer(tempDir, true);
    const cleanLock = clean.state.activeRun;
    try {
      assert.ok(cleanLock);
      await flushPromises();
      assert.strictEqual(abortListeners(cleanLock.signal), 0);
      releaseFinishedDebug(clean);
    } finally {
      clean.runService.cancelDebug();
    }

    processOutcome = "reject";
    const failed = await startExplorer(tempDir, true);
    const failedLock = failed.state.activeRun;
    try {
      assert.ok(failedLock);
      await flushPromises();
      assert.strictEqual(abortListeners(failedLock.signal), 0);
      assert.strictEqual(failed.runService.isDebugActive(), true);
      releaseFinishedDebug(failed);
      assert.strictEqual(failed.state.activeRun, undefined);
    } finally {
      failed.runService.cancelDebug();
    }
  });

  it("006.A.1 native Stop still lets a late finish leave the replacement lock alone", async () => {
    const started = await startExplorer(tempDir, true);
    const lock = started.state.activeRun;
    const processSignal = captures[0]?.signal;
    try {
      assert.ok(lock);
      assert.ok(processSignal);
      const ended = deferred<void>();
      started.runService.onDebugEnded(() => ended.resolve());
      started.token.cancel();
      assert.strictEqual(processSignal.aborted, true);
      await ended.promise;
      forceReleaseOwnedRun(started.state);
      const newer = acquireManagedRunLock(started.state);
      assert.ok(newer);
      const finished = started.runService.finishDebugSession();
      assert.ok(finished);
      assert.strictEqual(newer.signal.aborted, false);
      assert.strictEqual(started.state.activeRun, newer);
      started.managed.finalizePendingDebugRun(finished.summary, finished.completionKind, "");
      assert.strictEqual(started.state.activeRun, newer);
      assert.strictEqual(started.runService.hasUnrecordedFinish(), true);
    } finally {
      if (processSignal && !processSignal.aborted) {
        started.runService.cancelDebug();
      }
    }
  });

  it("an aborted preparation signal still blocks spawn", () => {
    assert.strictEqual(acquisitionBlocksSpawn(knowledge(), true), true);
    assert.strictEqual(acquisitionBlocksSpawn(knowledge(), false), false);
    const canceled = knowledge();
    canceled.failure = "canceled";
    assert.strictEqual(acquisitionBlocksSpawn(canceled, false), true);
  });
});
