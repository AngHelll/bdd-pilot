import * as vscode from "vscode";
import {
  formatRunNotStartedLines,
  formatRunNotStartedNotice,
  RunNotStartedNotice,
} from "../core/bindings/runPreflight";
import { ParallelismMode, Stage } from "../core/config/types";
import { PostRunFeedbackRequest } from "../core/feedback/postRunFeedback";
import {
  formatNoEvidenceLine,
  PublicationRecord,
  storeEvidenceFromPublication,
} from "../core/results/resultEvidence";
import { createInvocationTiming, ensureListTestsRecorded } from "../core/results/observedTiming";
import { resolveRunKind, ExecutionOrigin, RunKind } from "../core/results/runHistory";
import { identityForExecutedTarget } from "./projectIdentity";
import { selectionHasIndistinguishableOutlineRow } from "../core/runner/filterBuilder";
import {
  DeclaredSelectionGate,
  reviewDeclaredSelectionGate,
} from "../core/runner/declaredRowSelection";
import { acquireProjectKnowledge, AcquireProjectKnowledgeInput } from "../core/runner/acquireProjectKnowledge";
import { acquisitionBlocksSpawn, AdmittedPreparation } from "../core/project/projectSnapshot";
import { freezeCatalog } from "../core/results/frozenCatalog";
import { resolveEffectiveRunFlags } from "../core/runner/stageRunFlags";
import { readTestRunner } from "../core/runner/testRunner";
import { readSourceRevision } from "../core/results/rowIdentity";
import { RunTarget } from "../core/runner/runTarget";
import { collectOutcomeKeysForTargets } from "../core/runner/runScope";
import { formatRunCanceledLine } from "../core/runner/processTree";
import {
  detectBuildFileLock,
  formatBuildFileLockHintLine,
} from "../core/runner/buildFileLockHint";
import {
  assessBuildOutputs,
  shouldBlockForMissingOutputs,
} from "../core/runner/buildOutputReadiness";
import { EMPTY_GHERKIN_DISCOVER_LINE } from "../core/runner/discoverTime";
import {
  formatProgressMessage,
  LiveProgressState,
  PROGRESS_QUIET_AFTER_MS,
  TestCompletionEvent,
} from "../core/runner/liveProgress";
import { estimateTestCount } from "../core/runner/runEstimate";
import { DomainGroup } from "../core/gherkin/model";
import { resolveExecutableTargets } from "../core/gherkin/resolveRunTarget";
import { MessageKey } from "../core/i18n";
import { ProjectContext } from "../providers/testController";
import { LocaleService } from "../providers/localeService";
import { RunService } from "../providers/runService";
import { TestTreeProvider, readTreeGroupBy } from "../providers/testTreeProvider";
import {
  readAnalyzeOptions,
  readBindingGate,
  readSettings,
  readSuggestScopedWhenLarge,
} from "./extensionSettings";
import { warnWithTerminalAction, writeRunTerminal } from "./runTerminal";
import { resolveRunTargets } from "./runTargets";
import { promptScopedRunNudgeIfNeeded } from "./scopedRunNudgeUi";
import {
  controllerIdOf,
  isTraceEnabled,
  nextId,
  notePresentation,
  setAmbientOperation,
  targetCensus,
  trace,
  trackController,
} from "../core/observability/lifecycleTrace";

export interface RunExecutionDeps {
  context: vscode.ExtensionContext;
  output: vscode.OutputChannel;
  localeService: LocaleService;
  runService: RunService;
  treeProvider: TestTreeProvider;
  tr: (key: MessageKey, params?: Record<string, string | number>) => string;
  getStage: () => Stage;
  getMode: () => ParallelismMode;
  getActiveRun: () => AbortController | undefined;
  setActiveRun: (controller: AbortController | undefined) => void;
  clearActiveLiveProgress: () => void;
  scheduleProgressSummaryRefresh: () => void;
  setActiveLiveProgress: (state: LiveProgressState | undefined) => void;
  refreshUi: () => void;
  getProjectContext: () => ProjectContext | undefined;
  selectProject: () => Promise<unknown>;
  applyRunSummaryToTree: (
    summary: import("../core/results/resultLoader").UnifiedSummary,
    targets: RunTarget[],
    options?: { canceled?: boolean; rawFilter?: boolean; reconciliation?: import("../core/results/reconciliation").ReconciliationReport },
  ) => void;
  notifyPostRunFeedback: (request: PostRunFeedbackRequest) => void;
  persistHistory: () => void;
  setRunNotStartedNotice: (notice: RunNotStartedNotice) => void;
  clearRunNotStartedNotice: () => void;
  suspendOutputWatch: () => void;
  resumeOutputWatch: () => void;
  noteExecutionEntered: () => void;
  noteBuildContended: () => void;
  /** Test seam. Production evaluates once with the configured dotnet. */
  acquireKnowledge?: (input: AcquireProjectKnowledgeInput) => Promise<import("../core/project/projectSnapshot").ProjectSnapshot>;
}

export function createRunExecutor(deps: RunExecutionDeps) {
  return async function executeRun(
    target: RunTarget | RunTarget[],
    opts?: {
      debug?: boolean;
      rawFilter?: string;
      runKind?: RunKind;
      origin?: ExecutionOrigin;
      priorExecutionId?: string;
      /** Set only by declared-row selection. Other commands leave it unset. */
      declaredSelection?: DeclaredSelectionGate;
    },
  ): Promise<void> {
    const operationId = isTraceEnabled() ? nextId(opts?.debug ? "dbg" : "r") : "";
    if (operationId) {
      setAmbientOperation(operationId);
      trace("run.requested", {
        operationId,
        source: "command",
        debug: opts?.debug === true,
        runActive: !!deps.getActiveRun(),
        debugActive: deps.runService.isDebugActive(),
        ...targetCensus(Array.isArray(target) ? target : [target]),
      });
    }
    if (deps.getActiveRun() || deps.runService.isDebugActive()) {
      if (operationId) {
        trace("run.rejected", {
          operationId,
          source: "command",
          reason: deps.runService.isDebugActive() ? "debug-active" : "run-active",
          ownerControllerId: controllerIdOf(deps.getActiveRun()),
        });
        setAmbientOperation(undefined);
      }
      if (opts?.debug) {
        void vscode.window.showWarningMessage(
          deps.runService.isDebugActive()
            ? deps.tr("toast.debugAlreadyActive")
            : deps.tr("toast.debugWhileRunning"),
        );
      } else {
        void vscode.window.showWarningMessage(deps.tr("toast.runInProgress"));
      }
      return;
    }

    // Claim busy lock before preflight / project select so multi-click Run cannot re-enter.
    const controller = new AbortController();
    if (operationId) {
      trackController(controller, {
        operationId,
        role: opts?.debug ? "debug-request" : "run",
      });
    }
    let runLockHeld = false;
    let outputWatchResumed = false;
    const resumeOutputWatch = (): void => {
      if (outputWatchResumed) {
        return;
      }
      outputWatchResumed = true;
      deps.resumeOutputWatch();
    };
    const releaseRunLock = () => {
      if (runLockHeld) {
        runLockHeld = false;
        // Identity-safe: do not clear a newer run started after force-unlock.
        if (deps.getActiveRun() === controller) {
          if (operationId) {
            trace("run.lock.release", {
              operationId,
              source: "command",
              matched: true,
              controllerId: controllerIdOf(controller),
            });
          }
          deps.setActiveRun(undefined);
          deps.clearActiveLiveProgress();
        } else if (operationId) {
          trace("run.lock.release", {
            operationId,
            source: "command",
            matched: false,
            controllerId: controllerIdOf(controller),
            ownerControllerId: controllerIdOf(deps.getActiveRun()),
          });
        }
      }
      resumeOutputWatch();
      deps.refreshUi();
    };
    deps.suspendOutputWatch();
    try {
    if (!opts?.debug) {
      runLockHeld = true;
      deps.setActiveRun(controller);
      if (operationId) {
        trace("run.lock.acquire", {
          operationId,
          source: "command",
          controllerId: controllerIdOf(controller),
        });
      }
      deps.clearActiveLiveProgress();
      deps.refreshUi();
    }

    const noteDidNotStart = (notice: RunNotStartedNotice): void => {
      deps.setRunNotStartedNotice(notice);
      const noticeLocale = deps.localeService.getLocale();
      warnWithTerminalAction(
        formatRunNotStartedNotice(noticeLocale, notice),
        deps.tr("action.showOutput"),
      );
    };

    // After any await before spawn: a canceled run must not start dotnet or touch shared state.
    // Effects applied before the cancel arrived are not rolled back.
    const stopIfCanceledBeforeStart = (): boolean => {
      if (opts?.debug || !controller.signal.aborted) {
        return false;
      }
      writeRunTerminal(`\n${formatRunCanceledLine({ forced: false })}\n`);
      if (deps.getActiveRun() === controller) {
        deps.notifyPostRunFeedback({
          canceled: true,
          debug: false,
          outputBuffer: "",
          exitCode: null,
        });
      } else if (operationId) {
        trace("run.stale.skipped", {
          operationId,
          source: "command",
          controllerId: controllerIdOf(controller),
          phase: "pre-start",
        });
      }
      return true;
    };

    const settings = readSettings();
    const currentStage = deps.getStage();
    const currentMode = deps.getMode();
    if (!deps.getProjectContext()) {
      const selected = await deps.selectProject();
      if (stopIfCanceledBeforeStart() || !selected) {
        releaseRunLock();
        return;
      }
    }
    const project = deps.getProjectContext();
    if (!project) {
      releaseRunLock();
      void vscode.window.showErrorMessage(deps.tr("toast.projectNotFound"));
      return;
    }

    const domains = deps.treeProvider.getDomains();
    let runTargets = opts?.rawFilter ? [] : resolveRunTargets(target);
    if (!opts?.rawFilter) {
      const resolution = resolveExecutableTargets(runTargets, domains);
      if (resolution.status === "unresolved") {
        noteDidNotStart({ reason: "unresolved-target" });
        releaseRunLock();
        return;
      }
      runTargets = resolution.targets;
    }
    const estimated = opts?.rawFilter
      ? undefined
      : estimateTestCount(runTargets, project.discoveryRoot, domains);
    let totalExpected = opts?.debug ? undefined : estimated;

    const isPlainRunAll =
      !opts?.rawFilter &&
      !opts?.debug &&
      runTargets.length === 1 &&
      runTargets[0]?.kind === "all";

    if (isPlainRunAll) {
      const nudge = await promptScopedRunNudgeIfNeeded({
        tr: deps.tr,
        suggestEnabled: readSuggestScopedWhenLarge(),
        groupBy: readTreeGroupBy(),
        domains,
        tagGroups: deps.treeProvider.getTagGroups(),
        estimatedLeafCount: totalExpected ?? 0,
      });
      if (stopIfCanceledBeforeStart() || nudge.action === "cancel") {
        releaseRunLock();
        return;
      }
      if (nudge.action === "scoped") {
        const scoped = resolveExecutableTargets(resolveRunTargets(nudge.target), domains);
        if (scoped.status === "unresolved") {
          noteDidNotStart({ reason: "unresolved-target" });
          releaseRunLock();
          return;
        }
        runTargets = scoped.targets;
        totalExpected = estimateTestCount(runTargets, project.discoveryRoot, domains);
      }
    }

    if ((opts?.debug ? estimated : totalExpected) === 0) {
      writeRunTerminal(`[bdd-pilot] ${EMPTY_GHERKIN_DISCOVER_LINE}\n`);
      noteDidNotStart({ reason: "empty-scope" });
      releaseRunLock();
      return;
    }

    const timing = createInvocationTiming();
    ensureListTestsRecorded(timing);

    if (
      !opts?.declaredSelection &&
      !opts?.rawFilter &&
      settings.filterMapping.outlineRowFilter !== "scenarioOnly" &&
      selectionHasIndistinguishableOutlineRow(runTargets, domains)
    ) {
      void vscode.window.showInformationMessage(deps.tr("toast.outlineRowIdentical"));
    }

    const sessionRunKind = resolveRunKind({ debug: opts?.debug, runKind: opts?.runKind });

    const locale = deps.localeService.getLocale();
    const preflight = await deps.runService.runPreflight({
      targets: runTargets,
      rawFilter: opts?.rawFilter,
      stage: currentStage,
      mode: currentMode,
      settings,
      projectDir: project.projectDir,
      testTarget: project.testTarget,
      debug: opts?.debug,
      runKind: sessionRunKind,
      locale,
      totalExpected,
      bindingGate: readBindingGate(),
      domains: deps.treeProvider.getDomains(),
      analyzeOptions: readAnalyzeOptions(locale),
      signal: controller.signal,
      onOutput: (chunk) => {
        writeRunTerminal(chunk);
      },
    });
    if (stopIfCanceledBeforeStart()) {
      releaseRunLock();
      return;
    }
    if (!preflight.proceed) {
      deps.setRunNotStartedNotice({
        reason: preflight.reason,
        unboundCount: preflight.unboundCount,
      });
      releaseRunLock();
      for (const line of formatRunNotStartedLines(locale, preflight.reason)) {
        writeRunTerminal(`${line}\n`);
      }
      return;
    }

    let executionSettings = settings;
    if (
      shouldBlockForMissingOutputs({
        noBuild: settings.runNoBuild,
        testTarget: project.testTarget,
        assessment: assessBuildOutputs(project.projectDir),
      })
    ) {
      const phrase = formatRunNotStartedNotice(locale, { reason: "outputs-missing" });
      writeRunTerminal(`${phrase}\n`);
      const runAndBuild = deps.tr("action.runAndBuild");
      const choice = await vscode.window.showWarningMessage(phrase, runAndBuild);
      if (stopIfCanceledBeforeStart()) {
        releaseRunLock();
        return;
      }
      if (choice !== runAndBuild) {
        deps.setRunNotStartedNotice({ reason: "outputs-missing" });
        releaseRunLock();
        return;
      }
      executionSettings = { ...settings, runNoBuild: false };
    }

    if (stopIfCanceledBeforeStart()) {
      releaseRunLock();
      return;
    }

    const effectiveFlags = resolveEffectiveRunFlags({
      stage: currentStage,
      runConfiguration: executionSettings.runConfiguration,
      runSettingsPath: executionSettings.runSettingsPath,
      byStage: executionSettings.runByStage ?? {},
    });
    const acquire = deps.acquireKnowledge ?? acquireProjectKnowledge;
    const knowledge = await acquire({
      dotnetPath: executionSettings.dotnetPath,
      testTarget: project.testTarget,
      projectDir: project.projectDir,
      configuration: effectiveFlags.runConfiguration,
      trusted: vscode.workspace.isTrusted !== false,
      signal: controller.signal,
    });
    if (acquisitionBlocksSpawn(knowledge, controller.signal.aborted)) {
      if (!opts?.debug) {
        writeRunTerminal(`\n${formatRunCanceledLine({ forced: false })}\n`);
      }
      releaseRunLock();
      return;
    }
    const admitted: AdmittedPreparation = {
      facts: knowledge.facts,
      catalog: freezeCatalog(
        deps.treeProvider.getDomains(),
        knowledge.facts,
        project.projectDir,
        executionSettings.filterMapping,
      ),
      ...(knowledge.targetPath.origin === "evaluated" && knowledge.targetPath.value
        ? { targetPath: knowledge.targetPath.value }
        : {}),
      evaluation: knowledge.evaluation,
    };

    if (opts?.declaredSelection) {
      const liveProject = deps.getProjectContext();
      const liveSettings = readSettings();
      const located = locateDeclaredScenario(deps.treeProvider.getDomains(), opts.declaredSelection);
      const verdict = reviewDeclaredSelectionGate(opts.declaredSelection, {
        source: readSourceRevision([opts.declaredSelection.featurePath]),
        projectDir: liveProject?.projectDir ?? "",
        testTarget: liveProject?.testTarget ?? "",
        runner: readTestRunner(liveProject?.projectDir ?? "", process.env),
        mapping: liveSettings.filterMapping,
        facts: admitted.facts,
        feature: located?.feature,
        scenario: located?.scenario,
      });
      if (!verdict.ok) {
        void vscode.window.showWarningMessage(deps.tr("toast.declaredSelectionStale"));
        releaseRunLock();
        return;
      }
    }

    deps.clearRunNotStartedNotice();
    deps.noteExecutionEntered();

    const resolveRunCancelProgress = (
      lastProgressState: LiveProgressState | undefined,
    ): { completed: number; expected: number } | undefined => {
      if (lastProgressState?.totalExpected != null) {
        return {
          completed: lastProgressState.completed,
          expected: lastProgressState.totalExpected,
        };
      }
      if (totalExpected != null) {
        return { completed: 0, expected: totalExpected };
      }
      return undefined;
    };

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: opts?.debug
          ? deps.tr("progress.debugging", { stage: currentStage })
          : deps.tr("progress.running", { stage: currentStage, mode: currentMode }),
        cancellable: false,
      },
      async (progress, token) => {
        token.onCancellationRequested(() => controller.abort());

        const progressIncrement = totalExpected && totalExpected > 0 ? 100 / totalExpected : 0;
        let lastMessage = "";
        let lastProgressState: LiveProgressState | undefined;
        let quietTimer: ReturnType<typeof setTimeout> | undefined;
        const staleSkipped = new Set<"progress" | "results">();
        // Lock held but replaced (force-unlock): keep settling, skip shared writes.
        const isStaleRun = (phase: "progress" | "results"): boolean => {
          if (!runLockHeld || deps.getActiveRun() === controller) {
            return false;
          }
          if (operationId && !staleSkipped.has(phase)) {
            staleSkipped.add(phase);
            trace("run.stale.skipped", {
              operationId,
              source: "command",
              controllerId: controllerIdOf(controller),
              phase,
            });
          }
          return true;
        };

        const clearQuietTimer = (): void => {
          if (quietTimer) {
            clearTimeout(quietTimer);
            quietTimer = undefined;
          }
        };

        const armQuietTimer = (): void => {
          if (opts?.debug) {
            return;
          }
          clearQuietTimer();
          quietTimer = setTimeout(() => {
            quietTimer = undefined;
            if (!lastProgressState) {
              return;
            }
            const state: LiveProgressState = {
              ...lastProgressState,
              quietMs: PROGRESS_QUIET_AFTER_MS,
            };
            const message = formatProgressMessage(state, deps.localeService.getLocale());
            if (message === lastMessage) {
              return;
            }
            lastProgressState = state;
            lastMessage = message;
            if (!isStaleRun("progress")) {
              deps.setActiveLiveProgress(state);
              deps.scheduleProgressSummaryRefresh();
            }
            progress.report({ message });
          }, PROGRESS_QUIET_AFTER_MS);
        };

        const liveScope = opts?.rawFilter
          ? ("unknown" as const)
          : collectOutcomeKeysForTargets(
              runTargets.length > 0 ? runTargets : [{ kind: "all" }],
              deps.treeProvider.getDomains(),
            );

        const onProgress = (state: LiveProgressState, event?: TestCompletionEvent) => {
          lastProgressState = state;
          const stale = isStaleRun("progress");
          if (!opts?.debug && !stale) {
            deps.setActiveLiveProgress(state);
            deps.scheduleProgressSummaryRefresh();
          }
          const message = formatProgressMessage(state, deps.localeService.getLocale());
          if (event && progressIncrement > 0) {
            lastMessage = message;
            progress.report({ message, increment: progressIncrement });
          } else if (message !== lastMessage) {
            lastMessage = message;
            progress.report({ message });
          }
          if (event && !stale) {
            deps.treeProvider.applyLiveResult(event.testName, event.outcome, liveScope);
            notePresentation("live.progress");
            armQuietTimer();
          }
        };

        let evidenceToken: number | undefined;
        let evidenceClosed = false;
        const closeEvidence = (
          publication: PublicationRecord | undefined,
          canceled: boolean,
          executionId?: string,
        ): void => {
          if (evidenceToken === undefined || evidenceClosed) {
            return;
          }
          evidenceClosed = true;
          if (!publication || typeof deps.treeProvider.commitOutcomeEvidence !== "function") {
            deps.treeProvider.abandonOutcomeEvidence?.(evidenceToken);
            return;
          }
          deps.treeProvider.commitOutcomeEvidence(
            evidenceToken,
            storeEvidenceFromPublication(publication, canceled ? "canceled" : "completed"),
            executionId,
          );
        };

        try {
          if (stopIfCanceledBeforeStart()) {
            return;
          }

          if (!opts?.debug) {
            writeRunTerminal("\n");
            if (!opts?.rawFilter) {
              const scopeTargets = runTargets.length > 0 ? runTargets : [{ kind: "all" as const }];
              deps.treeProvider.clearResultsForRunScope(scopeTargets);
            }
            if (typeof deps.treeProvider.beginOutcomeEvidence === "function") {
              evidenceToken = deps.treeProvider.beginOutcomeEvidence();
            }
          }

          const runLocale = deps.localeService.getLocale();
          let fileLockHinted = false;

          if (stopIfCanceledBeforeStart()) {
            return;
          }

          const writeRunStream = (chunk: string): void => {
            if (!fileLockHinted && detectBuildFileLock(chunk)) {
              fileLockHinted = true;
              writeRunTerminal(`${formatBuildFileLockHintLine()}\n`);
              deps.noteBuildContended();
            }
            writeRunTerminal(chunk);
          };

          const identity = identityForExecutedTarget(project.testTarget);
          const result = await deps.runService.runExecution({
            targets: runTargets,
            rawFilter: opts?.rawFilter,
            stage: currentStage,
            mode: currentMode,
            settings: executionSettings,
            projectDir: project.projectDir,
            testTarget: project.testTarget,
            debug: opts?.debug,
            runKind: sessionRunKind,
            origin: opts?.origin,
            projectKey: identity?.projectKey,
            projectLabel: identity?.projectLabel,
            locale: runLocale,
            signal: controller.signal,
            timing,
            totalExpected,
            bindingGate: readBindingGate(),
            domains: deps.treeProvider.getDomains(),
            analyzeOptions: readAnalyzeOptions(runLocale),
            priorExecutionId: opts?.priorExecutionId,
            admitted,
            onProgress,
            onOutput: writeRunStream,
          });

          if (!result.historyEntry && result.acceptance?.decision === "reject") {
            writeRunTerminal(`${formatNoEvidenceLine(result.acceptance.reason, runLocale)}\n`);
          }

          if (result.canceled) {
            writeRunTerminal(`${formatRunCanceledLine({ forced: !!result.forced })}\n`);
            if (isStaleRun("results")) {
              closeEvidence(undefined, true);
              return;
            }
            if (result.summary) {
              deps.applyRunSummaryToTree(result.summary, runTargets, {
                canceled: true,
                reconciliation: result.reconciliation,
              });
            }
            closeEvidence(result.publication, true, result.historyEntry?.id);
            deps.notifyPostRunFeedback({
              canceled: true,
              debug: false,
              outputBuffer: result.outputBuffer,
              exitCode: result.exitCode,
              summary: result.summary,
              cancelProgress: resolveRunCancelProgress(lastProgressState),
            });
            return;
          }

          if (opts?.debug) {
            if (result.debugStarted) {
              deps.refreshUi();
            }
            return;
          }

          if (isStaleRun("results")) {
            closeEvidence(undefined, false);
            return;
          }

          if (result.summary) {
            deps.applyRunSummaryToTree(result.summary, runTargets, {
              rawFilter: !!opts?.rawFilter,
              reconciliation: result.reconciliation,
            });
          }
          closeEvidence(result.publication, false, result.historyEntry?.id);
          deps.notifyPostRunFeedback({
            canceled: false,
            debug: false,
            outputBuffer: result.outputBuffer,
            exitCode: result.exitCode,
            summary: result.summary,
          });
          deps.persistHistory();
        } catch (err) {
          writeRunTerminal(`\n[bdd-pilot] Error: ${String(err)}\n`);
          if (!isStaleRun("results")) {
            deps.notifyPostRunFeedback({
              canceled: false,
              debug: false,
              outputBuffer: String(err),
              exitCode: 1,
              fallbackMessage: `BDD Pilot: ${String(err)}`,
            });
          }
        } finally {
          closeEvidence(undefined, false);
          clearQuietTimer();
          releaseRunLock();
        }
      },
    );
    } finally {
      resumeOutputWatch();
      if (operationId) {
        setAmbientOperation(undefined);
      }
    }
  };
}

export type RunExecutor = ReturnType<typeof createRunExecutor>;

function locateDeclaredScenario(
  domains: readonly DomainGroup[],
  gate: DeclaredSelectionGate,
): { feature: DomainGroup["features"][number]; scenario: DomainGroup["features"][number]["scenarios"][number] } | undefined {
  for (const domain of domains) {
    for (const feature of domain.features) {
      if (feature.filePath !== gate.featurePath) {
        continue;
      }
      const scenario = feature.scenarios.find(
        (candidate) => candidate.line === gate.scenarioLine && candidate.name === gate.scenarioName,
      );
      if (scenario) {
        return { feature, scenario };
      }
    }
  }
  return undefined;
}
