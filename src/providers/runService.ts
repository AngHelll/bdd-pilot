import * as path from "path";
import * as vscode from "vscode";
import {
  isTraceEnabled,
  operationIdFrom,
  trace,
  trackController,
} from "../core/observability/lifecycleTrace";
import {
  formatRunTargetScopeLabels,
  LastRunSnapshot,
} from "../core/diagnostics/aiFailureContext";
import {
  clearLastFailureArtifact,
  writeLastFailureArtifact,
} from "../core/diagnostics/lastFailureArtifact";
import { classifyRunCompletion, RunCompletionKind } from "../core/diagnostics/runOutcomeClass";
import { AnalyzeDotnetOutputOptions } from "../core/diagnostics/analyzer";
import { loadStageEnv } from "../core/config/envFile";
import { ParallelismMode, RunnerSettings, Stage } from "../core/config/types";
import { PilotLocale, t } from "../core/i18n";
import { DomainGroup } from "../core/gherkin/model";
import { findRecentEvidence } from "../core/results/evidence";
import { ResultAcceptance } from "../core/results/resultAcceptance";
import {
  buildPublication,
  durationFromInvocation,
  evidenceNotBefore,
  historyPublicationFields,
  PublicationRecord,
} from "../core/results/resultEvidence";
import {
  beginResultRead,
  copyInvocationTiming,
  finishResultRead,
  type InvocationTiming,
  sanitizePersistedTiming,
  sealObservedTiming,
} from "../core/results/observedTiming";
import { acceptedSummary, loadRunResults, UnifiedSummary } from "../core/results/resultLoader";
import { createExecutionId } from "../core/runner/executionIdentity";
import {
  createDebugTrxFileName,
  resolveTrxPath,
} from "../core/runner/trxArgs";
import { RunTarget } from "../core/runner/runTarget";
import {
  assessRerunFinish,
  decideSessionRerun as decideStoredRerun,
  RerunDecision,
  RerunInstall,
  RerunSlot,
} from "../core/runner/rerunDecision";
import { FilterMappingConfig } from "../core/runner/filterMapping";
import { readProjectSelectionFacts } from "../core/runner/selectionFacts";
import {
  resolveInvocationSelection,
  SelectionStrategy,
  shouldWarnApproximateSelection,
} from "../core/runner/selectionResolver";
import { formatPreRunDrySummary } from "../core/runner/preRunDrySummary";
import { LiveProgressState, TestCompletionEvent } from "../core/runner/liveProgress";
import { buildArgs, RunRequest as DotnetRunRequest, runDotnetTest } from "../core/runner/dotnetTest";
import {
  buildAttachDebugConfig,
  DEBUG_HOST_ENV,
  parseTesthostPids,
} from "../core/runner/debugAttach";
import { DotnetTestRunner, readTestRunner } from "../core/runner/testRunner";
import {
  buildDotnetTestRequest,
  executeTestRun,
  matchScenarioRecords,
} from "../core/runner/executeTestRun";
import {
  EffectiveDotnetCommandSnapshot,
  formatEffectiveDotnetCommand,
} from "../core/runner/effectiveDotnetCommand";
import {
  formatRunSettingsMissingMessage,
  resolveRunSettingsPath,
} from "../core/runner/runSettingsPath";
import {
  formatStageRunFlagsAppliedMessage,
  resolveEffectiveRunFlags,
  stageRunFlagsDifferFromGlobal,
} from "../core/runner/stageRunFlags";
import {
  ExecutionOrigin,
  isExecutionOrigin,
  resolveRunKind,
  RunHistoryEntry,
  RunKind,
  ScenarioRunRecord,
  trimHistory,
} from "../core/results/runHistory";
import {
  buildSessionRunSnapshot,
  cloneSessionRunSnapshot,
  SessionRunSnapshot,
} from "../core/results/sessionRunSnapshot";
import { evaluateRun } from "../security/envGuard";
import { sanitize } from "../security/sanitizer";
import { BindingGateMode } from "../core/bindings/resolveBindingGateUx";
import { collectStepsForRunScope } from "../core/bindings/collectStepsForRunScope";
import { evaluateBindingGate } from "../core/bindings/evaluateBindingGate";
import { resolveBindingGateUx } from "../core/bindings/resolveBindingGateUx";
import {
  formatBindingGateAmbiguousOutput,
  formatBindingGateUnboundPrompt,
  formatBindingGateUnboundTerminal,
} from "../core/bindings/bindingGateMessages";
import {
  resolveUnboundPromptKind,
  shouldLogAmbiguousIssues,
  shouldPromptForUnboundIssues,
} from "../core/bindings/bindingGatePresentation";
import { BindingGateIssue } from "../core/bindings/evaluateBindingGate";
import { formatRunNotStartedNotice, RunPreflightResult } from "../core/bindings/runPreflight";
import { warnWithTerminalAction } from "../activation/runTerminal";
import { GuardianSkipReason, tryGetGuardianResolveStep } from "./guardianIntegration";

export interface RunRequest {
  targets: RunTarget[];
  /** When set, bypasses target-derived filter (execution profiles / re-run failed). */
  rawFilter?: string;
  stage: Stage;
  mode: ParallelismMode;
  settings: RunnerSettings;
  projectDir: string;
  testTarget?: string;
  debug?: boolean;
  /**
   * Explicit session kind. Prefer `resolveRunKind` at the call site.
   * Do not infer `profile` from `rawFilter` alone (re-run failed also uses rawFilter).
   */
  runKind?: RunKind;
  /** Entry point that still knew the caller. Omitted when the caller did not pass one. */
  origin?: ExecutionOrigin;
  /** Captured with the request. The finish does not recompute it. */
  projectKey?: string;
  projectLabel?: string;
  /** UI locale for confirmation dialogs. */
  locale: PilotLocale;
  signal?: AbortSignal;
  onOutput?: (chunk: string) => void;
  onStart?: (cmd: string) => void;
  /** Expected test count for progress UI (outline rows included). */
  totalExpected?: number;
  /** Fired as stdout is parsed; includes per-test completion events. */
  onProgress?: (state: LiveProgressState, event?: TestCompletionEvent) => void;
  /** Pre-run binding gate mode (Guardian resolveStep). */
  bindingGate?: BindingGateMode;
  /** Discovery domains for binding gate scope. */
  domains?: DomainGroup[];
  /** Analyzer options (extended rules, locale). */
  analyzeOptions?: AnalyzeDotnetOutputOptions;
  /** Local invocation bag. Copied into the history entry at seal time. */
  timing?: InvocationTiming;
}

export interface RunServiceResult {
  exitCode: number | null;
  canceled: boolean;
  trxPath: string;
  summary?: UnifiedSummary;
  outputBuffer: string;
  historyEntry?: RunHistoryEntry;
  /** Loader decision for this finish. Absent when the run never reached the loader. */
  acceptance?: ResultAcceptance;
  /** Publication derived from the decision. Absent when nothing is recorded. */
  publication?: PublicationRecord;
  /** Set when a debug session was launched and results arrive on session end. */
  debugStarted?: boolean;
  /** Abort escalated to SIGKILL / forced settle (Output `(forced).`). */
  forced?: boolean;
}

export interface DebugSessionResult {
  summary?: UnifiedSummary;
  acceptance?: ResultAcceptance;
  publication?: PublicationRecord;
  trxPath: string;
  completionKind: RunCompletionKind;
  historyEntry?: RunHistoryEntry;
  filter?: string;
  targets: RunTarget[];
  stage: Stage;
  mode: ParallelismMode;
  projectDir: string;
}

export const BDD_PILOT_DEBUG_SESSION_NAME = "BDD Pilot Debug";

const HISTORY_MAX = 50;

interface InvocationFacts {
  startedAt: number;
  executionId: string;
  publication?: PublicationRecord;
  timing?: InvocationTiming;
}

interface PendingDebugSession {
  trxPath: string;
  req: RunRequest;
  filter?: string;
  controller: AbortController;
  /** Captured before `dotnet test`. Acceptance reads this, not `RunService.runStartedAt`. */
  startedAt: number;
  executionId: string;
  timing: InvocationTiming;
  rerunEpoch: number;
  runner: DotnetTestRunner;
}

export class RunService {
  private readonly _onHistory = new vscode.EventEmitter<RunHistoryEntry[]>();
  readonly onHistoryChanged = this._onHistory.event;

  /** Fires when the debug `dotnet test` process exits (TRX is written by then). */
  private readonly _onDebugEnded = new vscode.EventEmitter<void>();
  readonly onDebugEnded = this._onDebugEnded.event;

  private readonly _onCompleteRun = new vscode.EventEmitter<void>();
  readonly onRunCompleted = this._onCompleteRun.event;

  private history: RunHistoryEntry[] = [];
  /** Epoch of the invocation that may install the rerun slot. A late finish cannot write it. */
  private rerunEpoch = 0;
  private rerunSlot: RerunSlot = { status: "empty" };
  /** Project directory of the invocation that installed a ready slot. Used to re-read the runner. */
  private rerunProjectDir: string | undefined;
  private lastFailedRunSnapshot: LastRunSnapshot | undefined;
  private lastRunSnapshot: SessionRunSnapshot | undefined;
  private lastEffectiveCommand: EffectiveDotnetCommandSnapshot | undefined;
  private runStartedAt = 0;
  /** True after a finish that wrote no history entry. Cleared when a finish does. */
  private lastFinishUnrecorded = false;
  private pendingDebug: PendingDebugSession | undefined;
  private debugActive = false;

  constructor(loadPersisted?: () => RunHistoryEntry[]) {
    if (loadPersisted) {
      this.history = loadPersisted().map((entry) => sanitizePersistedTiming(entry));
    }
  }

  hasUnrecordedFinish(): boolean {
    return this.lastFinishUnrecorded;
  }

  getHistory(): RunHistoryEntry[] {
    return [...this.history];
  }

  /**
   * Revalidates the slot against the snapshot passed in. A previously enabled
   * action is not trusted: this is the same function the command calls.
   */
  decideSessionRerun(
    domains: DomainGroup[],
    activeProjectKey: string | undefined,
    mapping: FilterMappingConfig,
  ): RerunDecision {
    const runner = this.rerunProjectDir
      ? readTestRunner(this.rerunProjectDir, process.env)
      : "vstest";
    return decideStoredRerun({
      slot: this.rerunSlot,
      activeProjectKey,
      domains,
      runner,
      mapping,
    });
  }

  getLastFailedRunSnapshot(): LastRunSnapshot | undefined {
    return this.lastFailedRunSnapshot;
  }

  /**
   * Sets failure snapshot from TRX rehydrate (activate / Copy for AI lazy).
   * Caller must not invoke mid-run; does not clear live session data otherwise.
   */
  hydrateLastFailedRunSnapshot(snapshot: LastRunSnapshot): void {
    this.lastFailedRunSnapshot = snapshot;
  }

  getLastRunSnapshot(): SessionRunSnapshot | undefined {
    return this.lastRunSnapshot ? cloneSessionRunSnapshot(this.lastRunSnapshot) : undefined;
  }

  /** Last `dotnet test …` line from a session run/debug start (clipboard CF1). */
  getLastEffectiveDotnetCommand(): EffectiveDotnetCommandSnapshot | undefined {
    return this.lastEffectiveCommand ? { ...this.lastEffectiveCommand } : undefined;
  }

  private rememberEffectiveCommand(
    dotnetPath: string,
    args: string[],
    runKind: "run" | "debug",
  ): void {
    this.lastEffectiveCommand = {
      commandLine: formatEffectiveDotnetCommand({ dotnetPath, args }),
      updatedAt: Date.now(),
      runKind,
    };
  }

  setHistory(entries: RunHistoryEntry[]): void {
    this.history = entries;
    this._onHistory.fire(this.history);
  }

  isDebugActive(): boolean {
    return this.debugActive;
  }

  async runPreflight(req: RunRequest): Promise<RunPreflightResult> {
    const tracing = isTraceEnabled();
    const started = tracing ? performance.now() : 0;
    const operationId = tracing ? operationIdFrom(req.signal) : undefined;
    if (tracing) {
      trace("preflight.start", { operationId, debug: req.debug === true });
    }
    const report = (result: RunPreflightResult): RunPreflightResult => {
      if (tracing) {
        trace("preflight.finish", {
          operationId,
          proceed: result.proceed,
          reason: result.proceed ? undefined : result.reason,
          durationMs: Math.round(performance.now() - started),
        });
      }
      return result;
    };

    const stageGate = await this.checkStageConfirmation(req);
    if (stageGate === "denied") {
      return report({ proceed: false, reason: "prod-denied" });
    }
    if (stageGate === "declined") {
      return report({ proceed: false, reason: "stage-declined" });
    }

    const gate = await this.checkBindingGate(req);
    if (!gate.proceed) {
      return report({ proceed: false, reason: "gate-declined", unboundCount: gate.unboundCount });
    }

    return report({ proceed: true });
  }

  async run(req: RunRequest): Promise<RunServiceResult> {
    const preflight = await this.runPreflight(req);
    if (!preflight.proceed) {
      return { exitCode: null, canceled: true, trxPath: "", outputBuffer: "" };
    }
    return this.runExecution(req);
  }

  async runExecution(req: RunRequest): Promise<RunServiceResult> {
    const selection = this.selectionFor(req);
    this.warnIfApproximate(selection, req.locale);
    if (req.debug) {
      return this.runDebug(req, selection);
    }

    const executionId = createExecutionId();
    const rerunEpoch = this.claimRerunEpoch();
    const executed = await executeTestRun({
      selection,
      targets: req.targets,
      rawFilter: req.rawFilter,
      stage: req.stage,
      mode: req.mode,
      settings: req.settings,
      projectDir: req.projectDir,
      testTarget: req.testTarget,
      domains: req.domains,
      totalExpected: req.totalExpected,
      workspaceRoot: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
      executionId,
      signal: req.signal,
      onOutput: req.onOutput,
      onStart: req.onStart,
      onProgress: req.onProgress,
      onRunStarted: (startedAt) => {
        this.runStartedAt = startedAt;
      },
      onEffectiveCommand: (dotnetPath, args) => {
        this.rememberEffectiveCommand(dotnetPath, args, "run");
      },
      timing: req.timing,
    });

    const processResult = {
      exitCode: executed.exitCode,
      canceled: executed.canceled,
      trxPath: executed.trxPath,
    };
    const scenarios = sanitizeScenarioRecords(executed.matchedScenarios);
    const publication = buildPublication({
      acceptance: executed.acceptance,
      canceled: executed.canceled,
      liveCompleted: executed.liveState.completed,
    });
    const facts: InvocationFacts = {
      startedAt: executed.startedAt,
      executionId,
      publication,
      timing: executed.timing,
    };
    const historyEntry = executed.canceled
      ? this.recordCanceledHistory(
          req,
          executed.filter,
          executed.summary,
          executed.liveState,
          executed.absoluteTrxPath,
          scenarios,
          facts,
        )
      : this.recordHistory(
          req,
          executed.filter,
          executed.summary,
          executed.absoluteTrxPath,
          scenarios,
          facts,
        );
    this.lastFinishUnrecorded = !historyEntry;
    if (historyEntry) {
      this.history = trimHistory(this.history, HISTORY_MAX);
      this._onHistory.fire(this.history);
      this.traceHistory(req, historyEntry);
    }
    this.commitRerun(
      rerunEpoch,
      assessRerunFinish({
        canceled: executed.canceled,
        publication: publication?.publication,
        summary: executed.summary,
        observedFailed: executed.summary?.failed ?? executed.liveState.failed,
        projectKey: req.projectKey,
        runner: selection.runner,
        mapping: req.settings.filterMapping,
        rawFilter: req.rawFilter,
        executedFilter: executed.filter,
        mtpMode: selection.mtp.mode,
        targets: req.targets,
        domains: req.domains ?? [],
      }),
      req.projectDir,
    );
    if (!executed.canceled) {
      this.updateFailedRunSnapshot(
        req,
        executed.filter,
        processResult,
        executed.summary,
        executed.outputBuffer,
        historyEntry,
        facts,
      );
    }
    this.updateSessionRunSnapshot(
      req,
      executed.filter,
      processResult,
      executed.summary,
      executed.outputBuffer,
      historyEntry,
      facts,
      executed.liveState,
    );
    this.notifyRunCompleted();

    return {
      exitCode: executed.exitCode,
      canceled: executed.canceled,
      trxPath: executed.trxPath,
      summary: executed.summary,
      acceptance: executed.acceptance,
      publication,
      outputBuffer: executed.outputBuffer,
      historyEntry,
      forced: executed.forced,
    };
  }

  /** Called when the VS Code debug session launched by Pilot terminates. */
  finishDebugSession(): DebugSessionResult | undefined {
    const pending = this.pendingDebug;
    this.pendingDebug = undefined;
    this.debugActive = false;
    if (!pending) {
      return undefined;
    }

    const timing = pending.timing;
    beginResultRead(timing);
    const acceptance = loadRunResults(pending.req.projectDir, pending.trxPath, {
      mode: "run",
      startedAt: pending.startedAt,
    });
    const summary = acceptedSummary(acceptance);
    const publication = buildPublication({
      acceptance,
      canceled: pending.controller.signal.aborted,
      liveCompleted: 0,
    });
    const matchedScenarios =
      summary && summary.total > 0 ? this.buildScenarioRecords(pending.req, summary) : [];
    finishResultRead(timing);
    const facts: InvocationFacts = {
      startedAt: pending.startedAt,
      executionId: pending.executionId,
      publication,
      timing,
    };
    const completionKind = classifyRunCompletion({
      exitCode: summary && summary.total > 0 ? 0 : 1,
      canceled: pending.controller.signal.aborted,
      summary,
      outputBuffer: "",
    });

    let historyEntry: RunHistoryEntry | undefined;
    if (summary && summary.total > 0) {
      const absoluteTrxPath = toAbsoluteTrxPath(pending.trxPath);
      historyEntry = this.recordHistory(
        pending.req,
        pending.filter,
        summary,
        absoluteTrxPath,
        matchedScenarios,
        facts,
      );
      if (historyEntry) {
        this.history = trimHistory(this.history, HISTORY_MAX);
        this._onHistory.fire(this.history);
        this.traceHistory(pending.req, historyEntry);
      }
      this.updateFailedRunSnapshot(
        pending.req,
        pending.filter,
        { exitCode: 0, canceled: false, trxPath: pending.trxPath },
        summary,
        "",
        historyEntry,
        facts,
      );
      this.updateSessionRunSnapshot(
        pending.req,
        pending.filter,
        { exitCode: 0, canceled: false, trxPath: pending.trxPath },
        summary,
        "",
        historyEntry,
        facts,
      );
    }
    this.lastFinishUnrecorded = !historyEntry;
    this.commitRerun(
      pending.rerunEpoch,
      assessRerunFinish({
        canceled: pending.controller.signal.aborted,
        publication: publication?.publication,
        summary,
        projectKey: pending.req.projectKey,
        runner: pending.runner,
        mapping: pending.req.settings.filterMapping,
        rawFilter: pending.req.rawFilter,
        executedFilter: pending.filter,
        mtpMode: "legacy",
        targets: pending.req.targets,
        domains: pending.req.domains ?? [],
      }),
      pending.req.projectDir,
    );

    this.notifyRunCompleted();

    return {
      summary,
      acceptance,
      publication,
      trxPath: pending.trxPath,
      completionKind,
      historyEntry,
      filter: pending.filter,
      targets: pending.req.targets,
      stage: pending.req.stage,
      mode: pending.req.mode,
      projectDir: pending.req.projectDir,
    };
  }

  private buildDotnetRunRequest(
    req: RunRequest,
    filter: string | undefined,
    trxFileName: string,
    extraEnv?: Record<string, string>,
    selection?: SelectionStrategy,
  ): { dotnetReq: DotnetRunRequest; preCommandMessages: string[] } {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const effective = resolveEffectiveRunFlags({
      stage: req.stage,
      runConfiguration: req.settings.runConfiguration,
      runSettingsPath: req.settings.runSettingsPath,
      byStage: req.settings.runByStage ?? {},
    });
    const resolution = resolveRunSettingsPath(workspaceRoot, effective.runSettingsPath);
    const preCommandMessages: string[] = [];
    const drySummary = this.formatReqDrySummary(req, filter);
    if (drySummary) {
      preCommandMessages.push(t(req.locale, "log.preRunDry", { summary: drySummary }));
    }
    if (
      stageRunFlagsDifferFromGlobal(
        {
          runConfiguration: req.settings.runConfiguration,
          runSettingsPath: req.settings.runSettingsPath,
        },
        effective,
      )
    ) {
      preCommandMessages.push(formatStageRunFlagsAppliedMessage(effective));
    }
    if (resolution.missingPath) {
      preCommandMessages.push(formatRunSettingsMissingMessage(resolution.missingPath));
    }
    return {
      dotnetReq: buildDotnetTestRequest({
        settings: req.settings,
        stage: req.stage,
        mode: req.mode,
        projectDir: req.projectDir,
        testTarget: req.testTarget,
        filter,
        mtpFilterArgs: selection?.mtp.mode === "resolved" ? selection.mtp.args : undefined,
        trxFileName,
        extraEnv,
        workspaceRoot,
      }),
      preCommandMessages,
    };
  }

  private async runDebug(req: RunRequest, selection: SelectionStrategy): Promise<RunServiceResult> {
    const filter = selection.vstestFilter;
    if (this.debugActive) {
      if (isTraceEnabled()) {
        trace("debug.rejected", { reason: "debug-active", operationId: operationIdFrom(req.signal) });
      }
      return { exitCode: null, canceled: true, trxPath: "", outputBuffer: "" };
    }

    const loadedEnv = loadStageEnv(req.projectDir, req.stage);
    const runner = readTestRunner(req.projectDir, {
      ...process.env,
      ...loadedEnv.vars,
    });
    if (runner === "mtp") {
      const message = t(req.locale, "toast.debugMtpNoAttach");
      req.onOutput?.(`[bdd-pilot] ${message}\n`);
      void vscode.window.showWarningMessage(message);
      return { exitCode: null, canceled: false, trxPath: "", outputBuffer: message };
    }

    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      throw new Error("Open a workspace folder to debug tests.");
    }

    const executionId = createExecutionId();
    const trxFileName = createDebugTrxFileName(executionId);
    const trxPath = resolveTrxPath(req.projectDir, "TestResults", trxFileName);
    const startedAt = Date.now();
    const timing = copyInvocationTiming(req.timing);
    timing.bracketStart = performance.now();
    timing.processStatus = "not-applicable";
    this.runStartedAt = startedAt;

    const { dotnetReq } = this.buildDotnetRunRequest(
      req,
      filter,
      trxFileName,
      {
        ...loadedEnv.vars,
        ...DEBUG_HOST_ENV,
      },
      selection,
    );
    const argsOptions = { includeXUnitRunSettings: false };
    this.rememberEffectiveCommand(req.settings.dotnetPath, buildArgs(dotnetReq, argsOptions), "debug");

    const controller = new AbortController();
    if (isTraceEnabled()) {
      const controllerId = trackController(controller, {
        operationId: operationIdFrom(req.signal),
        role: "debug",
        parentControllerId: undefined,
      });
      trace("debug.lock.acquire", {
        operationId: operationIdFrom(req.signal),
        executionId,
        controllerId,
        source: "debug",
      });
    }
    const pending: PendingDebugSession = {
      trxPath,
      req,
      filter,
      controller,
      startedAt,
      executionId,
      timing,
      rerunEpoch: this.claimRerunEpoch(),
      runner: selection.runner,
    };
    this.pendingDebug = pending;
    this.debugActive = true;

    const attached = new Set<number>();
    let carry = "";
    const attach = async (pid: number): Promise<void> => {
      let started = false;
      try {
        started = await vscode.debug.startDebugging(
          folder,
          buildAttachDebugConfig(BDD_PILOT_DEBUG_SESSION_NAME, pid),
        );
      } catch {
        started = false;
      }
      if (!started && !controller.signal.aborted) {
        void vscode.window.showWarningMessage(t(req.locale, "toast.debugNoDebugger"));
        controller.abort();
      }
    };
    const onChunk = (chunk: string): void => {
      req.onOutput?.(sanitize(chunk));
      const scan = parseTesthostPids(chunk, carry);
      carry = scan.carry;
      for (const pid of scan.pids) {
        if (!attached.has(pid)) {
          attached.add(pid);
          void attach(pid);
        }
      }
    };

    const settle = (): void => {
      if (this.pendingDebug === pending) {
        this._onDebugEnded.fire();
      }
    };
    runDotnetTest(
      dotnetReq,
      {
        onStdout: onChunk,
        onStderr: (chunk) => req.onOutput?.(sanitize(chunk)),
        onStart: (cmd) => req.onOutput?.(`[bdd-pilot] ${sanitize(cmd)}\n`),
      },
      controller.signal,
      argsOptions,
    ).then(settle, (err: unknown) => {
      req.onOutput?.(`\n[bdd-pilot] Error: ${sanitize(String(err))}\n`);
      settle();
    });

    return {
      exitCode: null,
      canceled: false,
      trxPath,
      outputBuffer: "",
      debugStarted: true,
    };
  }

  /** Cancel while debugging: kill the `dotnet test` tree and detach Pilot sessions. */
  cancelDebug(): void {
    if (isTraceEnabled()) {
      trace("cancel.requested", {
        source: "debug",
        intent: "stopDebug",
        controllerId: this.pendingDebug
          ? trackController(this.pendingDebug.controller, { role: "debug" })
          : undefined,
      });
    }
    this.pendingDebug?.controller.abort();
    const session = vscode.debug.activeDebugSession;
    if (session?.name === BDD_PILOT_DEBUG_SESSION_NAME) {
      void vscode.debug.stopDebugging(session);
    }
  }

  private traceHistory(req: RunRequest, entry: RunHistoryEntry): void {
    if (!isTraceEnabled()) {
      return;
    }
    trace("history.updated", {
      operationId: operationIdFrom(req.signal),
      executionId: entry.id,
      status: entry.status,
      total: entry.total,
      passed: entry.passed,
      failed: entry.failed,
      skipped: entry.skipped,
      runKind: entry.runKind,
    });
  }

  private historyContextFields(
    req: RunRequest,
  ): Pick<RunHistoryEntry, "projectKey" | "projectLabel" | "origin"> {
    return {
      ...(req.projectKey ? { projectKey: req.projectKey } : {}),
      ...(req.projectLabel ? { projectLabel: req.projectLabel } : {}),
      ...(isExecutionOrigin(req.origin) ? { origin: req.origin } : {}),
    };
  }

  private recordHistory(
    req: RunRequest,
    filter: string | undefined,
    summary: UnifiedSummary | undefined,
    trxPath: string | undefined,
    scenarios: ScenarioRunRecord[],
    facts: InvocationFacts,
  ): RunHistoryEntry | undefined {
    if (!summary) {
      return undefined;
    }

    const clock = invocationClock();
    const entry: RunHistoryEntry = {
      id: facts.executionId,
      timestamp: clock.finishedAt,
      stage: req.stage,
      mode: req.mode,
      scopeLabel: formatRunTargetScopeLabels(req.targets).join(" | "),
      filter,
      passed: summary.passed,
      failed: summary.failed,
      skipped: summary.skipped,
      total: summary.total,
      ...optionalDuration(facts?.startedAt, clock.finishedAt),
      ...sealedTimingFields(facts.timing, clock.bracketEnd),
      scenarios,
      status: "completed",
      runKind: resolveRunKind({ debug: req.debug, runKind: req.runKind }),
      ...this.historyContextFields(req),
      trxPath,
      ...historyPublicationFields(facts.publication, facts.startedAt),
    };
    this.history.push(entry);
    return entry;
  }

  private recordCanceledHistory(
    req: RunRequest,
    filter: string | undefined,
    summary: UnifiedSummary | undefined,
    liveState: LiveProgressState,
    trxPath: string | undefined,
    scenarioRecords: ScenarioRunRecord[],
    facts: InvocationFacts,
  ): RunHistoryEntry | undefined {
    const hasSummary = !!summary && summary.total > 0;
    const hasLive = liveState.completed > 0;
    if (!hasSummary && !hasLive) {
      return undefined;
    }

    const scenarios = hasSummary ? scenarioRecords : [];
    const passed = hasSummary ? summary!.passed : liveState.passed;
    const failed = hasSummary ? summary!.failed : liveState.failed;
    const skipped = hasSummary ? summary!.skipped : liveState.skipped;
    const total = hasSummary ? summary!.total : liveState.completed;

    const clock = invocationClock();
    const entry: RunHistoryEntry = {
      id: facts.executionId,
      timestamp: clock.finishedAt,
      stage: req.stage,
      mode: req.mode,
      scopeLabel: formatRunTargetScopeLabels(req.targets).join(" | "),
      filter,
      passed,
      failed,
      skipped,
      total,
      ...optionalDuration(facts?.startedAt, clock.finishedAt),
      ...sealedTimingFields(facts.timing, clock.bracketEnd),
      scenarios,
      status: "canceled",
      runKind: resolveRunKind({ debug: req.debug, runKind: req.runKind }),
      ...this.historyContextFields(req),
      trxPath,
      ...historyPublicationFields(facts.publication, facts.startedAt),
    };
    this.history.push(entry);
    return entry;
  }

  private buildScenarioRecords(req: RunRequest, summary: UnifiedSummary): ScenarioRunRecord[] {
    return sanitizeScenarioRecords(
      matchScenarioRecords(req.targets, summary, req.domains ?? []),
    );
  }

  private claimRerunEpoch(): number {
    this.rerunEpoch += 1;
    return this.rerunEpoch;
  }

  private commitRerun(epoch: number, install: RerunInstall, projectDir: string): void {
    if (epoch !== this.rerunEpoch) {
      return;
    }
    if (install.action === "keep") {
      return;
    }
    this.rerunSlot = install.slot;
    this.rerunProjectDir = install.slot.status === "ready" ? projectDir : undefined;
  }

  buildFailureMessage(projectDir: string, errorMessage?: string): vscode.TestMessage {
    const evidence = findRecentEvidence(projectDir, evidenceNotBefore(this.runStartedAt));
    const parts: string[] = [];
    if (errorMessage) {
      parts.push(sanitize(errorMessage));
    }
    if (evidence.length > 0) {
      parts.push("\n--- Evidence (recent) ---");
      for (const e of evidence) {
        parts.push(`• ${e.kind}: ${e.label}`);
      }
    }

    const msg = new vscode.TestMessage(parts.join("\n"));
    const primary = evidence.find((e) => e.kind === "screenshot" || e.kind === "trace");
    if (primary) {
      msg.location = new vscode.Location(
        vscode.Uri.file(primary.absolutePath),
        new vscode.Position(0, 0),
      );
    }
    return msg;
  }

  private updateFailedRunSnapshot(
    req: RunRequest,
    filter: string | undefined,
    result: { exitCode: number | null; canceled: boolean; trxPath: string },
    summary: UnifiedSummary | undefined,
    outputBuffer: string,
    historyEntry?: RunHistoryEntry,
    facts?: InvocationFacts,
  ): void {
    if (result.canceled || !summary) {
      return;
    }
    if (result.exitCode === 0 && summary.failed === 0) {
      this.lastFailedRunSnapshot = undefined;
      try {
        clearLastFailureArtifact(req.projectDir);
      } catch {
        // P3.8 — artifact cleanup must not fail the run
      }
      return;
    }

    const failedScenarios =
      historyEntry?.scenarios
        .filter((s) => s.outcome === "failed")
        .map((s) => ({
          featurePath: s.featurePath,
          scenarioName: s.scenarioName,
          errorMessage: s.errorMessage,
        })) ?? [];

    const evidence = findRecentEvidence(req.projectDir, evidenceNotBefore(facts?.startedAt)).map((e) => ({
      kind: e.kind,
      path: e.absolutePath,
    }));

    this.lastFailedRunSnapshot = {
      timestamp: Date.now(),
      stage: req.stage,
      mode: req.mode,
      filter,
      scopeLabels: formatRunTargetScopeLabels(req.targets),
      projectDir: req.projectDir,
      testTarget: req.testTarget,
      exitCode: result.exitCode,
      projectKey: req.projectKey,
      summary: {
        passed: summary.passed,
        failed: summary.failed,
        skipped: summary.skipped,
        total: summary.total,
        source: summary.source,
      },
      outputForAnalysis: outputBuffer,
      failedScenarios,
      evidence,
      trxPath: result.trxPath
        ? path.relative(req.projectDir, result.trxPath).split(path.sep).join("/")
        : undefined,
      trxSummary: {
        total: summary.total,
        passed: summary.passed,
        failed: summary.failed,
        skipped: summary.skipped,
        results: summary.results,
      },
    };

    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const artifactResult = writeLastFailureArtifact({
      snapshot: this.lastFailedRunSnapshot,
      workspaceRoot,
    });
    if (!artifactResult.written && artifactResult.error) {
      console.warn(`[bdd-pilot] last failure artifact: ${artifactResult.error}`);
    }
  }

  private updateSessionRunSnapshot(
    req: RunRequest,
    filter: string | undefined,
    result: { exitCode: number | null; canceled: boolean; trxPath: string },
    summary: UnifiedSummary | undefined,
    outputBuffer: string,
    historyEntry?: RunHistoryEntry,
    facts?: InvocationFacts,
    liveState?: LiveProgressState,
  ): void {
    if (result.canceled) {
      const hasSummary = !!summary && summary.total > 0;
      const hasLive = (liveState?.completed ?? 0) > 0;
      if (!hasSummary && !hasLive) {
        return;
      }
    } else if (!summary) {
      return;
    }

    const runSummary = summary
      ? {
          passed: summary.passed,
          failed: summary.failed,
          skipped: summary.skipped,
          total: summary.total,
          source: summary.source,
        }
      : {
          passed: liveState!.passed,
          failed: liveState!.failed,
          skipped: liveState!.skipped,
          total: liveState!.completed,
        };

    const failedScenarios =
      historyEntry?.scenarios
        .filter((s) => s.outcome === "failed")
        .map((s) => ({
          featurePath: s.featurePath,
          scenarioName: s.scenarioName,
          errorMessage: s.errorMessage,
        })) ?? [];

    const evidence = findRecentEvidence(req.projectDir, evidenceNotBefore(facts?.startedAt)).map((e) => ({
      kind: e.kind,
      path: e.absolutePath,
    }));

    this.lastRunSnapshot = buildSessionRunSnapshot({
      timestamp: Date.now(),
      stage: req.stage,
      mode: req.mode,
      filter,
      scopeLabels: formatRunTargetScopeLabels(req.targets),
      projectDir: req.projectDir,
      testTarget: req.testTarget,
      exitCode: result.exitCode,
      status: result.canceled ? "canceled" : "completed",
      executionId: facts?.executionId,
      projectKey: req.projectKey,
      projectLabel: req.projectLabel,
      summary: runSummary,
      failedScenarios,
      evidence,
      trxPath: toAbsoluteTrxPath(result.trxPath),
      publication: facts?.publication?.publication,
      outputBuffer,
      analyzeOptions: {
        ...req.analyzeOptions,
        trxSummary: summary
          ? {
              total: summary.total,
              passed: summary.passed,
              failed: summary.failed,
              skipped: summary.skipped,
              results: summary.results,
            }
          : req.analyzeOptions?.trxSummary,
      },
    });
  }

  private notifyRunCompleted(): void {
    this._onCompleteRun.fire();
  }

  private async checkStageConfirmation(
    req: RunRequest,
  ): Promise<"proceed" | "declined" | "denied"> {
    const decision = evaluateRun(req.stage, req.settings.requireConfirmationForStages, {
      allowProductionRuns: req.settings.allowProductionRuns,
    });
    if (decision.denied) {
      const message = formatRunNotStartedNotice(req.locale, { reason: "prod-denied" });
      warnWithTerminalAction(message, t(req.locale, "action.showOutput"));
      return "denied";
    }
    if (!decision.requiresConfirmation || !decision.messageKey) {
      return "proceed";
    }

    const message = t(req.locale, decision.messageKey, { stage: req.stage });
    const primaryAction = req.debug
      ? t(req.locale, "action.debug")
      : t(req.locale, "action.run");
    const detail = this.formatReqDrySummary(req, this.resolveDotnetFilter(req));
    const choice = await vscode.window.showWarningMessage(
      message,
      detail ? { modal: true, detail } : { modal: true },
      primaryAction,
    );
    return choice === primaryAction ? "proceed" : "declined";
  }

  private selectionFor(req: RunRequest): SelectionStrategy {
    return resolveInvocationSelection({
      rawFilter: req.rawFilter,
      targets: req.targets,
      domains: req.domains ?? [],
      mapping: req.settings.filterMapping,
      runner: readTestRunner(req.projectDir, process.env),
      facts: readProjectSelectionFacts(req.testTarget, req.projectDir),
      projectDir: req.projectDir,
    });
  }

  private warnIfApproximate(strategy: SelectionStrategy, locale: PilotLocale): void {
    if (!shouldWarnApproximateSelection(strategy)) {
      return;
    }
    void vscode.window.showInformationMessage(t(locale, "toast.selectionApproximate"));
  }

  private resolveDotnetFilter(req: RunRequest): string | undefined {
    return this.selectionFor(req).vstestFilter;
  }

  private formatReqDrySummary(req: RunRequest, filter: string | undefined): string | undefined {
    return formatPreRunDrySummary(req.locale, {
      estimatedCount: req.totalExpected,
      filter,
      scopeLabel: req.rawFilter?.trim()
        ? undefined
        : formatRunTargetScopeLabels(
            req.targets.length > 0 ? req.targets : [{ kind: "all" }],
          ).join(" | "),
    });
  }

  private async checkBindingGate(
    req: RunRequest,
  ): Promise<{ proceed: true } | { proceed: false; unboundCount: number }> {
    const tracing = isTraceEnabled();
    const started = tracing ? performance.now() : 0;
    const operationId = tracing ? operationIdFrom(req.signal) : undefined;
    if (tracing) {
      trace("bindingGate.start", { operationId, mode: req.bindingGate ?? "off" });
    }
    const report = (
      result: { proceed: true } | { proceed: false; unboundCount: number },
    ): { proceed: true } | { proceed: false; unboundCount: number } => {
      if (tracing) {
        trace("bindingGate.finish", {
          operationId,
          proceed: result.proceed,
          unboundCount: "unboundCount" in result ? result.unboundCount : 0,
          durationMs: Math.round(performance.now() - started),
        });
      }
      return result;
    };

    const mode: BindingGateMode = req.bindingGate ?? "off";
    if (mode === "off") {
      return report({ proceed: true });
    }

    const locations = collectStepsForRunScope(req.targets, req.domains ?? [], req.rawFilter);
    if (locations.length === 0) {
      return report({ proceed: true });
    }

    const guardian = await tryGetGuardianResolveStep();
    if (guardian.kind === "skip") {
      this.logBindingGateSkipped(req, guardian.reason);
      return report({ proceed: true });
    }

    const { unboundIssues, ambiguousIssues } = evaluateBindingGate(
      locations,
      guardian.resolveStep,
    );

    if (shouldLogAmbiguousIssues(ambiguousIssues)) {
      this.logAmbiguousBindingIssues(req, ambiguousIssues);
      if (unboundIssues.length === 0) {
        req.onOutput?.(`${t(req.locale, "bindingGate.ambiguousContinue")}\n`);
      }
    }

    if (!shouldPromptForUnboundIssues(unboundIssues)) {
      return report({ proceed: true });
    }

    const ux = resolveBindingGateUx(mode, unboundIssues, ambiguousIssues);
    const promptKind = resolveUnboundPromptKind(ux);
    if (!promptKind) {
      return report({ proceed: true });
    }

    req.onOutput?.(`\n${formatBindingGateUnboundTerminal(req.locale, unboundIssues)}\n`);
    const declined = { proceed: false as const, unboundCount: unboundIssues.length };
    if (promptKind === "warn-non-modal") {
      const message = formatBindingGateUnboundPrompt(req.locale, unboundIssues, "warn");
      const runAnyway = t(req.locale, "bindingGate.runAnyway");
      const cancel = t(req.locale, "bindingGate.cancel");
      const choice = await vscode.window.showWarningMessage(
        message,
        { modal: false },
        runAnyway,
        cancel,
      );
      return report(choice === runAnyway ? { proceed: true } : declined);
    }

    const message = formatBindingGateUnboundPrompt(req.locale, unboundIssues, "block");
    const ok = t(req.locale, "bindingGate.ok");
    await vscode.window.showWarningMessage(message, { modal: true }, ok);
    return report(declined);
  }

  private logAmbiguousBindingIssues(req: RunRequest, ambiguousIssues: BindingGateIssue[]): void {
    const header = t(req.locale, "bindingGate.outputHeader");
    const body = formatBindingGateAmbiguousOutput(req.locale, ambiguousIssues);
    req.onOutput?.(`\n${header}\n${body}\n`);
  }

  private logBindingGateSkipped(req: RunRequest, reason: GuardianSkipReason): void {
    const reasonText = t(req.locale, `bindingGate.skipReason.${reason}`);
    const line = t(req.locale, "bindingGate.skipped", { reason: reasonText });
    req.onOutput?.(`\n[bdd-pilot] ${line}\n`);
  }
}

/** History and failure snapshots are persisted or re-read later. Keep parser text raw until this copy. */
function sanitizeStoredError(message: string | undefined): string | undefined {
  if (message === undefined) {
    return undefined;
  }
  return sanitize(message);
}

function sanitizeScenarioRecords(records: ScenarioRunRecord[]): ScenarioRunRecord[] {
  return records.map((record) => ({
    ...record,
    errorMessage: sanitizeStoredError(record.errorMessage),
  }));
}

function toAbsoluteTrxPath(trxPath: string | undefined): string | undefined {
  if (!trxPath) {
    return undefined;
  }
  return path.isAbsolute(trxPath) ? trxPath : path.resolve(trxPath);
}

function invocationClock(): { finishedAt: number; bracketEnd: number } {
  return { finishedAt: Date.now(), bracketEnd: performance.now() };
}

function sealedTimingFields(
  timing: InvocationTiming | undefined,
  bracketEnd: number,
): Pick<RunHistoryEntry, "intervals" | "unattributedMs"> {
  if (!timing) {
    return {};
  }
  const sealed = sealObservedTiming(timing, bracketEnd);
  return {
    ...(sealed.intervals ? { intervals: sealed.intervals } : {}),
    ...(sealed.unattributedMs !== undefined ? { unattributedMs: sealed.unattributedMs } : {}),
  };
}

function optionalDuration(startedAt: number | undefined, finishedAt: number): { durationMs?: number } {
  const durationMs = durationFromInvocation(finishedAt, startedAt);
  return durationMs === undefined ? {} : { durationMs };
}
