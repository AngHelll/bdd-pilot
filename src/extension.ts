import * as vscode from "vscode";
import { buildDashboardActionsViewModel } from "./core/results/dashboardActions";
import { RunNotStartedNotice } from "./core/bindings/runPreflight";
import { buildPilotSummaryViewModel, PilotSummaryViewModel } from "./core/results/pilotSummaryViewModel";
import { getLastMappingReport } from "./core/results/lastMappingReport";
import { TREE_SEARCH_WORKSPACE_KEY } from "./core/gherkin/treeSearch";
import { resolveFirstStoreFailureSnippet } from "./core/results/storeFailureFeedback";
import { summarizeOutcomeStore } from "./core/results/outcomeStoreSummary";
import { RehydrateNotice } from "./core/results/rehydrateNotice";
import { RunHistoryEntry } from "./core/results/runHistory";
import { createPilotRunApi, PilotRunApiV1 } from "./api";
import { RunTarget } from "./core/runner/runTarget";
import { formatProgressCount, LiveProgressState } from "./core/runner/liveProgress";
import { pickPrimaryDiagnostic } from "./core/diagnostics/primaryDiagnostic";
import { resolveDashboardPrimaryDiagnostic } from "./core/results/dashboardDiagnostic";
import { PostRunFeedbackRequest } from "./core/feedback/postRunFeedback";
import { UnifiedSummary } from "./core/results/resultLoader";
import { formatNoEvidenceLine, storeEvidenceFromPublication } from "./core/results/resultEvidence";
import { writeRunTerminal } from "./activation/runTerminal";
import { ParallelismMode, Stage } from "./core/config/types";
import { resolveStageEnvFileStatus } from "./core/config/envFile";
import {
  formatEffectiveRunFlagsParts,
  resolveEffectiveRunFlags,
} from "./core/runner/stageRunFlags";
import { formatDiagnosticRunFlagsParts } from "./core/runner/runDiagnosticFlags";
import { listDotnetTestsWithBudget } from "./core/runner/listTests";
import { readTestRunner } from "./core/runner/testRunner";
import { DISCOVER_LIST_TIMEOUT_MS } from "./core/runner/discoverTime";
import {
  FEATURE_ENRICH_DEBOUNCE_MS,
  activateEnrichDelayMs,
} from "./core/runner/activateEnrich";
import { createFeatureFileSync, theoryDiscoveryKeys } from "./core/gherkin/featureFileSync";
import { createBuildOutputWatch } from "./activation/buildOutputWatch";
import { registerFeatureCodeLens } from "./providers/codeLensProvider";
import { identityForExecutedTarget } from "./activation/projectIdentity";
import { latestKeyedEntry } from "./core/results/historyContext";
import { DashboardContext, DashboardPanel } from "./providers/dashboardPanel";
import { LocaleService } from "./providers/localeService";
import { ProfileStore } from "./providers/profileStore";
import { RunService } from "./providers/runService";
import { StatusBar } from "./providers/statusBar";
import { TestTreeProvider, readTreeGroupBy } from "./providers/testTreeProvider";
import { OutcomeStore } from "./providers/outcomeStore";
import { createManagedController } from "./providers/testController";
import { createDashboardCommands } from "./activation/dashboardCommands";
import {
  readAiSettings,
  readAnalyzeOptions,
  readBindingGate,
  readSettings,
  readStatusBarDisplay,
  readStoredMode,
  readStoredStage,
} from "./activation/extensionSettings";
import { createCopyFailureContextForAi, createCopyEffectiveDotnetCommand, createCopyMatchingDebugPack, createPostRunHandlers } from "./activation/postRun";
import { createProjectHub } from "./activation/projectHub";
import { registerExtensionCommands } from "./activation/registerCommands";
import { createRehydrateHandlers } from "./activation/rehydrate";
import { createRunExecutor } from "./activation/runExecution";
import { registerMcpServerProvider } from "./activation/mcpServerProvider";
import { HISTORY_KEY } from "./activation/storageKeys";
import { syncLifecycleTrace } from "./activation/lifecycleTraceSink";
import {
  ambientOperation,
  beginEnrichObservation,
  controllerIdOf,
  endEnrichObservation,
  flushPresentation,
  isTraceEnabled,
  liveProcessSnapshot,
  nextId,
  noteDiscoveryCause,
  trace,
  trackController,
} from "./core/observability/lifecycleTrace";
import {
  abortOwnedRun,
  acquireManagedRunLock,
  forceReleaseOwnedRun,
  ownsRun,
  releaseManagedRunLock,
  type RunOwnershipState,
} from "./core/runner/runOwnership";

/** Wired in activate so deactivate can abort enrich / clear busy lock. */
let deactivateCleanup: (() => void) | undefined;

export function activate(context: vscode.ExtensionContext): PilotRunApiV1 {
  const output = vscode.window.createOutputChannel("BDD Pilot");
  syncLifecycleTrace(output);
  const activateStarted = isTraceEnabled() ? performance.now() : 0;
  if (activateStarted) {
    trace("activate.start");
  }
  const localeService = new LocaleService();
  const tr = (key: Parameters<LocaleService["tr"]>[0], params?: Parameters<LocaleService["tr"]>[1]) =>
    localeService.tr(key, params);
  const statusBar = new StatusBar();
  const profileStore = new ProfileStore(context);
  const dashboard = new DashboardPanel();

  let currentStage: Stage = readStoredStage(context) ?? readSettings().defaultStage;
  let currentMode: ParallelismMode = readStoredMode(context) ?? readSettings().defaultMode;
  let activeRun: AbortController | undefined;
  /** Owner token for Test Explorer acquire/release (identity-safe clear). */
  let managedLockOwner: AbortController | undefined;
  const runOwnership: RunOwnershipState = {
    get activeRun() {
      return activeRun;
    },
    set activeRun(value) {
      activeRun = value;
    },
    get managedLockOwner() {
      return managedLockOwner;
    },
    set managedLockOwner(value) {
      managedLockOwner = value;
    },
  };
  let backgroundEnrichAbort: AbortController | undefined;
  let activeLiveProgress: LiveProgressState | undefined;
  let runNotStartedNotice: RunNotStartedNotice | undefined;
  let outputsRemoved = false;
  let buildContended = false;
  // eslint-disable-next-line prefer-const -- assigned once after featureSync exists
  let outputWatch!: ReturnType<typeof createBuildOutputWatch>;
  let progressSummaryRefreshTimer: ReturnType<typeof setTimeout> | undefined;

  const runService = new RunService(() =>
    context.workspaceState.get<RunHistoryEntry[]>(HISTORY_KEY, []),
  );
  const outcomeStore = new OutcomeStore();
  let rehydrateNotice: RehydrateNotice | undefined;

  const scheduleProgressSummaryRefresh = (): void => {
    if (progressSummaryRefreshTimer) {
      return;
    }
    progressSummaryRefreshTimer = setTimeout(() => {
      progressSummaryRefreshTimer = undefined;
      treeProvider.refreshPilotSummary();
      const count =
        !activeLiveProgress || runService.isDebugActive()
          ? undefined
          : formatProgressCount(activeLiveProgress, localeService.getLocale());
      statusBar.setLiveCount(count);
      flushPresentation({
        cause: "live-progress",
        treeVisible: treeView.visible,
      });
    }, 120);
  };

  const clearActiveLiveProgress = (): void => {
    activeLiveProgress = undefined;
    buildContended = false;
    statusBar.setLiveCount(undefined);
    if (progressSummaryRefreshTimer) {
      clearTimeout(progressSummaryRefreshTimer);
      progressSummaryRefreshTimer = undefined;
    }
  };

  // Forward refs wired before first use (activate bootstrap order).
  // eslint-disable-next-line prefer-const -- assigned once after dependent factories exist
  let projectHub!: ReturnType<typeof createProjectHub>;
  // eslint-disable-next-line prefer-const
  let rehydrate!: ReturnType<typeof createRehydrateHandlers>;
  // eslint-disable-next-line prefer-const
  let executeRun!: ReturnType<typeof createRunExecutor>;

  function buildPilotSummaryFromState(): PilotSummaryViewModel {
    const storeRollup = summarizeOutcomeStore(outcomeStore, treeProvider.getDomains());
    const topDiagnostic = pickPrimaryDiagnostic(runService.getLastRunSnapshot()?.diagnostics ?? []);
    const running = !!activeRun || runService.isDebugActive();
    const storeFailureSnippet =
      !running && !topDiagnostic
        ? resolveFirstStoreFailureSnippet(outcomeStore, treeProvider.getDomains())
        : undefined;
    return buildPilotSummaryViewModel({
      storeRollup,
      storeNonEmpty: !outcomeStore.isEmpty(),
      storeEvidence: outcomeStore.evidence(),
      unrecordedFinish: runService.hasUnrecordedFinish(),
      lastHistory: latestKeyedEntry(
        runService.getHistory(),
        identityForExecutedTarget(projectHub.getProjectContext()?.testTarget)?.projectKey,
      ),
      rehydrateNotice,
      running,
      debugging: runService.isDebugActive() && !activeRun,
      emptyKind: treeProvider.getEmptyKind(),
      searchQuery: treeProvider.getSearchQuery() || undefined,
      topDiagnostic,
      storeFailureSnippet,
      liveProgress: activeLiveProgress,
      unmappedCount: getLastMappingReport()?.unmapped,
      notStarted: runNotStartedNotice,
      outputsRemoved,
      noBuild: readSettings().runNoBuild,
      buildContended,
      stage: currentStage,
      groupBy: readTreeGroupBy(),
    });
  }

  const updateSearchContext = (): void => {
    const active = treeProvider.isSearchActive();
    const hasMatches = treeProvider.hasFilteredRunnableLeaves();
    void vscode.commands.executeCommand("setContext", "bddPilot.searchActive", active);
    void vscode.commands.executeCommand(
      "setContext",
      "bddPilot.searchHasMatches",
      active && hasMatches,
    );
  };

  const updateTreeGroupByContext = (): void => {
    void vscode.commands.executeCommand("setContext", "bddPilot.treeGroupBy", readTreeGroupBy());
  };

  const refreshPilotSurfaces = () => {
    const locale = localeService.getLocale();
    const summary = buildPilotSummaryFromState();
    treeProvider.refreshPilotSummary();
    dashboard.update(runService.getHistory(), locale, buildDashboardContext(summary));
  };

  const onSearchQueryChanged = (displayQuery: string): void => {
    void context.workspaceState.update(TREE_SEARCH_WORKSPACE_KEY, displayQuery);
    updateSearchContext();
    refreshPilotSurfaces();
  };

  const treeProvider = new TestTreeProvider(
    () => projectHub.getDiscoveryRoot(),
    outcomeStore,
    () => localeService.getLocale(),
    buildPilotSummaryFromState,
    onSearchQueryChanged,
  );
  const treeView = vscode.window.createTreeView("bddPilot.tests", {
    treeDataProvider: treeProvider,
  });
  treeView.message = undefined;

  let lastExecutionFeedbackKey: string | undefined;

  const buildDashboardContext = (summary = buildPilotSummaryFromState()): DashboardContext => {
    const settings = readSettings();
    const sessionSnapshot = runService.getLastFailedRunSnapshot();
    const activeProjectKey = identityForExecutedTarget(projectHub.getProjectContext()?.testTarget)?.projectKey;
    const domains = treeProvider.getDomains();
    return {
      lastKnown: summary.lastKnown,
      rehydrateNotice: summary.rehydrateNotice,
      primaryDiagnostic: resolveDashboardPrimaryDiagnostic(
        summary.running,
        runService.getLastRunSnapshot()?.diagnostics,
      ),
      actions: buildDashboardActionsViewModel({
        history: runService.getHistory(),
        sessionSnapshot,
        sessionDecision: runService.decideSessionRerun(domains, activeProjectKey, settings.filterMapping),
        activeProjectKey,
        domains,
        filterMapping: settings.filterMapping,
        aiEnabled: readAiSettings().enabled,
      }),
      running: summary.running,
      activeProjectKey: identityForExecutedTarget(projectHub.getProjectContext()?.testTarget)?.projectKey,
      activeProjectLabel: identityForExecutedTarget(projectHub.getProjectContext()?.testTarget)?.projectLabel,
      paintedExecutionId: outcomeStore.paintedExecutionId(),
    };
  };

  const persistHistory = () => {
    rehydrateNotice = undefined;
    void context.workspaceState.update(HISTORY_KEY, runService.getHistory());
    refreshPilotSurfaces();
  };

  runService.onHistoryChanged(() => persistHistory());

  let enrichTheoryTimer: ReturnType<typeof setTimeout> | undefined;
  // eslint-disable-next-line prefer-const
  let featureSync!: ReturnType<typeof createFeatureFileSync>;
  let onExecutionFeedbackChanged = (): void => {};

  const cancelScheduledEnrich = () => {
    if (enrichTheoryTimer !== undefined) {
      clearTimeout(enrichTheoryTimer);
      enrichTheoryTimer = undefined;
    }
  };

  const abortBackgroundEnrich = (cause = "abort"): void => {
    if (!backgroundEnrichAbort) {
      return;
    }
    if (isTraceEnabled()) {
      trace("enrich.cancel.requested", {
        cause,
        controllerId: controllerIdOf(backgroundEnrichAbort),
      });
    }
    backgroundEnrichAbort.abort();
    backgroundEnrichAbort = undefined;
  };

  const forceReleaseRunLock = (): void => {
    const current = activeRun;
    if (isTraceEnabled()) {
      trace("run.lock.force", {
        hadLock: !!current,
        controllerId: current ? controllerIdOf(current) : undefined,
        live: liveProcessSnapshot(),
      });
    }
    if (!current) {
      abortBackgroundEnrich();
      featureSync.flushDeferredEnrich();
      return;
    }
    // Aborts the lock controller, which is also the process signal for TE/command runs.
    forceReleaseOwnedRun(runOwnership);
    clearActiveLiveProgress();
    refreshUi();
    abortBackgroundEnrich();
    featureSync.flushDeferredEnrich();
  };

  const refreshTreeSurfaces = () => {
    treeProvider.refresh();
    managed.refresh();
  };

  // eslint-disable-next-line prefer-const
  let managed!: ReturnType<typeof createManagedController>;

  const enrichTheoryRows = async (
    signal?: AbortSignal,
    cause = "background",
    operationId = "",
  ): Promise<void> => {
    const tracing = isTraceEnabled();
    const op = tracing ? operationId || nextId("e") : "";
    const overlap = tracing ? beginEnrichObservation().overlapping : false;
    let outcome = "success";
    let localController: AbortController | undefined;
    if (tracing) {
      trace("enrich.start", {
        operationId: op,
        cause,
        overlapping: overlap,
        signalRole: signal ? "caller" : "background",
      });
    }
    try {
      const ctx = projectHub.getProjectContext();
      if (!ctx) {
        outcome = "skipped";
        return;
      }
      const settings = readSettings();
      abortBackgroundEnrich("replaced");

      let effectiveSignal = signal;
      if (!effectiveSignal) {
        localController = new AbortController();
        backgroundEnrichAbort = localController;
        effectiveSignal = localController.signal;
        if (tracing) {
          trackController(localController, { operationId: op, role: "enrich" });
        }
      }

      const theoryKeysBefore = theoryDiscoveryKeys(treeProvider.getDomains());
      if (readTestRunner(ctx.projectDir, process.env) === "mtp") {
        outcome = "skipped";
        return;
      }
      let listedNames: string[] | undefined;
      try {
        const enriched = await treeProvider.enrichTheoryRows(
          () =>
            listDotnetTestsWithBudget(
              {
                dotnetPath: settings.dotnetPath,
                projectDir: ctx.projectDir,
                testTarget: ctx.testTarget,
              },
              DISCOVER_LIST_TIMEOUT_MS,
              effectiveSignal,
            ).then((names) => {
              listedNames = names;
              return names;
            }),
          effectiveSignal,
        );
        if (listedNames) {
          featureSync.noteTheoryList(listedNames, theoryKeysBefore);
        }
        if (enriched) {
          managed.refresh();
        } else {
          outcome = "empty";
        }
      } finally {
        if (localController && backgroundEnrichAbort === localController) {
          backgroundEnrichAbort = undefined;
        }
      }
    } catch (err) {
      outcome = signal?.aborted || localController?.signal.aborted ? "cancelled" : "error";
      throw err;
    } finally {
      if (tracing) {
        endEnrichObservation();
        trace("enrich.finish", {
          operationId: op,
          cause,
          result: outcome,
          overlapping: overlap,
        });
      }
    }
  };

  function refreshAll(immediateEnrich = true, cause = "refresh") {
    if (isTraceEnabled()) {
      noteDiscoveryCause(cause);
      trace("discovery.refresh.requested", {
        cause,
        immediateEnrich,
        runActive: !!activeRun || runService.isDebugActive(),
        debugActive: runService.isDebugActive(),
      });
    }
    featureSync.invalidateTheoryCache();
    refreshTreeSurfaces();
    if (immediateEnrich) {
      cancelScheduledEnrich();
      void enrichTheoryRows(undefined, cause);
    } else {
      scheduleEnrichTheoryRows(FEATURE_ENRICH_DEBOUNCE_MS, cause);
    }
  }

  const scheduleEnrichTheoryRows = (delayMs: number = FEATURE_ENRICH_DEBOUNCE_MS, cause = "feature") => {
    const coalesced = enrichTheoryTimer !== undefined;
    cancelScheduledEnrich();
    const operationId = isTraceEnabled() ? nextId("e") : "";
    if (operationId) {
      trace("enrich.scheduled", { operationId, delayMs, cause, coalesced });
    }
    enrichTheoryTimer = setTimeout(() => {
      enrichTheoryTimer = undefined;
      void enrichTheoryRows(undefined, cause, operationId);
    }, delayMs);
  };

  const refreshUi = () => {
    const ctx = projectHub.getProjectContext();
    const running = !!activeRun || runService.isDebugActive();
    const debugging = runService.isDebugActive() && !activeRun;
    const settings = readSettings();
    const effective = resolveEffectiveRunFlags({
      stage: currentStage,
      runConfiguration: settings.runConfiguration,
      runSettingsPath: settings.runSettingsPath,
      byStage: settings.runByStage,
    });
    const runFlagsParts = [
      ...formatEffectiveRunFlagsParts(effective),
      ...formatDiagnosticRunFlagsParts({
        runCliVerbosity: settings.runCliVerbosity,
        runBlame: settings.runBlame,
        runBlameHang: settings.runBlameHang,
        runBlameHangTimeout: settings.runBlameHangTimeout,
      }),
    ];
    statusBar.update(
      currentStage,
      currentMode,
      localeService.getLocale(),
      ctx?.label,
      {
        running,
        debugging,
        solutionSelected: ctx?.selectedKind === "sln",
      },
      readStatusBarDisplay(),
      ctx?.projectDir ? resolveStageEnvFileStatus(ctx.projectDir, currentStage) : undefined,
      runFlagsParts.length > 0 ? runFlagsParts.join(" · ") : undefined,
    );
    treeView.badge = running
      ? {
          value: 1,
          tooltip: tr(debugging ? "badge.debugging" : "badge.running"),
        }
      : undefined;
    void vscode.commands.executeCommand("setContext", "bddPilot.running", running);
    updateSearchContext();
    updateTreeGroupByContext();
    if (isTraceEnabled()) {
      trace("presentation.statusBar.update", { running, debugging });
    }
    const feedbackKey = `${running}:${debugging}`;
    if (lastExecutionFeedbackKey !== feedbackKey) {
      lastExecutionFeedbackKey = feedbackKey;
      refreshPilotSurfaces();
      onExecutionFeedbackChanged();
    }
  };

  // eslint-disable-next-line prefer-const
  rehydrate = createRehydrateHandlers({
    context,
    output,
    tr,
    runService,
    outcomeStore,
    treeProvider,
    refreshManaged: () => managed.refresh(),
    refreshPilotSurfaces,
    getProjectContext: () => projectHub.getProjectContext(),
    isRunActive: () => !!activeRun || runService.isDebugActive(),
    getRehydrateNotice: () => rehydrateNotice,
    setRehydrateNotice: (notice) => {
      rehydrateNotice = notice;
    },
  });

  projectHub = createProjectHub({
    context,
    localeService,
    outcomeStore,
    tr,
    getStage: () => currentStage,
    setStage: (stage) => {
      currentStage = stage;
    },
    getMode: () => currentMode,
    setMode: (mode) => {
      currentMode = mode;
    },
    refreshAll,
    refreshUi,
    refreshPilotSurfaces,
    tryRehydrateOutcomes: () => rehydrate.tryRehydrateOutcomes(),
    isRunActive: () => !!activeRun || runService.isDebugActive(),
    onExecutionTargetChanged: () => outputWatch.sync(),
  });

  const copyFailureContextForAi = createCopyFailureContextForAi({
    context,
    runService,
    localeService,
    tr,
    getProjectContext: () => projectHub.getProjectContext(),
    isRunActive: () => !!activeRun || runService.isDebugActive(),
  });

  const copyEffectiveDotnetCommand = createCopyEffectiveDotnetCommand({
    runService,
    tr,
  });

  const copyMatchingDebugPack = createCopyMatchingDebugPack({
    context,
    runService,
    tr,
    getDomains: () => treeProvider.getDomains(),
    getProjectContext: () => projectHub.getProjectContext(),
  });

  const postRun = createPostRunHandlers({
    context,
    output,
    localeService,
    runService,
    tr,
    copyFailureContextForAi,
    getDomains: () => treeProvider.getDomains(),
    getActiveProjectKey: () =>
      identityForExecutedTarget(projectHub.getProjectContext()?.testTarget)?.projectKey,
  });

  const notifyPostRunFeedback = (request: PostRunFeedbackRequest) =>
    postRun.notifyPostRunFeedback(request);
  const applyRunSummaryToTree = (
    summary: UnifiedSummary,
    targets: RunTarget[],
    options?: { canceled?: boolean; rawFilter?: boolean; reconciliation?: import("./core/results/reconciliation").ReconciliationReport },
  ) => rehydrate.applyRunSummaryToTree(summary, targets, options);

  const setRunNotStartedNotice = (notice: RunNotStartedNotice): void => {
    runNotStartedNotice = notice;
    treeProvider.refreshPilotSummary();
  };
  const clearRunNotStartedNotice = (): void => {
    runNotStartedNotice = undefined;
  };
  const clearOutputsMissingNotice = (): void => {
    if (runNotStartedNotice?.reason !== "outputs-missing") {
      return;
    }
    runNotStartedNotice = undefined;
  };
  const onNoBuildChanged = (): void => {
    if (runNotStartedNotice?.reason === "outputs-missing" && !readSettings().runNoBuild) {
      runNotStartedNotice = undefined;
      treeProvider.refreshPilotSummary();
    }
  };

  managed = createManagedController({
    getProjectContext: () => projectHub.getProjectContext(),
    getStage: () => currentStage,
    getMode: () => currentMode,
    getSettings: () => readSettings(),
    output,
    runService,
    outcomeStore,
    getDomains: () => treeProvider.getDomains(),
    getTagGroups: () => treeProvider.getTagGroups(),
    getTreeGroupBy: () => readTreeGroupBy(),
    getLocale: () => localeService.getLocale(),
    getAnalyzeOptions: () => readAnalyzeOptions(localeService.getLocale()),
    getBindingGate: () => readBindingGate(),
    onResultsApplied: (summary, ctx) => {
      applyRunSummaryToTree(summary, ctx.targets, {
        canceled: ctx.canceled,
        reconciliation: ctx.reconciliation,
      });
    },
    onPostRunFeedback: notifyPostRunFeedback,
    setRunNotStartedNotice,
    clearRunNotStartedNotice,
    suspendOutputWatch: () => outputWatch.suspend(),
    resumeOutputWatch: () => outputWatch.resume(),
    noteExecutionEntered: () => outputWatch.noteExecutionEntered(),
    noteBuildContended: () => {
      if (buildContended) {
        return;
      }
      buildContended = true;
      scheduleProgressSummaryRefresh();
    },
    acquireRunLock: () => {
      if (activeRun || runService.isDebugActive()) {
        if (isTraceEnabled()) {
          trace("run.lock.rejected", {
            source: "testExplorer",
            operationId: ambientOperation(),
            ownerControllerId: activeRun ? controllerIdOf(activeRun) : undefined,
            debugActive: runService.isDebugActive(),
          });
        }
        return undefined;
      }
      const controller = acquireManagedRunLock(runOwnership);
      if (!controller) {
        return undefined;
      }
      if (isTraceEnabled()) {
        const controllerId = trackController(controller, {
          operationId: ambientOperation(),
          role: "run-lock",
        });
        trace("run.lock.acquire", {
          source: "testExplorer",
          operationId: ambientOperation(),
          controllerId,
        });
      }
      clearActiveLiveProgress();
      refreshUi();
      return controller;
    },
    releaseRunLock: (owner: AbortController) => {
      const { matched } = releaseManagedRunLock(runOwnership, owner);
      if (isTraceEnabled()) {
        trace("run.lock.release", {
          source: "testExplorer",
          operationId: ambientOperation(),
          matched,
          controllerId: controllerIdOf(owner),
          ownerControllerId: activeRun ? controllerIdOf(activeRun) : undefined,
          managedControllerId: managedLockOwner ? controllerIdOf(managedLockOwner) : undefined,
          live: liveProcessSnapshot(),
        });
      }
      if (matched) {
        clearActiveLiveProgress();
        refreshUi();
      }
      featureSync.flushDeferredEnrich();
    },
    isRunOwner: (owner: AbortController) => ownsRun(runOwnership, owner),
  });

  featureSync = createFeatureFileSync({
    getProjectDir: () => projectHub.getProjectContext()?.projectDir,
    isRunActive: () => !!activeRun || runService.isDebugActive(),
    applySavedFeature: (feature) => treeProvider.applyParsedFeature(feature),
    removeFeature: (filePath) => treeProvider.removeFeatureFile(filePath),
    renameFeature: (oldPath, newPath) => treeProvider.renameFeatureFile(oldPath, newPath),
    refreshManaged: () => managed.refresh(),
    reapplyTheory: (names) => treeProvider.enrichTheoryRows(() => Promise.resolve(names)),
    scheduleEnrich: () => scheduleEnrichTheoryRows(FEATURE_ENRICH_DEBOUNCE_MS, "feature-save"),
  });

  outputWatch = createBuildOutputWatch({
    getProject: () => {
      const project = projectHub.getProjectContext();
      if (!project) {
        return undefined;
      }
      return { projectDir: project.projectDir, testTarget: project.testTarget };
    },
    isLocked: () => !!activeRun || runService.isDebugActive(),
    invalidateTheoryCache: () => featureSync.invalidateTheoryCache(),
    setRemoved: (removed) => {
      outputsRemoved = removed;
    },
    clearOutputsMissingNotice,
    refreshSummary: () => treeProvider.refreshPilotSummary(),
    onNoBuildChanged,
  });
  outputWatch.sync();

  const handleDebugSessionEnded = () => {
    const debugResult = runService.finishDebugSession();
    if (!debugResult) {
      outputWatch.recheck();
      featureSync.flushDeferredEnrich();
      return;
    }

    if (debugResult.summary && debugResult.summary.total > 0) {
      const publication = debugResult.publication;
      if (publication?.publication === "accepted") {
        const token = outcomeStore.beginExclusiveWrite();
        if (debugResult.reconciliation) {
          treeProvider.applyVerdict(debugResult.reconciliation);
        }
        managed.finalizePendingDebugRun(
          debugResult.summary,
          debugResult.completionKind,
          "",
          debugResult.reconciliation,
        );
        outcomeStore.commitExclusiveEvidence(
          token,
          storeEvidenceFromPublication(publication, "completed"),
          debugResult.historyEntry?.id,
        );
      } else {
        if (debugResult.reconciliation) {
          treeProvider.applyVerdict(debugResult.reconciliation);
        }
        managed.finalizePendingDebugRun(
          debugResult.summary,
          debugResult.completionKind,
          "",
          debugResult.reconciliation,
        );
      }
      managed.refresh();
    } else {
      if (debugResult.acceptance?.decision === "reject") {
        writeRunTerminal(
          `${formatNoEvidenceLine(debugResult.acceptance.reason, localeService.getLocale())}\n`,
        );
      }
      void vscode.window.showInformationMessage(tr("toast.debugNoTrx"));
      managed.finalizePendingDebugRun(debugResult.summary, debugResult.completionKind, "");
    }

    outputWatch.recheck();
    refreshUi();
    featureSync.flushDeferredEnrich();
  };

  // eslint-disable-next-line prefer-const
  executeRun = createRunExecutor({
    context,
    output,
    localeService,
    runService,
    treeProvider,
    tr,
    getStage: () => currentStage,
    getMode: () => currentMode,
    getActiveRun: () => activeRun,
    setActiveRun: (controller) => {
      activeRun = controller;
      if (!controller) {
        featureSync.flushDeferredEnrich();
      }
    },
    clearActiveLiveProgress,
    scheduleProgressSummaryRefresh,
    setActiveLiveProgress: (state) => {
      activeLiveProgress = state;
    },
    refreshUi,
    getProjectContext: () => projectHub.getProjectContext(),
    selectProject: () => projectHub.selectProject(),
    enrichTheoryRows,
    applyRunSummaryToTree,
    notifyPostRunFeedback,
    persistHistory,
    setRunNotStartedNotice,
    clearRunNotStartedNotice,
    suspendOutputWatch: () => outputWatch.suspend(),
    resumeOutputWatch: () => outputWatch.resume(),
    noteExecutionEntered: () => outputWatch.noteExecutionEntered(),
    noteBuildContended: () => {
      if (buildContended) {
        return;
      }
      buildContended = true;
      scheduleProgressSummaryRefresh();
    },
  });

  const dashboardCommands = createDashboardCommands({
    output,
    runService,
    treeProvider,
    tr,
    buildDashboardContext,
    copyFailureContextForAi,
    executeRun,
  });

  dashboard.setMessageHandler((command) => {
    void dashboardCommands.handleDashboardCommand(command);
  });
  dashboard.setFlakyOpenHandler((target) => {
    void dashboardCommands.openFlakyScenario(target);
  });

  const codeLens = registerFeatureCodeLens({
    getLocale: () => localeService.getLocale(),
    isRunActive: () => !!activeRun || runService.isDebugActive(),
  });
  onExecutionFeedbackChanged = () => codeLens.refresh();

  localeService.onDidChangeLocale(() => {
    refreshUi();
    refreshAll(true, "locale");
    codeLens.refresh();
    dashboard.refreshLocale(localeService.getLocale(), buildDashboardContext());
  });

  function bootstrapWorkspace(): void {
    rehydrate.tryRehydrateOutcomes();
    const delayMs = activateEnrichDelayMs(treeProvider.needsTheoryDiscovery());
    if (delayMs !== undefined) {
      scheduleEnrichTheoryRows(delayMs, "activate");
    }
  }

  context.subscriptions.push(
    output,
    localeService,
    statusBar,
    { dispose: cancelScheduledEnrich },
    { dispose: () => featureSync.dispose() },
    { dispose: () => outputWatch.dispose() },
    treeView,
    managed.controller,
    codeLens.disposable,
    ...registerExtensionCommands({
      context,
      output,
      localeService,
      profileStore,
      dashboard,
      runService,
      treeProvider,
      treeView,
      tr,
      getStage: () => currentStage,
      setStage: (stage) => {
        currentStage = stage;
      },
      getMode: () => currentMode,
      setMode: (mode) => {
        currentMode = mode;
      },
      getActiveRun: () => activeRun,
      abortActiveRun: () => {
        abortOwnedRun(runOwnership);
      },
      forceReleaseRunLock,
      abortBackgroundEnrich,
      refreshAll,
      refreshUi,
      onFeatureDocumentSaved: (filePath, text) => featureSync.onSaved(filePath, text),
      onFeatureFilesDeleted: (paths) => featureSync.onDeleted(paths),
      onFeatureFilesRenamed: (moves) => featureSync.onRenamed(moves),
      updateTreeGroupByContext,
      buildDashboardContext,
      executeRun,
      selectProject: () => projectHub.selectProject(),
      openStatusBarHub: () => projectHub.openStatusBarHub(),
      copyFailureContextForAi,
      copyEffectiveDotnetCommand,
      copyMatchingDebugPack,
      handleDebugSessionEnded,
      cancelScheduledEnrich,
    }),
  );

  if (isTraceEnabled()) {
    trace("activate.services.ready", {
      projectReady: projectHub.getResolvedProject() !== undefined,
    });
    noteDiscoveryCause("activate");
  }
  treeProvider.refresh();
  managed.refresh();
  refreshUi();
  refreshPilotSurfaces();
  const savedSearch = context.workspaceState.get<string>(TREE_SEARCH_WORKSPACE_KEY, "");
  if (savedSearch) {
    treeProvider.setSearchQuery(savedSearch);
  } else {
    updateSearchContext();
  }
  void bootstrapWorkspace();
  void projectHub.maybePromptProjectSelection();
  registerMcpServerProvider(context);

  deactivateCleanup = () => {
    if (isTraceEnabled()) {
      trace("deactivate.start", {
        runActive: !!activeRun,
        debugActive: runService.isDebugActive(),
        enrichActive: !!backgroundEnrichAbort,
        runControllerId: activeRun ? controllerIdOf(activeRun) : undefined,
        enrichControllerId: backgroundEnrichAbort ? controllerIdOf(backgroundEnrichAbort) : undefined,
        live: liveProcessSnapshot(),
      });
    }
    cancelScheduledEnrich();
    outputWatch.dispose();
    featureSync.dispose();
    abortBackgroundEnrich("deactivate");
    if (activeRun) {
      if (isTraceEnabled()) {
        trace("cancel.requested", {
          source: "deactivate",
          controllerId: controllerIdOf(activeRun),
        });
      }
      activeRun.abort();
      activeRun = undefined;
      managedLockOwner = undefined;
      clearActiveLiveProgress();
    }
    if (isTraceEnabled()) {
      flushPresentation({ cause: "deactivate" });
      trace("deactivate.end", {
        live: liveProcessSnapshot(),
        treeVisible: treeView.visible,
        note: "process exit after host shutdown is not observable",
      });
    }
  };

  if (activateStarted) {
    trace("activate.end", {
      durationMs: Math.round(performance.now() - activateStarted),
      projectReady: projectHub.getResolvedProject() !== undefined,
    });
  }

  return createPilotRunApi({
    runService,
    outcomeStore,
    isReady: () => projectHub.getResolvedProject() !== undefined,
    isRunInProgress: () => !!activeRun || runService.isDebugActive(),
    getDomains: () => treeProvider.getDomains(),
  });
}

export function deactivate(): void {
  deactivateCleanup?.();
  deactivateCleanup = undefined;
}
