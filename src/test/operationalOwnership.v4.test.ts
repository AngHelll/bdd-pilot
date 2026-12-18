import * as assert from "assert";
import * as fs from "fs";
import { createRequire } from "module";
import * as os from "os";
import * as path from "path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import type * as vscode from "vscode";
import { DEFAULT_SETTINGS } from "../core/config/types";
import type { DomainGroup, FeatureInfo, ScenarioInfo } from "../core/gherkin/model";
import type { ProjectSnapshot } from "../core/project/projectSnapshot";
import type { RunTarget } from "../core/runner/runTarget";
import {
  acquireManagedRunLock,
  createRunOwnershipState,
  forceReleaseOwnedRun,
  type RunOwnershipState,
} from "../core/runner/runOwnership";
import type { RunRequest, RunService } from "../providers/runService";
import type { ProjectContext } from "../providers/testController";
import { deferred, flushPromises, installFakeVscodeHost, type FakeVscodeHost } from "./helpers/fakeVscodeHost";

/**
 * 006.B — V4 through the real command coordinator and the real RunService.
 *
 * Evidence class: composition. `runDotnetTest` is replaced in this process.
 * The held invocation derives `canceled` from its AbortSignal. This is not an
 * Extension Host reproduction, and it is not the success-shaped `canceled: false`
 * case. That case lives in the ownership doubles.
 *
 * `observeFinish` is not modified. Historical publication is whatever the service
 * already does after the process settles, including when the coordinator has lost the lock.
 */

const nodeRequire = createRequire(__filename);
const KEY_B = "bbbbbbbbbbbbbbbb/B.csproj";
const LIVE_FAILED = "[xUnit.net 00:00:01.00] Failed OrdersFeature.PlaceOrder [10 ms]\n";
const LIVE_PASSED = "[xUnit.net 00:00:01.00] Passed OrdersFeature.PlaceOrder [10 ms]\n";

type CreateRunExecutor = typeof import("../activation/runExecution").createRunExecutor;
type RunServiceCtor = new () => RunService;

interface DotnetExports {
  runDotnetTest?: unknown;
  buildArgs?: unknown;
  resolveTrxPath?: unknown;
  __ownershipV4Shim?: boolean;
}

let host: FakeVscodeHost;
let createRunExecutor: CreateRunExecutor;
let RunServiceCtor: RunServiceCtor;
let requireSnapshot: ((this: unknown, id: string) => unknown) | undefined;
let tempDir: string;
let entered = deferred<void>();
let held = false;

const scenario: ScenarioInfo = { name: "Place order", tags: [], line: 12, isOutline: false };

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

function patchDotnet(loaded: unknown): unknown {
  if (!loaded || typeof loaded !== "object") {
    return loaded;
  }
  const mod = loaded as DotnetExports;
  if (mod.__ownershipV4Shim || typeof mod.runDotnetTest !== "function" || typeof mod.buildArgs !== "function") {
    return loaded;
  }
  mod.runDotnetTest = (_req: unknown, callbacks: { onStart?: (cmd: string) => void; onStdout?: (chunk: string) => void }, signal: AbortSignal) => {
    callbacks.onStart?.("dotnet test");
    if (!held) {
      held = true;
      callbacks.onStdout?.(LIVE_FAILED);
      entered.resolve();
      return new Promise((resolve) => {
        const finish = () =>
          resolve({
            exitCode: null,
            canceled: signal.aborted,
            forced: false,
            trxPath: "",
          });
        if (signal.aborted) {
          finish();
          return;
        }
        signal.addEventListener("abort", finish, { once: true });
      });
    }
    callbacks.onStdout?.(LIVE_PASSED);
    return Promise.resolve({ exitCode: null, canceled: true, forced: false, trxPath: "" });
  };
  mod.__ownershipV4Shim = true;
  return loaded;
}

function installDotnetShim(): void {
  const Module = nodeRequire("module") as {
    prototype: { require: (this: unknown, id: string) => unknown };
  };
  const current = Module.prototype.require;
  Module.prototype.require = function (this: unknown, id: string): unknown {
    return patchDotnet(current.call(this, id));
  };
}

describe("006.B V4 preservation through createRunExecutor", { concurrency: false }, () => {
  before(() => {
    const Module = nodeRequire("module") as {
      prototype: { require: (this: unknown, id: string) => unknown };
    };
    requireSnapshot = Module.prototype.require;
    host = installFakeVscodeHost();
    installDotnetShim();
    createRunExecutor = (nodeRequire("../activation/runExecution") as typeof import("../activation/runExecution"))
      .createRunExecutor;
    RunServiceCtor = (nodeRequire("../providers/runService") as typeof import("../providers/runService")).RunService;
  });

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-pilot-v4-"));
    fs.mkdirSync(path.join(tempDir, "Features"), { recursive: true });
    fs.writeFileSync(path.join(tempDir, "Orders.csproj"), "<Project></Project>");
    fs.writeFileSync(
      path.join(tempDir, "Features", "Orders.feature"),
      "Feature: Orders\n\nScenario: Place order\n  Given an order\n",
    );
    host.terminalText.length = 0;
    host.onWarning = async () => undefined;
    entered = deferred<void>();
    held = false;
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  after(() => {
    if (!requireSnapshot) {
      return;
    }
    const Module = nodeRequire("module") as {
      prototype: { require: (this: unknown, id: string) => unknown };
    };
    Module.prototype.require = requireSnapshot;
  });

  it("seals an abandoned run with live evidence, keeps finish-order getLastRun and the newer epoch, and does not paint", async () => {
    const feature = featureIn(tempDir);
    const domains: DomainGroup[] = [{ name: "Orders", features: [feature] }];
    const project = {
      projectDir: tempDir,
      testTarget: path.join(tempDir, "Orders.csproj"),
      discoveryRoot: tempDir,
      label: "Orders",
      selectedKind: "csproj",
    } as ProjectContext;
    const state: RunOwnershipState = createRunOwnershipState();
    const calls: string[] = [];
    const real = new RunServiceCtor();
    let completed = 0;
    const historySizes: number[] = [];
    real.onRunCompleted(() => {
      completed += 1;
    });
    real.onHistoryChanged((entries) => {
      historySizes.push(entries.length);
    });
    const executeRun = createRunExecutor({
      context: {} as vscode.ExtensionContext,
      output: {} as vscode.OutputChannel,
      localeService: { getLocale: () => "en" } as never,
      runService: {
        isDebugActive: () => false,
        runPreflight: async () => ({ proceed: true }),
        runExecution: (req: RunRequest) => real.runExecution(req),
      } as unknown as RunService,
      treeProvider: {
        getDomains: () => domains,
        getTagGroups: () => [],
        clearResultsForRunScope: () => undefined,
        applyLiveResult: () => undefined,
      } as never,
      tr: (key: string) => key,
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
      getProjectContext: () => project,
      selectProject: async () => true,
      applyRunSummaryToTree: () => {
        calls.push("applyRunSummaryToTree");
      },
      notifyPostRunFeedback: () => {
        calls.push("notifyPostRunFeedback");
      },
      persistHistory: () => {
        calls.push("persistHistory");
      },
      setRunNotStartedNotice: () => undefined,
      clearRunNotStartedNotice: () => undefined,
      suspendOutputWatch: () => undefined,
      resumeOutputWatch: () => undefined,
      noteExecutionEntered: () => undefined,
      noteBuildContended: () => undefined,
      acquireKnowledge: async () => knowledge(),
    });

    const done = executeRun({ kind: "scenario", feature, scenario });
    await entered.promise;
    await flushPromises();
    const owned = state.activeRun;
    assert.ok(owned, "the coordinator holds the lock while the process is in flight");

    const target: RunTarget = { kind: "scenario", feature, scenario };
    const newerFinish = await real.runExecution({
      targets: [target],
      stage: "test",
      mode: "parallel",
      settings: { ...DEFAULT_SETTINGS },
      projectDir: tempDir,
      testTarget: project.testTarget,
      domains,
      locale: "en",
      totalExpected: 1,
      projectKey: KEY_B,
      projectLabel: "B.csproj",
      origin: "tree",
    });
    assert.strictEqual(newerFinish.canceled, true);
    assert.strictEqual(newerFinish.historyEntry?.publication, "partial-live");
    assert.strictEqual(newerFinish.historyEntry?.passed, 1);
    assert.strictEqual(newerFinish.historyEntry?.projectKey, KEY_B);
    assert.strictEqual(real.getLastRunSnapshot()?.projectKey, KEY_B);
    const slotAfterNewer = real.decideSessionRerun([], KEY_B, DEFAULT_SETTINGS.filterMapping);
    assert.strictEqual(slotAfterNewer.kind, "unavailable");
    assert.strictEqual(slotAfterNewer.kind === "unavailable" ? slotAfterNewer.reason : "", "no-failure");

    forceReleaseOwnedRun(state);
    const successor = acquireManagedRunLock(state);
    assert.ok(successor);
    assert.strictEqual(owned.signal.aborted, true);
    assert.strictEqual(successor.signal.aborted, false);

    await done;

    const abandoned = real.getHistory().find((entry) => entry.failed === 1);
    assert.ok(abandoned, "the abandoned invocation is sealed with its live failure");
    assert.strictEqual(abandoned.status, "canceled");
    assert.strictEqual(abandoned.publication, "partial-live");
    assert.match(abandoned.id, /^e[0-9a-f]{16}$/);
    assert.notStrictEqual(abandoned.id, newerFinish.historyEntry?.id);
    assert.strictEqual(real.getHistory().length, 2);
    assert.ok(historySizes.includes(2), "historical publication does not consult the lock");

    const last = real.getLastRunSnapshot();
    assert.strictEqual(last?.executionId, abandoned.id);
    assert.strictEqual(last?.projectKey, abandoned.projectKey);
    assert.notStrictEqual(last?.projectKey, KEY_B);
    assert.strictEqual(last?.publication, "partial-live");
    assert.strictEqual(last?.summary.failed, 1);
    assert.strictEqual(completed, 2, "onDidCompleteRun follows onRunCompleted with no ownership filter");
    const slotAfterAbandoned = real.decideSessionRerun([], KEY_B, DEFAULT_SETTINGS.filterMapping);
    assert.strictEqual(slotAfterAbandoned.kind, "unavailable");
    assert.strictEqual(
      slotAfterAbandoned.kind === "unavailable" ? slotAfterAbandoned.reason : "",
      "no-failure",
      "the stale epoch does not replace the slot installed by the newer invocation",
    );
    assert.deepStrictEqual(calls, []);
    assert.strictEqual(state.activeRun, successor);
    assert.strictEqual(successor.signal.aborted, false);
  });
});
