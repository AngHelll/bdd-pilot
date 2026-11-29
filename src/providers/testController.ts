import * as vscode from "vscode";
import {
  controllerIdOf,
  isTraceEnabled,
  nextId,
  notePresentation,
  setAmbientOperation,
  trace,
  trackController,
} from "../core/observability/lifecycleTrace";
import { ParallelismMode, RunnerSettings, Stage } from "../core/config/types";
import { TagGroup } from "../core/gherkin/groupByTag";
import { FeatureInfo, OutlineExample, ScenarioInfo, DomainGroup } from "../core/gherkin/model";
import {
  buildTestExplorerDomainDescription,
  buildTestExplorerFeatureDescription,
  buildTestExplorerOutlineRowDescription,
  buildTestExplorerScenarioDescription,
  buildTestExplorerTagDescription,
  TestExplorerDisplaySettings,
} from "../core/gherkin/testExplorerLabels";
import { UnifiedSummary } from "../core/results/resultLoader";
import {
  formatNoEvidenceLine,
  PublicationRecord,
  storeEvidenceFromPublication,
} from "../core/results/resultEvidence";
import { createInvocationTiming, ensureListTestsRecorded } from "../core/results/observedTiming";
import { PostRunFeedbackRequest } from "../core/feedback/postRunFeedback";
import { writeRunTerminal } from "../activation/runTerminal";
import { identityForExecutedTarget } from "../activation/projectIdentity";
import {
  attributeMatchedLeaves,
  leavesMatchedByName,
  projectAttributedResults,
} from "../core/results/resultAttribution";
import { appendSkipReasonToDescription, SkipReason } from "../core/results/skipReason";
import {
  resolveCanceledLeafOutcome,
  skipReasonForTrxOutcome,
} from "../core/results/testRunApply";
import { TestOutcome } from "../core/results/trxParser";
import { analyzeDotnetOutput, AnalyzeDotnetOutputOptions } from "../core/diagnostics/analyzer";
import { classifyRunCompletion, RunCompletionKind } from "../core/diagnostics/runOutcomeClass";
import { t } from "../core/i18n";
import { RunTarget, buildCombinedFilter } from "../core/runner/filterBuilder";
import {
  detectBuildFileLock,
  formatBuildFileLockHintLine,
} from "../core/runner/buildFileLockHint";
import { DEFAULT_FILTER_MAPPING } from "../core/runner/filterMapping";
import { estimateTestCount } from "../core/runner/runEstimate";
import { LiveProgressState, TestCompletionEvent } from "../core/runner/liveProgress";
import { outlineRowKey, scenarioKey, collectOutcomeKeysForTargets } from "../core/runner/runScope";
import { PilotLocale } from "../core/i18n";
import { BindingGateMode } from "../core/bindings/resolveBindingGateUx";
import {
  formatRunNotStartedLines,
  formatRunNotStartedNotice,
  RunNotStartedNotice,
} from "../core/bindings/runPreflight";
import {
  assessBuildOutputs,
  shouldBlockForMissingOutputs,
} from "../core/runner/buildOutputReadiness";
import { ProjectTargetKind } from "../core/config/projectResolution";
import { RunService } from "./runService";
import { OutcomeStore } from "./outcomeStore";
import { readTreeDisplaySettings } from "./treeSettings";
import type { TreeGroupBy } from "../core/gherkin/treeDisplaySettings";
import {
  TestExplorerItemData,
  resolveTestExplorerRunTargets,
} from "./testExplorerRun";

export interface ProjectContext {
  projectDir: string;
  testTarget: string;
  discoveryRoot: string;
  label: string;
  /** Stored selection kind (UI); execution may use a faster csproj when kind is sln. */
  selectedKind: ProjectTargetKind;
}

export interface ResultsAppliedContext {
  targets: RunTarget[];
  canceled: boolean;
}

export interface ControllerDeps {
  getProjectContext(): ProjectContext | undefined;
  getStage(): Stage;
  getMode(): ParallelismMode;
  getSettings(): RunnerSettings;
  output: vscode.OutputChannel;
  runService: RunService;
  outcomeStore: OutcomeStore;
  getDomains: () => DomainGroup[];
  getTagGroups: () => TagGroup[];
  getTreeGroupBy: () => TreeGroupBy;
  getLocale: () => import("../core/i18n").PilotLocale;
  getAnalyzeOptions: () => AnalyzeDotnetOutputOptions;
  getBindingGate: () => BindingGateMode;
  onResultsApplied?: (summary: UnifiedSummary, context: ResultsAppliedContext) => void;
  onPostRunFeedback?: (request: PostRunFeedbackRequest) => void;
  /** Claim the busy lock; returned controller is also the process AbortSignal. */
  acquireRunLock(): AbortController | undefined;
  /** Release only when this owner still holds the lock. */
  releaseRunLock(owner: AbortController): void;
  /** False once a force-unlock (or newer run) replaced this owner. */
  isRunOwner(owner: AbortController): boolean;
  setRunNotStartedNotice(notice: RunNotStartedNotice): void;
  clearRunNotStartedNotice(): void;
  suspendOutputWatch(): void;
  resumeOutputWatch(): void;
  noteExecutionEntered(): void;
  noteBuildContended(): void;
}

export interface ManagedController {
  controller: vscode.TestController;
  refresh(): void;
  finalizePendingDebugRun(
    summary: UnifiedSummary | undefined,
    completionKind: RunCompletionKind,
    outputBuffer: string,
  ): void;
}

export interface PendingTestExplorerDebug {
  run: vscode.TestRun;
  scenarioItems: vscode.TestItem[];
  itemData: WeakMap<vscode.TestItem, TestExplorerItemData>;
  projectDir: string;
  /** Domains of this invocation. A later discovery does not replace them. */
  domains: DomainGroup[];
  /** Lock/process controller claimed for this debug run. */
  lock: AbortController;
}

export function createManagedController(deps: ControllerDeps): ManagedController {
  const controller = vscode.tests.createTestController("bddPilot.testController", "BDD Pilot");
  const itemData = new WeakMap<vscode.TestItem, TestExplorerItemData>();
  let pendingDebugRun: PendingTestExplorerDebug | undefined;

  const refresh = () => buildTree();
  controller.refreshHandler = async () => buildTree();
  buildTree();

  controller.createRunProfile(
    "Run",
    vscode.TestRunProfileKind.Run,
    (request, token) => void runHandler(request, token, false),
    true,
  );

  controller.createRunProfile(
    "Debug",
    vscode.TestRunProfileKind.Debug,
    (request, token) => void runHandler(request, token, true),
    false,
  );

  function buildTree(): void {
    const started = isTraceEnabled() ? performance.now() : 0;
    controller.items.replace([]);
    const ctx = deps.getProjectContext();
    if (ctx) {
      if (deps.getTreeGroupBy() === "tag") {
        buildTagTree();
      } else {
        buildDomainTree();
      }
    }
    if (started) {
      let roots = 0;
      controller.items.forEach(() => {
        roots += 1;
      });
      trace("presentation.testExplorer.rebuild", {
        durationMs: Math.round(performance.now() - started),
        roots,
      });
    }
  }

  function buildDomainTree(): void {
    const locale = deps.getLocale();
    const display = readTreeDisplaySettings();
    for (const domain of deps.getDomains()) {
      const domainItem = controller.createTestItem(`domain:${domain.name}`, domain.name);
      domainItem.description = buildTestExplorerDomainDescription(
        domain,
        deps.outcomeStore,
        display,
        locale,
      );
      for (const feature of domain.features) {
        const featureItem = addFeatureItem(domainItem, feature, display, locale);
        for (const scenario of feature.scenarios) {
          addScenarioItem(featureItem, feature, scenario, false, display, locale);
        }
      }
      controller.items.add(domainItem);
    }
  }

  function buildTagTree(): void {
    const locale = deps.getLocale();
    const display = readTreeDisplaySettings();
    for (const group of deps.getTagGroups()) {
      const tagItem = controller.createTestItem(`tag:${group.tag.toLowerCase()}`, `@${group.tag}`);
      tagItem.description = buildTestExplorerTagDescription(group, deps.outcomeStore, display, locale);
      itemData.set(tagItem, { kind: "tag", tag: group.tag });
      for (const ref of group.scenarios) {
        addScenarioItem(tagItem, ref.feature, ref.scenario, true, display, locale);
      }
      controller.items.add(tagItem);
    }
  }

  function addFeatureItem(
    parent: vscode.TestItem,
    feature: FeatureInfo,
    display: TestExplorerDisplaySettings,
    locale: PilotLocale,
  ): vscode.TestItem {
    const featureUri = vscode.Uri.file(feature.filePath);
    const featureItem = controller.createTestItem(`feature:${feature.filePath}`, feature.name, featureUri);
    featureItem.description = buildTestExplorerFeatureDescription(
      feature,
      deps.outcomeStore,
      display,
      locale,
    );
    itemData.set(featureItem, { kind: "feature", feature });
    parent.children.add(featureItem);
    return featureItem;
  }

  function addScenarioItem(
    parent: vscode.TestItem,
    feature: FeatureInfo,
    scenario: ScenarioInfo,
    underTagGroup: boolean,
    display: TestExplorerDisplaySettings,
    locale: PilotLocale,
  ): vscode.TestItem {
    const featureUri = vscode.Uri.file(feature.filePath);
    const hasExamples = scenario.examples && scenario.examples.length > 0;
    const scenarioItem = controller.createTestItem(
      `scenario:${feature.filePath}:${scenario.line}`,
      scenario.name,
      featureUri,
    );
    scenarioItem.range = new vscode.Range(scenario.line - 1, 0, scenario.line - 1, 0);
    itemData.set(scenarioItem, { kind: "scenario", feature, scenario, underTagGroup });

    const desc = buildTestExplorerScenarioDescription(
      feature,
      scenario,
      deps.outcomeStore,
      display,
      locale,
      underTagGroup,
    );
    if (desc) {
      scenarioItem.description = desc;
    }

    if (hasExamples) {
      for (const example of scenario.examples ?? []) {
        addOutlineRowItem(scenarioItem, feature, scenario, example, display, locale);
      }
    }

    parent.children.add(scenarioItem);
    return scenarioItem;
  }

  function addOutlineRowItem(
    parent: vscode.TestItem,
    feature: FeatureInfo,
    scenario: ScenarioInfo,
    example: OutlineExample,
    display: TestExplorerDisplaySettings,
    locale: PilotLocale,
  ): vscode.TestItem {
    const featureUri = vscode.Uri.file(feature.filePath);
    const rowItem = controller.createTestItem(
      `outline:${feature.filePath}:${scenario.line}:${example.rowIndex}`,
      example.label,
      featureUri,
    );
    const rowDesc = buildTestExplorerOutlineRowDescription(
      feature,
      scenario,
      deps.outcomeStore,
      display,
      locale,
      example.rowIndex,
    );
    if (rowDesc) {
      rowItem.description = rowDesc;
    }
    itemData.set(rowItem, { kind: "outlineRow", feature, scenario, example });
    parent.children.add(rowItem);
    return rowItem;
  }

  async function runHandler(
    request: vscode.TestRunRequest,
    token: vscode.CancellationToken,
    debug: boolean,
  ): Promise<void> {
    const operationId = isTraceEnabled() ? nextId(debug ? "dbg" : "r") : "";
    if (operationId) {
      setAmbientOperation(operationId);
      trace("run.requested", {
        operationId,
        source: "testExplorer",
        debug,
        includes: request.include?.length ?? 0,
      });
    }
    const run = controller.createTestRun(request);
    deps.suspendOutputWatch();
    let debugRunHeld = false;
    try {
    const project = deps.getProjectContext();
    const roots = collectRunRoots(request, controller);
    const scenarioItems = collectRunLeaves(roots, itemData, request.exclude ?? []);
    const includedRootData = roots
      .map((item) => itemData.get(item))
      .filter((data): data is TestExplorerItemData => data !== undefined);

    if (!project) {
      scenarioItems.forEach((i) =>
        run.errored(i, new vscode.TestMessage("Test project not found. Select a project in the status bar.")),
      );
      run.end();
      return;
    }

    const runningAll = !request.include;
    const leafData = scenarioItems
      .map((item) => itemData.get(item))
      .filter((data): data is TestExplorerItemData => data !== undefined);
    const targets = resolveTestExplorerRunTargets(includedRootData, leafData, runningAll);
    const locale = deps.getLocale();

    const preflight = await deps.runService.runPreflight({
      targets,
      stage: deps.getStage(),
      mode: deps.getMode(),
      settings: deps.getSettings(),
      projectDir: project.projectDir,
      testTarget: project.testTarget,
      debug,
      locale,
      bindingGate: deps.getBindingGate(),
      domains: deps.getDomains(),
      analyzeOptions: deps.getAnalyzeOptions(),
      onOutput: (chunk) => {
        writeRunTerminal(chunk);
      },
    });
    if (!preflight.proceed) {
      deps.setRunNotStartedNotice({
        reason: preflight.reason,
        unboundCount: preflight.unboundCount,
      });
      for (const line of formatRunNotStartedLines(locale, preflight.reason)) {
        writeRunTerminal(`${line}\n`);
      }
      run.end();
      return;
    }

    const requestedSettings = deps.getSettings();
    let executionSettings = requestedSettings;
    if (
      shouldBlockForMissingOutputs({
        noBuild: requestedSettings.runNoBuild,
        testTarget: project.testTarget,
        assessment: assessBuildOutputs(project.projectDir),
      })
    ) {
      const phrase = formatRunNotStartedNotice(locale, { reason: "outputs-missing" });
      writeRunTerminal(`${phrase}\n`);
      const runAndBuild = t(locale, "action.runAndBuild");
      const choice = await vscode.window.showWarningMessage(phrase, runAndBuild);
      if (choice !== runAndBuild) {
        deps.setRunNotStartedNotice({ reason: "outputs-missing" });
        run.end();
        return;
      }
      executionSettings = { ...requestedSettings, runNoBuild: false };
    }

    const lock = deps.acquireRunLock();
    if (!lock) {
      scenarioItems.forEach((i) =>
        run.errored(i, new vscode.TestMessage("Another test run is already in progress.")),
      );
      run.end();
      return;
    }
    const runDomains = deps.getDomains();

    let lastProgressState: LiveProgressState | undefined;

    deps.clearRunNotStartedNotice();
    deps.noteExecutionEntered();
    scenarioItems.forEach((i) => run.started(i));

    let evidenceToken: number | undefined;
    if (!debug) {
      deps.outcomeStore.clearForRunScope(
        runningAll ? [{ kind: "all" }] : targets,
        runDomains,
      );
      clearDescriptionsForScope(scenarioItems, itemData, runningAll ? "all" : targets, runDomains);
      evidenceToken = deps.outcomeStore.beginExclusiveWrite();
    }
    const commitEvidence = (result: {
      publication?: PublicationRecord;
      canceled: boolean;
      historyEntry?: { id: string };
    }): void => {
      if (evidenceToken === undefined) {
        return;
      }
      const token = evidenceToken;
      evidenceToken = undefined;
      if (!result.publication) {
        deps.outcomeStore.abandonExclusiveWrite(token);
        return;
      }
      deps.outcomeStore.commitExclusiveEvidence(
        token,
        storeEvidenceFromPublication(result.publication, result.canceled ? "canceled" : "completed"),
        result.historyEntry?.id,
      );
    };
    const totalExpected = estimateTestCount(
      runningAll ? [{ kind: "all" }] : targets,
      project.discoveryRoot,
      deps.getDomains(),
    );
    // Same controller owns the lock and the process — Pilot Cancel reaches the process.
    const signal = lock;
    if (operationId) {
      trackController(signal, { operationId, role: debug ? "debug" : "run" });
    }
    token.onCancellationRequested(() => {
      if (isTraceEnabled()) {
        trace("cancel.requested", {
          source: "testExplorer.token",
          operationId: operationId || undefined,
          processControllerId: controllerIdOf(signal),
        });
      }
      // Only this run's controller: after force-unlock, activeRun may be a newer run.
      signal.abort();
    });
    const staleSkipped = new Set<"progress" | "results">();
    const isStaleRun = (phase: "progress" | "results"): boolean => {
      if (deps.isRunOwner(lock)) {
        return false;
      }
      if (operationId && !staleSkipped.has(phase)) {
        staleSkipped.add(phase);
        trace("run.stale.skipped", {
          operationId,
          source: "testExplorer",
          controllerId: controllerIdOf(lock),
          phase,
        });
      }
      return true;
    };

    try {
      let fileLockHinted = false;
      if (!debug) {
        writeRunTerminal("\n");
      }

      const writeStream = (chunk: string): void => {
        if (!fileLockHinted && detectBuildFileLock(chunk)) {
          fileLockHinted = true;
          writeRunTerminal(`${formatBuildFileLockHintLine()}\n`);
          deps.noteBuildContended();
        }
        writeRunTerminal(chunk);
        run.appendOutput(chunk.replace(/\r?\n/g, "\r\n"));
      };

      const timing = createInvocationTiming();
      ensureListTestsRecorded(timing);
      const identity = identityForExecutedTarget(project.testTarget);
      const result = await deps.runService.runExecution({
        targets,
        stage: deps.getStage(),
        mode: deps.getMode(),
        settings: executionSettings,
        projectDir: project.projectDir,
        testTarget: project.testTarget,
        debug,
        runKind: debug ? "debug" : "run",
        origin: "testExplorer",
        projectKey: identity?.projectKey,
        projectLabel: identity?.projectLabel,
        locale: deps.getLocale(),
        signal: signal.signal,
        timing,
        totalExpected,
        bindingGate: deps.getBindingGate(),
        domains: runDomains,
        analyzeOptions: deps.getAnalyzeOptions(),
        onProgress: (state: LiveProgressState, event?: TestCompletionEvent) => {
          lastProgressState = state;
          if (!event || isStaleRun("progress")) {
            return;
          }
          applyLiveTestRunResult(
            run,
            scenarioItems,
            itemData,
            event,
            project.projectDir,
            deps.runService,
            deps.outcomeStore,
            deps.getLocale(),
            readTreeDisplaySettings(),
            runDomains,
          );
          notePresentation("live.progress");
        },
        onOutput: writeStream,
      });

      if (!result.historyEntry && result.acceptance?.decision === "reject") {
        writeRunTerminal(`${formatNoEvidenceLine(result.acceptance.reason, deps.getLocale())}\n`);
      }

      if (result.canceled) {
        if (isStaleRun("results")) {
          run.end();
          return;
        }
        applyRunResults({
          run,
          scenarioItems,
          itemData,
          projectDir: project.projectDir,
          summary: result.summary,
          outputBuffer: result.outputBuffer,
          runService: deps.runService,
          outcomeStore: deps.outcomeStore,
          locale: deps.getLocale(),
          analyzeOptions: deps.getAnalyzeOptions(),
          display: readTreeDisplaySettings(),
          canceled: true,
          exitCode: result.exitCode,
          domains: runDomains,
        });
        if (result.summary) {
          deps.onResultsApplied?.(result.summary, { targets, canceled: true });
        }
        commitEvidence(result);
        deps.onPostRunFeedback?.({
          canceled: true,
          debug: false,
          outputBuffer: result.outputBuffer,
          exitCode: result.exitCode,
          summary: result.summary,
          cancelProgress:
            lastProgressState?.totalExpected != null
              ? {
                  completed: lastProgressState.completed,
                  expected: lastProgressState.totalExpected,
                }
              : totalExpected != null
                ? { completed: 0, expected: totalExpected }
                : undefined,
        });
        run.end();
        return;
      }

      if (debug && result.debugStarted) {
        pendingDebugRun = {
          run,
          scenarioItems,
          itemData,
          projectDir: project.projectDir,
          domains: runDomains,
          lock,
        };
        debugRunHeld = true;
        return;
      }

      if (debug) {
        run.end();
        return;
      }

      applyRunResults({
        run,
        scenarioItems,
        itemData,
        projectDir: project.projectDir,
        summary: result.summary,
        outputBuffer: result.outputBuffer,
        runService: deps.runService,
        outcomeStore: deps.outcomeStore,
        locale: deps.getLocale(),
        analyzeOptions: deps.getAnalyzeOptions(),
        display: readTreeDisplaySettings(),
        canceled: false,
        exitCode: result.exitCode,
        domains: runDomains,
      });
      if (result.summary) {
        deps.onResultsApplied?.(result.summary, { targets, canceled: false });
      }
      commitEvidence(result);

      deps.onPostRunFeedback?.({
        canceled: false,
        debug: false,
        outputBuffer: result.outputBuffer,
        exitCode: result.exitCode,
        summary: result.summary,
      });
    } catch (err) {
      const message = new vscode.TestMessage(String(err));
      scenarioItems.forEach((i) => run.errored(i, message));
    } finally {
      if (evidenceToken !== undefined) {
        deps.outcomeStore.abandonExclusiveWrite(evidenceToken);
        evidenceToken = undefined;
      }
      if (!debugRunHeld) {
        deps.releaseRunLock(lock);
        deps.resumeOutputWatch();
        run.end();
      }
    }
    } finally {
      if (operationId) {
        setAmbientOperation(undefined);
      }
      if (!debugRunHeld) {
        deps.resumeOutputWatch();
      }
    }
  }

  function finalizePendingDebugRun(
    summary: UnifiedSummary | undefined,
    completionKind: RunCompletionKind,
    outputBuffer: string,
  ): void {
    const pending = pendingDebugRun;
    pendingDebugRun = undefined;
    if (!pending) {
      return;
    }

    if (summary && summary.total > 0) {
      applyRunResults({
        run: pending.run,
        scenarioItems: pending.scenarioItems,
        itemData: pending.itemData,
        projectDir: pending.projectDir,
        summary,
        outputBuffer,
        runService: deps.runService,
        outcomeStore: deps.outcomeStore,
        locale: deps.getLocale(),
        analyzeOptions: deps.getAnalyzeOptions(),
        display: readTreeDisplaySettings(),
        canceled: false,
        exitCode: 0,
        domains: pending.domains,
      });
    } else {
      const msg = buildInfraTestMessage(outputBuffer, deps.getAnalyzeOptions(), completionKind);
      pending.scenarioItems.forEach((i) => pending.run.errored(i, msg));
    }

    pending.run.end();
    if (pending.lock) {
      deps.releaseRunLock(pending.lock);
    }
    deps.resumeOutputWatch();
  }

  return {
    controller,
    refresh,
    finalizePendingDebugRun,
  };
}

function collectRunRoots(
  request: vscode.TestRunRequest,
  controller: vscode.TestController,
): vscode.TestItem[] {
  const roots: vscode.TestItem[] = [];
  if (request.include) {
    request.include.forEach((i) => roots.push(i));
  } else {
    controller.items.forEach((i) => roots.push(i));
  }
  return roots;
}

function collectRunLeaves(
  roots: vscode.TestItem[],
  itemData: WeakMap<vscode.TestItem, TestExplorerItemData>,
  exclude: readonly vscode.TestItem[],
): vscode.TestItem[] {
  const excluded = new Set(exclude);
  const leaves: vscode.TestItem[] = [];
  const visit = (item: vscode.TestItem) => {
    if (excluded.has(item)) {
      return;
    }
    const data = itemData.get(item);
    if (data?.kind === "outlineRow") {
      leaves.push(item);
      return;
    }
    if (data?.kind === "scenario" && item.children.size === 0) {
      leaves.push(item);
    }
    item.children.forEach(visit);
  };
  for (const root of roots) {
    visit(root);
  }
  return leaves;
}

function updateLeafItemDescription(
  item: vscode.TestItem,
  data: TestExplorerItemData,
  store: OutcomeStore,
  display: TestExplorerDisplaySettings,
  locale: PilotLocale,
): void {
  if (data.kind === "outlineRow") {
    item.description = buildTestExplorerOutlineRowDescription(
      data.feature,
      data.scenario,
      store,
      display,
      locale,
      data.example.rowIndex,
    );
    return;
  }
  if (data.kind === "scenario") {
    const hasExamples = data.scenario.examples && data.scenario.examples.length > 0;
    if (hasExamples) {
      return;
    }
    item.description = buildTestExplorerScenarioDescription(
      data.feature,
      data.scenario,
      store,
      display,
      locale,
      data.underTagGroup,
    );
  }
}

function storeOutcomeForItem(
  store: OutcomeStore,
  data: TestExplorerItemData | undefined,
  outcome: TestOutcome,
  durationMs?: number,
  errorMessage?: string,
): string | undefined {
  if (data?.kind !== "scenario" && data?.kind !== "outlineRow") {
    return undefined;
  }
  if (!data.feature || !data.scenario) {
    return undefined;
  }
  const key =
    data.kind === "outlineRow"
      ? outlineRowKey(data.feature, data.scenario, data.example.rowIndex)
      : scenarioKey(data.feature, data.scenario);
  store.set(key, outcome, durationMs, errorMessage);
  return key;
}

function clearDescriptionsForScope(
  scenarioItems: vscode.TestItem[],
  itemData: WeakMap<vscode.TestItem, TestExplorerItemData>,
  targets: RunTarget[] | "all",
  domains: DomainGroup[],
): void {
  if (targets === "all") {
    for (const item of scenarioItems) {
      item.description = undefined;
    }
    return;
  }
  const scope = collectOutcomeKeysForTargets(targets, domains);
  if (scope === "all") {
    for (const item of scenarioItems) {
      item.description = undefined;
    }
    return;
  }
  for (const item of scenarioItems) {
    const data = itemData.get(item);
    if (data?.kind !== "scenario" && data?.kind !== "outlineRow") {
      continue;
    }
    if (!data.feature || !data.scenario) {
      continue;
    }
    const key =
      data.kind === "outlineRow"
        ? outlineRowKey(data.feature, data.scenario, data.example.rowIndex)
        : scenarioKey(data.feature, data.scenario);
    if (scope.has(key)) {
      item.description = undefined;
    }
  }
}

function applyLiveTestRunResult(
  run: vscode.TestRun,
  scenarioItems: vscode.TestItem[],
  itemData: WeakMap<vscode.TestItem, TestExplorerItemData>,
  event: TestCompletionEvent,
  projectDir: string,
  runService: RunService,
  outcomeStore: OutcomeStore,
  locale: PilotLocale,
  display: TestExplorerDisplaySettings,
  domains: DomainGroup[],
): void {
  const decision = attributeMatchedLeaves(event.testName, leavesMatchedByName(domains, event.testName));
  const write = new Set(decision.writeKeys);
  for (const item of scenarioItems) {
    const data = itemData.get(item);
    if (data?.kind !== "scenario" && data?.kind !== "outlineRow") {
      continue;
    }
    const key =
      data.kind === "outlineRow"
        ? outlineRowKey(data.feature, data.scenario, data.example.rowIndex)
        : scenarioKey(data.feature, data.scenario);
    if (!write.has(key)) {
      continue;
    }
    storeOutcomeForItem(outcomeStore, data, event.outcome);
    updateLeafItemDescription(item, data, outcomeStore, display, locale);
    switch (event.outcome) {
      case "passed":
        run.passed(item);
        break;
      case "failed":
        run.failed(item, runService.buildFailureMessage(projectDir));
        break;
      default:
        run.skipped(item);
        break;
    }
  }
}

function buildInfraTestMessage(
  outputBuffer: string,
  analyzeOptions: AnalyzeDotnetOutputOptions,
  kind: RunCompletionKind,
): vscode.TestMessage {
  const locale = analyzeOptions.locale ?? "en";
  const diagnostics = analyzeDotnetOutput(outputBuffer, analyzeOptions);
  if (diagnostics.length > 0) {
    const top = diagnostics[0];
    return new vscode.TestMessage(`[${top.code}] ${top.title}\n${top.hint}`);
  }
  if (kind === "no_results") {
    return new vscode.TestMessage(t(locale, "toast.debugNoTrx"));
  }
  return new vscode.TestMessage("No test results were produced.");
}

interface ApplyRunResultsOptions {
  run: vscode.TestRun;
  scenarioItems: vscode.TestItem[];
  itemData: WeakMap<vscode.TestItem, TestExplorerItemData>;
  projectDir: string;
  summary: UnifiedSummary | undefined;
  outputBuffer: string;
  runService: RunService;
  outcomeStore: OutcomeStore;
  locale: PilotLocale;
  analyzeOptions: AnalyzeDotnetOutputOptions;
  display: TestExplorerDisplaySettings;
  canceled: boolean;
  exitCode: number | null;
  domains: DomainGroup[];
}

function applyRunResults(opts: ApplyRunResultsOptions): void {
  const completionKind = classifyRunCompletion({
    exitCode: opts.exitCode,
    canceled: opts.canceled,
    summary: opts.summary,
    outputBuffer: opts.outputBuffer,
  });

  if (!opts.canceled && (completionKind === "infra" || completionKind === "no_results")) {
    const msg = buildInfraTestMessage(opts.outputBuffer, opts.analyzeOptions, completionKind);
    opts.scenarioItems.forEach((i) => opts.run.errored(i, msg));
    return;
  }

  if (!opts.canceled && !opts.summary) {
    const msg = buildInfraTestMessage(opts.outputBuffer, opts.analyzeOptions, completionKind);
    opts.scenarioItems.forEach((i) => opts.run.errored(i, msg));
    return;
  }

  const projection = opts.summary
    ? projectAttributedResults(opts.summary.results, opts.domains)
    : undefined;
  for (const item of opts.scenarioItems) {
    applyLeafRunResult(item, opts, projection);
  }
}

function applyLeafRunResult(
  item: vscode.TestItem,
  opts: ApplyRunResultsOptions,
  projection: ReturnType<typeof projectAttributedResults<UnifiedSummary["results"][number]>> | undefined,
): void {
  const data = opts.itemData.get(item);
  if (data?.kind !== "scenario" && data?.kind !== "outlineRow") {
    opts.run.skipped(item);
    return;
  }

  const storedKey = outlineOrScenarioKey(data);
  if (projection?.withheld.has(storedKey) && !projection.byKey.has(storedKey)) {
    return;
  }
  const match = projection?.byKey.get(storedKey);

  if (match) {
    applyMatchedOutcomeToRun(item, data, match, opts);
    return;
  }

  const storedOutcome = opts.outcomeStore.get(storedKey);
  const storedDuration = opts.outcomeStore.getDuration(storedKey);
  const storedError = opts.outcomeStore.getErrorMessage(storedKey);

  if (storedOutcome && storedOutcome !== "unknown") {
    applyStoredOutcomeToRun(
      item,
      data,
      storedOutcome,
      storedDuration,
      storedError,
      opts,
      opts.canceled ? "canceled" : "not_in_trx",
    );
    return;
  }

  if (opts.canceled) {
    opts.run.skipped(item);
    setSkippedDescription(item, data, opts, "canceled");
    return;
  }

  opts.run.skipped(item);
  setSkippedDescription(item, data, opts, "not_in_trx");
}

function outlineOrScenarioKey(data: TestExplorerItemData): string {
  if (data.kind === "outlineRow") {
    return outlineRowKey(data.feature, data.scenario, data.example.rowIndex);
  }
  if (data.kind === "scenario") {
    return scenarioKey(data.feature, data.scenario);
  }
  return "";
}

function applyMatchedOutcomeToRun(
  item: vscode.TestItem,
  data: TestExplorerItemData,
  match: { outcome: TestOutcome; durationMs?: number; errorMessage?: string },
  opts: ApplyRunResultsOptions,
): void {
  storeOutcomeForItem(opts.outcomeStore, data, match.outcome, match.durationMs, match.errorMessage);

  switch (match.outcome) {
    case "passed":
      opts.run.passed(item, match.durationMs);
      break;
    case "failed":
      opts.run.failed(
        item,
        opts.runService.buildFailureMessage(opts.projectDir, match.errorMessage),
        match.durationMs,
      );
      break;
    case "unknown":
      opts.run.skipped(item);
      setSkippedDescription(item, data, opts, "unknown");
      return;
    default:
      opts.run.skipped(item);
      setSkippedDescription(item, data, opts, "runner_skipped");
      return;
  }
  updateLeafItemDescription(item, data, opts.outcomeStore, opts.display, opts.locale);
}

function applyStoredOutcomeToRun(
  item: vscode.TestItem,
  data: TestExplorerItemData,
  outcome: TestOutcome,
  durationMs: number | undefined,
  errorMessage: string | undefined,
  opts: ApplyRunResultsOptions,
  skipReason: SkipReason,
): void {
  const resolved = resolveCanceledLeafOutcome(outcome);
  if (resolved === "pending") {
    opts.run.skipped(item);
    setSkippedDescription(item, data, opts, skipReason);
    return;
  }

  switch (resolved) {
    case "passed":
      opts.run.passed(item, durationMs);
      break;
    case "failed":
      opts.run.failed(
        item,
        opts.runService.buildFailureMessage(opts.projectDir, errorMessage),
        durationMs,
      );
      break;
    default:
      opts.run.skipped(item);
      setSkippedDescription(
        item,
        data,
        opts,
        skipReasonForTrxOutcome(outcome, opts.canceled, false) ?? skipReason,
      );
      return;
  }
  updateLeafItemDescription(item, data, opts.outcomeStore, opts.display, opts.locale);
}

function setSkippedDescription(
  item: vscode.TestItem,
  data: TestExplorerItemData,
  opts: ApplyRunResultsOptions,
  reason: SkipReason,
): void {
  updateLeafItemDescription(item, data, opts.outcomeStore, opts.display, opts.locale);
  const base = item.description;
  item.description = appendSkipReasonToDescription(base, reason, opts.locale);
}

/** Re-run only scenarios that failed in the last run (Test Explorer helper). */
export function buildRerunFailedFilter(
  runService: RunService,
  mapping = DEFAULT_FILTER_MAPPING,
): string | undefined {
  const filter = runService.getLastFailedFilter();
  if (filter) {
    return filter;
  }
  const targets = runService.getLastFailedTargets();
  return targets.length > 0 ? buildCombinedFilter(targets, mapping) : undefined;
}
