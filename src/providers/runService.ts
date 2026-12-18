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
import { AnalyzeDotnetOutputOptions, Diagnostic, analyzeDotnetOutput } from "../core/diagnostics/analyzer";
import { loadStageEnv } from "../core/config/envFile";
import { ParallelismMode, RunnerSettings, Stage } from "../core/config/types";
import { PilotLocale, t } from "../core/i18n";
import { DomainGroup } from "../core/gherkin/model";
import { findRecentEvidence } from "../core/results/evidence";
import { ResultAcceptance } from "../core/results/resultAcceptance";
import {
  admitExecution,
  attachInvocationClock,
  projectFailure,
  projectSession,
  sealExecution,
  toHistoryEntry,
  type OpenExecutionContext,
  type SealedExecutionRecord,
} from "../core/results/executionRecord";
import {
  buildPublication,
  evidenceNotBefore,
  PublicationRecord,
} from "../core/results/resultEvidence";
import {
  beginResultRead,
  copyInvocationTiming,
  finishResultRead,
  type InvocationTiming,
  sanitizePersistedTiming,
} from "../core/results/observedTiming";
import { acceptedSummary, loadRunResults, UnifiedSummary } from "../core/results/resultLoader";
import { createExecutionId, isExecutionId } from "../core/runner/executionIdentity";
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
import { AdmittedPreparation } from "../core/project/projectSnapshot";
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
import { buildDotnetTestRequest, executeTestRun } from "../core/runner/executeTestRun";
import { captureSourceRevision, partialReconciliation, reconcileLoadedRun } from "../core/results/reconcileExecution";
import { ReconciliationReport } from "../core/results/reconciliation";
import { persistReconciliation, residueDetail, residueHasLimits, residueReasonCounts } from "../core/results/reconciliationPersist";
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
  RUN_HISTORY_LIMIT,
  trimHistory,
} from "../core/results/runHistory";
import {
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
  /** Admission id of the run that produced this rerun, when that id is still known. */
  priorExecutionId?: string;
  /** Wall clock of this invocation, taken before spawn. Not a service-wide field. */
  onRunStarted?: (startedAt: number) => void;
  /** Admitted before spawn. Selection and reconciliation reuse it and do not evaluate again. */
  admitted?: AdmittedPreparation;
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
  /** Acceptance clock of this invocation. Absent when the run never reached spawn. */
  startedAt?: number;
  /** The reconciliation painted by this finish. Absent when nothing was accepted. */
  reconciliation?: ReconciliationReport;
}

export interface DebugSessionResult {
  summary?: UnifiedSummary;
  acceptance?: ResultAcceptance;
  publication?: PublicationRecord;
  trxPath: string;
  completionKind: RunCompletionKind;
  historyEntry?: RunHistoryEntry;
  reconciliation?: ReconciliationReport;
  filter?: string;
  targets: RunTarget[];
  stage: Stage;
  mode: ParallelismMode;
  projectDir: string;
}

export const BDD_PILOT_DEBUG_SESSION_NAME = "BDD Pilot Debug";

interface PendingDebugSession {
  context: OpenExecutionContext;
  req: RunRequest;
  controller: AbortController;
  timing: InvocationTiming;
  rerunEpoch: number;
  runner: DotnetTestRunner;
  sourceAtStart: ReturnType<typeof captureSourceRevision>;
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

  /** Admission id of the run that installed the current ready slot. Absent when the slot has none. */
  sourceExecutionIdForSessionRerun(): string | undefined {
    if (this.rerunSlot.status !== "ready") {
      return undefined;
    }
    const source = this.rerunSlot.record.sourceExecutionId;
    return source && isExecutionId(source) ? source : undefined;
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
    const context = this.openContext(req, selection, executionId);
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
      admitted: req.admitted,
      onOutput: req.onOutput,
      onStart: req.onStart,
      onProgress: req.onProgress,
      onInvocationPrepared: ({ startedAt, sent }) => {
        attachInvocationClock(context, startedAt, sent);
        req.onRunStarted?.(startedAt);
      },
      onEffectiveCommand: (dotnetPath, args) => {
        this.rememberEffectiveCommand(dotnetPath, args, "run");
      },
      timing: req.timing,
    });

    const finished = this.observeFinish({
      context,
      req,
      rerunEpoch,
      exitCode: executed.exitCode,
      canceled: executed.canceled,
      rerunCanceled: executed.canceled,
      summary: executed.summary,
      live: executed.liveState,
      scenarios: executed.matchedScenarios,
      reconciliation: executed.reconciliation,
      outputBuffer: executed.outputBuffer,
      timing: executed.timing,
      acceptance: executed.acceptance,
      runner: selection.runner,
      executedFilter: executed.filter,
    });
    this.notifyRunCompleted();

    return {
      exitCode: executed.exitCode,
      canceled: executed.canceled,
      trxPath: executed.trxPath,
      summary: executed.summary,
      acceptance: executed.acceptance,
      publication: finished.publication,
      outputBuffer: executed.outputBuffer,
      historyEntry: finished.historyEntry,
      reconciliation: executed.reconciliation,
      forced: executed.forced,
      startedAt: context.startedAt,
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
    const trxPath = pending.context.sent?.trxPath ?? "";
    beginResultRead(timing);
    const acceptance = loadRunResults(pending.req.projectDir, trxPath, {
      mode: "run",
      startedAt: pending.context.startedAt,
      targetPath: pending.req.admitted?.targetPath,
    });
    const summary = acceptedSummary(acceptance);
    finishResultRead(timing);
    const reconciled =
      summary && summary.total > 0
        ? reconcileLoadedRun({
            targets: pending.req.targets,
            domains: pending.req.domains ?? [],
            summary,
            acceptance,
            projectDir: pending.req.projectDir,
            testTarget: pending.req.testTarget,
            mapping: pending.req.settings.filterMapping,
            canceled: false,
            sourceAtStart: pending.sourceAtStart,
            ...(pending.req.admitted
              ? { admitted: { facts: pending.req.admitted.facts, catalog: pending.req.admitted.catalog } }
              : {}),
          })
        : undefined;
    const finished = this.observeFinish({
      context: pending.context,
      req: pending.req,
      rerunEpoch: pending.rerunEpoch,
      exitCode: summary && summary.total > 0 ? 0 : 1,
      canceled: false,
      rerunCanceled: pending.controller.signal.aborted,
      summary,
      scenarios: reconciled?.scenarios ?? [],
      reconciliation: reconciled?.report,
      outputBuffer: "",
      timing,
      acceptance,
      runner: pending.runner,
      executedFilter: pending.context.sent?.vstestFilter,
    });
    const completionKind = classifyRunCompletion({
      exitCode: summary && summary.total > 0 ? 0 : 1,
      canceled: pending.controller.signal.aborted,
      summary,
      outputBuffer: "",
    });
    this.notifyRunCompleted();

    return {
      summary,
      acceptance,
      publication: finished.publication,
      trxPath,
      completionKind,
      historyEntry: finished.historyEntry,
      reconciliation: reconciled?.report,
      filter: pending.context.sent?.vstestFilter,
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
    const context = this.openContext(req, selection, executionId);
    const trxFileName = createDebugTrxFileName(executionId);
    const trxPath = path.resolve(resolveTrxPath(req.projectDir, "TestResults", trxFileName));
    const startedAt = Date.now();
    const timing = copyInvocationTiming(req.timing);
    timing.bracketStart = performance.now();
    timing.processStatus = "not-applicable";
    attachInvocationClock(context, startedAt, {
      ...(selection.vstestFilter !== undefined ? { vstestFilter: selection.vstestFilter } : {}),
      mtp:
        selection.mtp.mode === "resolved"
          ? { mode: "resolved", args: selection.mtp.args.slice() }
          : { mode: "legacy" },
      trxPath,
    });
    req.onRunStarted?.(startedAt);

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
    // The Test Explorer token aborts req.signal. Forward that abort to this
    // controller only, and drop the listener when the process settles.
    const requestSignal = req.signal;
    const onRequestAbort = (): void => {
      controller.abort();
    };
    if (requestSignal?.aborted) {
      controller.abort();
    } else if (requestSignal) {
      requestSignal.addEventListener("abort", onRequestAbort);
    }
    const detachRequestAbort = (): void => {
      requestSignal?.removeEventListener("abort", onRequestAbort);
    };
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
      context,
      req,
      controller,
      timing,
      rerunEpoch: this.claimRerunEpoch(),
      runner: selection.runner,
      sourceAtStart: captureSourceRevision(req.domains ?? []),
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
      detachRequestAbort();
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
      startedAt,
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

  private openContext(
    req: RunRequest,
    selection: SelectionStrategy,
    executionId: string,
  ): OpenExecutionContext {
    return admitExecution({
      executionId,
      ...(req.projectKey ? { projectKey: req.projectKey } : {}),
      ...(req.projectLabel ? { projectLabel: req.projectLabel } : {}),
      ...(req.priorExecutionId && isExecutionId(req.priorExecutionId)
        ? { priorExecutionId: req.priorExecutionId }
        : {}),
      requested: {
        ...(isExecutionOrigin(req.origin) ? { origin: req.origin } : {}),
        runKind: resolveRunKind({ debug: req.debug, runKind: req.runKind }),
        stage: req.stage,
        mode: req.mode,
        scopeLabels: formatRunTargetScopeLabels(req.targets),
        targets: req.targets,
        rawFilter: req.rawFilter,
      },
      resolved: selection,
    });
  }

  private observeFinish(input: {
    context: OpenExecutionContext;
    req: RunRequest;
    rerunEpoch: number;
    exitCode: number | null;
    canceled: boolean;
    rerunCanceled: boolean;
    summary?: UnifiedSummary;
    live?: LiveProgressState;
    scenarios: ScenarioRunRecord[];
    reconciliation?: ReconciliationReport;
    outputBuffer: string;
    timing?: InvocationTiming;
    acceptance: import("../core/results/resultAcceptance").ResultAcceptance;
    runner: DotnetTestRunner;
    executedFilter?: string;
  }): { historyEntry?: RunHistoryEntry; publication?: PublicationRecord } {
    const finishedAt = Date.now();
    const bracketEnd = performance.now();
    const publication = buildPublication({
      acceptance: input.acceptance,
      canceled: input.canceled,
      liveCompleted: input.live?.completed ?? 0,
    });
    const trxSummary = input.summary
      ? {
          total: input.summary.total,
          passed: input.summary.passed,
          failed: input.summary.failed,
          skipped: input.summary.skipped,
          results: input.summary.results,
        }
      : undefined;
    const analyzed = analyzeDotnetOutput(input.outputBuffer, {
      ...input.req.analyzeOptions,
      trxSummary,
    }).map((diagnostic) => ({
      ...diagnostic,
      title: sanitize(diagnostic.title),
      detail: diagnostic.detail ? sanitize(diagnostic.detail) : undefined,
    }));
    const report =
      input.reconciliation ??
      (publication?.publication === "partial-live"
        ? partialReconciliation({
            canceled: input.canceled,
            counts: {
              passed: input.live?.passed ?? 0,
              failed: input.live?.failed ?? 0,
              skipped: input.live?.skipped ?? 0,
              total: input.live?.completed ?? 0,
            },
          })
        : undefined);
    const persisted = report ? persistReconciliation(report) : undefined;
    if (persisted && residueHasLimits(persisted.residueCounts)) {
      analyzed.push({
        code: "reconciliation-residue",
        severity: "info",
        title: "Attribution is limited",
        detail: residueDetail(persisted.residueCounts, persisted.residueTruncated, residueReasonCounts(persisted.residue)),
        hint: "Counts stay on the run. Names that could not be verified are omitted.",
      });
    }
    const seal = sealExecution(input.context, {
      finishedAt,
      exitCode: input.exitCode,
      canceled: input.canceled,
      summary: input.summary,
      live: input.live,
      scenarios: input.scenarios,
      ...(persisted ? { reconciliation: persisted } : {}),
      diagnostics: analyzed.map(({ code, severity, title, detail }) => ({
        code,
        severity,
        title,
        ...(detail !== undefined ? { detail } : {}),
      })),
      timing: input.timing,
      bracketEnd,
      publication,
      acceptance: input.acceptance,
    });
    this.lastFinishUnrecorded = seal.kind === "unrecorded";
    let historyEntry: RunHistoryEntry | undefined;
    if (seal.kind === "recorded") {
      historyEntry = toHistoryEntry(seal.record);
      this.history.push(historyEntry);
      this.history = trimHistory(this.history, RUN_HISTORY_LIMIT);
      this._onHistory.fire(this.history);
      this.traceHistory(input.req, historyEntry);
      this.projectRecorded(seal.record, input.req, {
        exitCode: input.exitCode,
        canceled: input.canceled,
        outputBuffer: input.outputBuffer,
        diagnostics: analyzed,
        trxSummary,
      });
    }
    const sentMode = input.context.sent?.mtp.mode ?? "legacy";
    this.commitRerun(
      input.rerunEpoch,
      assessRerunFinish({
        canceled: input.rerunCanceled,
        publication: publication?.publication,
        summary: input.summary,
        observedFailed: input.summary?.failed ?? input.live?.failed,
        projectKey: input.req.projectKey,
        runner: input.runner,
        mapping: input.req.settings.filterMapping,
        rawFilter: input.req.rawFilter,
        executedFilter: input.executedFilter,
        mtpMode: sentMode,
        targets: input.req.targets,
        domains: input.req.domains ?? [],
        report,
      }),
      input.req.projectDir,
      seal.kind === "recorded" ? seal.record.executionId : undefined,
    );
    return {
      historyEntry,
      publication: seal.kind === "recorded" ? seal.record.published : undefined,
    };
  }

  private projectRecorded(
    record: SealedExecutionRecord,
    req: RunRequest,
    extras: {
      exitCode: number | null;
      canceled: boolean;
      outputBuffer: string;
      diagnostics: Diagnostic[];
      trxSummary?: import("../core/diagnostics/aiFailureContext").LastRunSnapshot["trxSummary"];
    },
  ): void {
    const evidence = findRecentEvidence(req.projectDir, evidenceNotBefore(record.observed.startedAt)).map(
      (item) => ({
        kind: item.kind,
        path: item.absolutePath,
      }),
    );
    this.lastRunSnapshot = projectSession(record, {
      projectDir: req.projectDir,
      testTarget: req.testTarget,
      exitCode: extras.exitCode,
      evidence,
      diagnostics: extras.diagnostics,
    });
    if (extras.canceled) {
      return;
    }
    if (extras.exitCode === 0 && record.observed.counts.failed === 0) {
      this.lastFailedRunSnapshot = undefined;
      try {
        clearLastFailureArtifact(req.projectDir);
      } catch {
        // artifact cleanup must not fail the run
      }
      return;
    }
    this.lastFailedRunSnapshot = projectFailure(record, {
      projectDir: req.projectDir,
      testTarget: req.testTarget,
      exitCode: extras.exitCode,
      outputForAnalysis: extras.outputBuffer,
      evidence,
      trxSummary: extras.trxSummary,
    });
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const artifactResult = writeLastFailureArtifact({
      snapshot: this.lastFailedRunSnapshot,
      workspaceRoot,
    });
    if (!artifactResult.written && artifactResult.error) {
      console.warn(`[bdd-pilot] last failure artifact: ${artifactResult.error}`);
    }
  }

  private claimRerunEpoch(): number {
    this.rerunEpoch += 1;
    return this.rerunEpoch;
  }

  private commitRerun(
    epoch: number,
    install: RerunInstall,
    projectDir: string,
    sourceExecutionId?: string,
  ): void {
    if (epoch !== this.rerunEpoch) {
      return;
    }
    if (install.action === "keep") {
      return;
    }
    if (install.slot.status === "ready" && sourceExecutionId && isExecutionId(sourceExecutionId)) {
      this.rerunSlot = {
        status: "ready",
        record: { ...install.slot.record, sourceExecutionId },
      };
    } else {
      this.rerunSlot = install.slot;
    }
    this.rerunProjectDir = install.slot.status === "ready" ? projectDir : undefined;
  }

  buildFailureMessage(projectDir: string, errorMessage?: string, startedAt?: number): vscode.TestMessage {
    const evidence = findRecentEvidence(projectDir, evidenceNotBefore(startedAt));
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
      facts: req.admitted?.facts ?? readProjectSelectionFacts(req.testTarget, req.projectDir),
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

