import * as path from "path";
import * as vscode from "vscode";
import { ExecutionProfile } from "../core/config/profiles";
import { buildModeHubPickItems, buildStageHubPickItems } from "../core/config/hubPickItems";
import { ParallelismMode, Stage, isMode, isStage } from "../core/config/types";
import { readFeatureContent } from "../core/gherkin/discovery";
import { parseFeature } from "../core/gherkin/parser";
import { readDeclaredOutline } from "../core/gherkin/theoryKnowledge";
import { shouldConfirmSearchRunCap } from "../core/gherkin/treeSearch";
import {
  conductDeclaredRowSelection,
  DeclaredPick,
  DeclaredRowNotice,
  DeclaredRowRunContext,
} from "../core/runner/declaredRowSelection";
import { readProjectSelectionFacts } from "../core/runner/selectionFacts";
import { readTestRunner } from "../core/runner/testRunner";
import { readSourceRevision } from "../core/results/rowIdentity";
import { shouldRediscoverFeatures } from "../core/gherkin/treePresentation";
import { RunTarget } from "../core/runner/runTarget";
import { MessageKey } from "../core/i18n";
import { getLastMappingReport } from "../core/results/lastMappingReport";
import {
  buildScenarioHistoryView,
  formatOutlineHistoryTally,
  formatScenarioHistoryPickLabel,
  ScenarioHistoryAbsence,
  ScenarioHistoryRequest,
  ScenarioHistoryRow,
} from "../core/results/scenarioHistoryView";
import { identityForExecutedTarget } from "./projectIdentity";
import { formatDuration } from "../core/results/durationFormat";
import {
  countFailedLeavesByBucket,
  findFirstFailedLeaf,
  findFirstFailedLeafForBucket,
  classifyFailedLeafFromStore,
} from "../core/results/failureTreeNav";
import { getLastFailureTriage } from "../core/diagnostics/lastFailureTriage";
import { FailureBucket } from "../core/diagnostics/classifyFailedTests";
import { REVIEW_BUCKET_ORDER } from "../core/diagnostics/failureTriage";
import { performRerunDecision, traceRerunRequest } from "../core/runner/rerunDecision";
import {
  DEBUG_TERMINATE_GRACE_MS,
  resolveCancelIntent,
} from "../core/runner/processTree";
import { showRunTerminal, writeRunTerminal } from "./runTerminal";
import { DashboardPanel } from "../providers/dashboardPanel";
import { LocaleService } from "../providers/localeService";
import { ProfileStore } from "../providers/profileStore";
import { RunService } from "../providers/runService";
import { TestTreeProvider, TreeNode } from "../providers/testTreeProvider";
import { DashboardContext } from "../providers/dashboardPanel";
import {
  readAiSettings,
  readSearchRunCap,
  readSettings,
} from "./extensionSettings";
import { MODE_KEY, STAGE_KEY } from "./storageKeys";
import { ExecuteRunFn } from "./dashboardCommands";
import { toRunTarget } from "./runTargets";
import { syncLifecycleTrace } from "./lifecycleTraceSink";
import {
  LIFECYCLE_TRACE_CONFIGURATION,
  controllerIdOf,
  flushPresentation,
  isTraceEnabled,
  trace,
} from "../core/observability/lifecycleTrace";

function scenarioHistoryAbsenceKey(absence: ScenarioHistoryAbsence | undefined): MessageKey {
  switch (absence) {
    case "identity-not-current":
      return "scenarioHistory.identityNotCurrent";
    case "legacy-without-row-identity":
      return "scenarioHistory.legacyWithoutRow";
    case "retained-outside-window":
      return "scenarioHistory.retainedOutsideWindow";
    default:
      return "scenarioHistory.empty";
  }
}

function scenarioHistoryDetail(
  row: ScenarioHistoryRow,
  translate: (key: MessageKey, params?: Record<string, string | number>) => string,
): string | undefined {
  const parts: string[] = [];
  if (row.withoutRowIdentity) {
    parts.push(translate("scenarioHistory.noRowIdentity"));
  }
  if (row.projectUnrecorded) {
    parts.push(translate("scenarioHistory.projectUnrecorded"));
  }
  if (row.errorSnippet) {
    parts.push(row.errorSnippet);
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

async function openFeatureAtLine(featurePath: string, line: number): Promise<void> {
  const uri = vscode.Uri.file(featurePath);
  const doc = await vscode.workspace.openTextDocument(uri);
  const openLine = Math.max(0, line - 1);
  const position = new vscode.Position(openLine, 0);
  const range = new vscode.Range(position, position);
  const editor = await vscode.window.showTextDocument(doc, { selection: range });
  editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
}

export interface RegisterCommandsDeps {
  context: vscode.ExtensionContext;
  output: vscode.OutputChannel;
  localeService: LocaleService;
  profileStore: ProfileStore;
  dashboard: DashboardPanel;
  runService: RunService;
  treeProvider: TestTreeProvider;
  treeView: vscode.TreeView<TreeNode>;
  tr: (key: MessageKey, params?: Record<string, string | number>) => string;
  getStage: () => Stage;
  setStage: (stage: Stage) => void;
  getMode: () => ParallelismMode;
  setMode: (mode: ParallelismMode) => void;
  getActiveRun: () => AbortController | undefined;
  abortActiveRun: () => void;
  forceReleaseRunLock: () => void;
  refreshAll: (cause?: string) => void;
  refreshUi: () => void;
  onFeatureDocumentSaved: (filePath: string, text: string) => void;
  onFeatureFilesDeleted: (paths: string[]) => void;
  onFeatureFilesRenamed: (moves: Array<{ oldPath: string; newPath: string }>) => void;
  updateTreeGroupByContext: () => void;
  buildDashboardContext: () => DashboardContext;
  executeRun: ExecuteRunFn;
  getProjectContext: () => { projectDir: string; testTarget: string } | undefined;
  selectProject: () => Promise<unknown>;
  openStatusBarHub: () => Promise<void>;
  copyFailureContextForAi: () => Promise<void>;
  copyEffectiveDotnetCommand: () => Promise<void>;
  copyMatchingDebugPack: () => Promise<void>;
  handleDebugSessionEnded: () => void;
}

export function registerExtensionCommands(deps: RegisterCommandsDeps): vscode.Disposable[] {
  let debugTerminateWatchdog: ReturnType<typeof setTimeout> | undefined;
  const clearDebugTerminateWatchdog = (): void => {
    if (debugTerminateWatchdog !== undefined) {
      clearTimeout(debugTerminateWatchdog);
      debugTerminateWatchdog = undefined;
    }
  };
  const armDebugTerminateWatchdog = (): void => {
    clearDebugTerminateWatchdog();
    debugTerminateWatchdog = setTimeout(() => {
      debugTerminateWatchdog = undefined;
      if (deps.runService.isDebugActive()) {
        deps.handleDebugSessionEnded();
      }
    }, DEBUG_TERMINATE_GRACE_MS);
  };

  const revealTreeNode = async (node: TreeNode | undefined, select: boolean): Promise<void> => {
    if (!node) {
      return;
    }
    try {
      await deps.treeView.reveal(node, { expand: true, select, focus: select });
    } catch {
      // Tree may be filtered, or the host cannot resolve the handle.
    }
  };

  const expandFailureContainers = async (
    includeOutcomeKey?: (outcomeKey: string) => boolean,
  ): Promise<boolean> => {
    const nodes = deps.treeProvider.nodesToExpandForFailures(includeOutcomeKey);
    if (nodes.length === 0) {
      return false;
    }
    try {
      await vscode.commands.executeCommand("workbench.actions.treeView.bddPilot.tests.collapseAll");
    } catch {
      // Command id can vary by host; continue with expands.
    }
    for (const node of nodes) {
      await revealTreeNode(node, false);
    }
    return true;
  };

  return [
    vscode.commands.registerCommand("bddPilot.refresh", () => deps.refreshAll("manual")),

    vscode.commands.registerCommand("bddPilot.showOutput", () => showRunTerminal(true)),

    vscode.commands.registerCommand("bddPilot.jumpToFirstFailure", async () => {
      const domains = deps.treeProvider.getDomains();
      const store = deps.treeProvider.getOutcomeStore();
      const topBucket = getLastFailureTriage()?.topBucket;
      const leaf =
        (topBucket
          ? findFirstFailedLeafForBucket(domains, store, topBucket)
          : undefined) ?? findFirstFailedLeaf(domains, store);
      if (!leaf) {
        void vscode.window.showInformationMessage(deps.tr("toast.noFailedScenarios"));
        return;
      }
      const node = deps.treeProvider.findLeafNodeByOutcomeKey(leaf.outcomeKey);
      await revealTreeNode(node, true);
      try {
        await openFeatureAtLine(leaf.featurePath, leaf.scenarioLine);
      } catch {
        void vscode.window.showWarningMessage(deps.tr("toast.unmappedOpenFailed"));
      }
    }),

    vscode.commands.registerCommand("bddPilot.filterFailuresByClass", async () => {
      const triage = getLastFailureTriage();
      const domains = deps.treeProvider.getDomains();
      const store = deps.treeProvider.getOutcomeStore();

      const counts =
        triage && Object.keys(triage.counts).length > 0
          ? triage.counts
          : countFailedLeavesByBucket(domains, store);
      const picks = REVIEW_BUCKET_ORDER.filter((bucket) => (counts[bucket] ?? 0) > 0).map(
        (bucket) => ({
          bucket,
          count: counts[bucket]!,
        }),
      );
      if (picks.length === 0) {
        void vscode.window.showInformationMessage(deps.tr("toast.noFailureClasses"));
        return;
      }

      const selected = await vscode.window.showQuickPick(
        picks.map((row) => ({
          label: row.bucket,
          description: String(row.count),
          bucket: row.bucket as FailureBucket,
        })),
        { placeHolder: deps.tr("prompt.filterFailuresByClass") },
      );
      if (!selected) {
        return;
      }

      const includeOutcomeKey = (key: string): boolean =>
        store.get(key) === "failed" &&
        classifyFailedLeafFromStore(store, key) === selected.bucket;

      const expanded = await expandFailureContainers(includeOutcomeKey);
      if (!expanded) {
        void vscode.window.showInformationMessage(deps.tr("toast.noFailedScenariosFocus"));
        return;
      }
      const first = findFirstFailedLeafForBucket(domains, store, selected.bucket);
      if (first) {
        const leafNode = deps.treeProvider.findLeafNodeByOutcomeKey(first.outcomeKey);
        await revealTreeNode(leafNode, true);
        try {
          await openFeatureAtLine(first.featurePath, first.scenarioLine);
        } catch {
          // ignore open failures
        }
      }
    }),

    vscode.commands.registerCommand("bddPilot.collapseToFailures", async () => {
      const domains = deps.treeProvider.getDomains();
      const store = deps.treeProvider.getOutcomeStore();
      const expanded = await expandFailureContainers();
      if (!expanded) {
        void vscode.window.showInformationMessage(deps.tr("toast.noFailedScenariosFocus"));
        return;
      }
      const first = findFirstFailedLeaf(domains, store);
      if (first) {
        const leafNode = deps.treeProvider.findLeafNodeByOutcomeKey(first.outcomeKey);
        await revealTreeNode(leafNode, true);
      }
    }),

    vscode.commands.registerCommand("bddPilot.copyFailureContextForAi", () => {
      if (!readAiSettings().enabled) {
        return;
      }
      void deps.copyFailureContextForAi();
    }),

    vscode.commands.registerCommand("bddPilot.copyEffectiveDotnetCommand", () => {
      void deps.copyEffectiveDotnetCommand();
    }),

    vscode.commands.registerCommand("bddPilot.copyMatchingDebugPack", () => {
      void deps.copyMatchingDebugPack();
    }),

    vscode.commands.registerCommand("bddPilot.showDashboard", () => {
      const history = deps.runService.getHistory();
      deps.dashboard.show(history, deps.localeService.getLocale(), deps.buildDashboardContext());
      if (history.length === 0) {
        void vscode.window.showInformationMessage(deps.tr("toast.dashboardEmpty"));
      }
    }),

    vscode.commands.registerCommand("bddPilot.showUnmappedScenarios", async () => {
      const report = getLastMappingReport();
      if (!report || report.unmapped <= 0 || report.unmappedLeaves.length === 0) {
        void vscode.window.showInformationMessage(deps.tr("toast.noUnmappedScenarios"));
        return;
      }
      const picks = report.unmappedLeaves.map((leaf) => {
        const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(leaf.featurePath));
        const rel = folder
          ? path.relative(folder.uri.fsPath, leaf.featurePath)
          : leaf.featurePath;
        const label = leaf.outlineLabel
          ? `${leaf.scenarioName} · ${leaf.outlineLabel}`
          : leaf.scenarioName;
        return {
          label,
          description: rel,
          leaf,
        };
      });
      const selected = await vscode.window.showQuickPick(picks, {
        placeHolder: deps.tr("quickPick.unmappedPlaceholder"),
        matchOnDescription: true,
      });
      if (!selected) {
        return;
      }
      try {
        const uri = vscode.Uri.file(selected.leaf.featurePath);
        const doc = await vscode.workspace.openTextDocument(uri);
        const line = Math.max(0, selected.leaf.line - 1);
        const position = new vscode.Position(line, 0);
        const range = new vscode.Range(position, position);
        const editor = await vscode.window.showTextDocument(doc, { selection: range });
        editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
      } catch {
        void vscode.window.showWarningMessage(deps.tr("toast.unmappedOpenFailed"));
      }
    }),

    vscode.commands.registerCommand("bddPilot.showScenarioHistory", async (node?: TreeNode) => {
      if (!node || (node.kind !== "scenario" && node.kind !== "outlineRow")) {
        void vscode.window.showInformationMessage(deps.tr("toast.scenarioHistoryNeedLeaf"));
        return;
      }
      const projectKey = identityForExecutedTarget(deps.getProjectContext()?.testTarget)?.projectKey;
      const request: ScenarioHistoryRequest = node.kind === "outlineRow"
        ? {
            kind: "row",
            featurePath: node.feature.filePath,
            scenarioLine: node.scenario.line,
            scenarioName: node.scenario.name,
            rowIndex: node.example.rowIndex,
            headers: node.example.headers,
            values: node.example.values,
            projectKey,
          }
        : {
            kind: node.scenario.isOutline ? "outline" : "scenario",
            featurePath: node.feature.filePath,
            scenarioLine: node.scenario.line,
            scenarioName: node.scenario.name,
            projectKey,
          };
      const view = buildScenarioHistoryView(deps.runService.getHistory(), request);
      if (view.rows.length === 0) {
        void vscode.window.showInformationMessage(deps.tr(scenarioHistoryAbsenceKey(view.absence)));
        return;
      }
      const openLine = node.kind === "outlineRow" ? node.example.line : node.scenario.line;
      const titleName = node.kind === "outlineRow" ? node.example.label : node.scenario.name;
      const titleKey = node.kind === "outlineRow" ? "scenarioHistory.rowTitle" : "scenarioHistory.title";
      const picks = [
        {
          label: `$(file) ${deps.tr("scenarioHistory.openFeature")}`,
          description: path.basename(node.feature.filePath),
          action: "open" as const,
        },
        ...view.rows.map((row) => ({
          label: formatScenarioHistoryPickLabel(
            row,
            row.tally ? formatOutlineHistoryTally(row.tally, deps.tr) : undefined,
          ),
          description: row.durationMs !== undefined ? formatDuration(row.durationMs, "auto") : undefined,
          detail: scenarioHistoryDetail(row, deps.tr),
          action: "noop" as const,
          row,
        })),
      ];
      const selected = await vscode.window.showQuickPick(picks, {
        title: deps.tr(titleKey, { name: titleName }),
        placeHolder: deps.tr("scenarioHistory.placeholder"),
        matchOnDescription: true,
        matchOnDetail: true,
      });
      if (!selected || selected.action !== "open") {
        return;
      }
      try {
        await openFeatureAtLine(node.feature.filePath, openLine);
      } catch {
        void vscode.window.showWarningMessage(deps.tr("toast.unmappedOpenFailed"));
      }
    }),

    vscode.commands.registerCommand("bddPilot.searchTests", async () => {
      const query = await vscode.window.showInputBox({
        value: deps.treeProvider.getSearchQuery(),
        placeHolder: deps.tr("prompt.searchFilter"),
        prompt: deps.tr("prompt.searchClear"),
      });
      if (query !== undefined) {
        deps.treeProvider.setSearchQuery(query);
      }
    }),

    vscode.commands.registerCommand("bddPilot.searchTestsActive", () => {
      void vscode.commands.executeCommand("bddPilot.searchTests");
    }),

    vscode.commands.registerCommand("bddPilot.clearSearch", () => {
      deps.treeProvider.setSearchQuery("");
    }),

    vscode.commands.registerCommand("bddPilot.runFiltered", async () => {
      const targets = deps.treeProvider.getFilteredRunTargets();
      if (targets.length === 0) {
        void vscode.window.showInformationMessage(deps.tr("toast.searchNoMatches"));
        return;
      }
      const cap = readSearchRunCap();
      if (shouldConfirmSearchRunCap(targets.length, cap)) {
        const runLabel = deps.tr("action.runFiltered");
        const choice = await vscode.window.showWarningMessage(
          deps.tr("toast.runFilteredConfirm", { count: targets.length }),
          { modal: true },
          runLabel,
        );
        if (choice !== runLabel) {
          return;
        }
      }
      await deps.executeRun(targets, { origin: "command" });
    }),

    vscode.commands.registerCommand("bddPilot.selectProject", () => deps.selectProject()),

    vscode.commands.registerCommand("bddPilot.openStatusBarHub", () => deps.openStatusBarHub()),

    vscode.commands.registerCommand("bddPilot.selectStage", async () => {
      const locale = deps.localeService.getLocale();
      const items = buildStageHubPickItems(deps.getStage(), locale);
      const picked = await vscode.window.showQuickPick(
        items.map((item) => ({ label: item.label, description: item.description, value: item.value })),
        { placeHolder: deps.tr("prompt.selectStage", { current: deps.getStage() }) },
      );
      if (picked && isStage(picked.value)) {
        deps.setStage(picked.value);
        await deps.context.workspaceState.update(STAGE_KEY, picked.value);
        deps.refreshUi();
      }
    }),

    vscode.commands.registerCommand("bddPilot.selectMode", async () => {
      const locale = deps.localeService.getLocale();
      const items = buildModeHubPickItems(deps.getMode(), locale);
      const picked = await vscode.window.showQuickPick(
        items.map((item) => ({ label: item.label, description: item.description, value: item.value })),
        { placeHolder: deps.tr("prompt.selectMode", { current: deps.getMode() }) },
      );
      if (picked && isMode(picked.value)) {
        deps.setMode(picked.value);
        await deps.context.workspaceState.update(MODE_KEY, picked.value);
        deps.refreshUi();
      }
    }),

    vscode.commands.registerCommand("bddPilot.cancel", () => {
      const active = deps.getActiveRun();
      const intent = resolveCancelIntent({
        hasActiveRun: !!active,
        runAlreadyAborted: active?.signal.aborted === true,
        debugActive: deps.runService.isDebugActive(),
      });
      if (isTraceEnabled()) {
        trace("cancel.requested", {
          source: "pilot-command",
          intent,
          controllerId: active ? controllerIdOf(active) : undefined,
          signalAborted: active?.signal.aborted === true,
          debugActive: deps.runService.isDebugActive(),
        });
      }
      if (intent === "abort") {
        deps.abortActiveRun();
        writeRunTerminal("\n[bdd-pilot] Cancellation requested...\n");
        return;
      }
      if (intent === "forceUnlock") {
        deps.forceReleaseRunLock();
        writeRunTerminal("\n[bdd-pilot] Busy lock force-cleared.\n");
        void vscode.window.showInformationMessage(deps.tr("toast.forceUnlock"));
        return;
      }
      if (intent === "stopDebug") {
        deps.runService.cancelDebug();
        writeRunTerminal("\n[bdd-pilot] Cancellation requested...\n");
        armDebugTerminateWatchdog();
        return;
      }
      void vscode.window.showInformationMessage(deps.tr("toast.noActiveRun"));
    }),

    vscode.commands.registerCommand("bddPilot.runAll", async () => {
      await deps.executeRun({ kind: "all" }, { origin: "command" });
    }),

    vscode.commands.registerCommand("bddPilot.runNode", async (node: TreeNode) => {
      const target = toRunTarget(node);
      if (target) {
        await deps.executeRun(target, { origin: "tree" });
      }
    }),

    vscode.commands.registerCommand("bddPilot.debugNode", async (node: TreeNode) => {
      const target = toRunTarget(node);
      if (target) {
        await deps.executeRun(target, { debug: true, origin: "tree" });
      }
    }),

    vscode.commands.registerCommand("bddPilot.selectExamplesByParameter", async (node?: TreeNode) => {
      await runDeclaredExamples(deps, node, "parameter");
    }),

    vscode.commands.registerCommand("bddPilot.selectExamplesByTag", async (node?: TreeNode) => {
      await runDeclaredExamples(deps, node, "exampleTag");
    }),

    vscode.commands.registerCommand("bddPilot.runFromCodeLens", async (target: RunTarget, debug?: boolean) => {
      await deps.executeRun(target, { debug: !!debug, origin: "codeLens" });
    }),

    vscode.commands.registerCommand("bddPilot.rerunFailed", async (surface?: unknown) => {
      const dashboard = deps.buildDashboardContext();
      const decision = deps.runService.decideSessionRerun(
        deps.treeProvider.getDomains(),
        dashboard.activeProjectKey,
        readSettings().filterMapping,
      );
      const origin = surface === "dashboard" || surface === "post-run" ? surface : "command";
      traceRerunRequest(origin, decision);
      const priorExecutionId = deps.runService.sourceExecutionIdForSessionRerun();
      await performRerunDecision(decision, {
        notify: (toast) => {
          void vscode.window.showInformationMessage(deps.tr(toast));
        },
        executeTargets: (targets) => deps.executeRun(targets, { origin: "command", priorExecutionId }),
        executeOpaque: (filter) =>
          deps.executeRun({ kind: "all" }, { rawFilter: filter, origin: "command", priorExecutionId }),
      });
    }),

    vscode.commands.registerCommand("bddPilot.saveProfile", async () => {
      const name = await vscode.window.showInputBox({ prompt: deps.tr("prompt.profileName") });
      if (!name) {
        return;
      }
      const filter = await vscode.window.showInputBox({
        prompt: deps.tr("prompt.profileFilter"),
        placeHolder: deps.tr("prompt.profileFilterExample"),
      });
      if (!filter) {
        return;
      }
      const profile: ExecutionProfile = {
        id: `profile-${Date.now()}`,
        name,
        filter,
      };
      await deps.profileStore.save(profile);
      void vscode.window.showInformationMessage(deps.tr("toast.profileSaved", { name }));
    }),

    vscode.commands.registerCommand("bddPilot.runProfile", async () => {
      const profiles = deps.profileStore.list();
      if (profiles.length === 0) {
        void vscode.window.showInformationMessage(deps.tr("toast.noProfilesRun"));
        return;
      }
      const picked = await vscode.window.showQuickPick(
        profiles.map((p) => ({ label: p.name, description: p.filter, profile: p })),
        { placeHolder: deps.tr("prompt.selectProfileRun") },
      );
      if (picked) {
        await deps.executeRun({ kind: "all" }, { rawFilter: picked.profile.filter, runKind: "profile", origin: "command" });
      }
    }),

    vscode.commands.registerCommand("bddPilot.manageProfiles", async () => {
      const profiles = deps.profileStore.list();
      if (profiles.length === 0) {
        void vscode.window.showInformationMessage(deps.tr("toast.noProfilesManage"));
        return;
      }
      const picked = await vscode.window.showQuickPick(
        profiles.map((p) => ({ label: p.name, description: p.filter, id: p.id })),
        { placeHolder: deps.tr("prompt.selectProfileDelete") },
      );
      if (picked) {
        await deps.profileStore.remove(picked.id);
        void vscode.window.showInformationMessage(deps.tr("toast.profileRemoved", { name: picked.label }));
      }
    }),

    vscode.commands.registerCommand("bddPilot.cycleTreeGroupBy", async () => {
      const cfg = vscode.workspace.getConfiguration("bddPilot");
      const current = cfg.get<string>("tree.groupBy", "domain");
      const next = current === "tag" ? "domain" : "tag";
      await cfg.update("tree.groupBy", next, vscode.ConfigurationTarget.Workspace);
      deps.updateTreeGroupByContext();
      void vscode.window.showInformationMessage(
        next === "tag" ? deps.tr("toast.treeGroupByTag") : deps.tr("toast.treeGroupByDomain"),
      );
    }),

    vscode.commands.registerCommand("bddPilot.cycleTreeGroupByDomain", () => {
      void vscode.commands.executeCommand("bddPilot.cycleTreeGroupBy");
    }),

    vscode.commands.registerCommand("bddPilot.cycleTreeGroupByTag", () => {
      void vscode.commands.executeCommand("bddPilot.cycleTreeGroupBy");
    }),

    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("bddPilot")) {
        return;
      }
      if (e.affectsConfiguration(LIFECYCLE_TRACE_CONFIGURATION)) {
        syncLifecycleTrace(deps.output);
      }
      if (!shouldRediscoverFeatures((section) => e.affectsConfiguration(section))) {
        deps.treeProvider.rerender();
        flushPresentation({ cause: "configuration", treeVisible: deps.treeView.visible });
        return;
      }
      deps.refreshAll("configuration");
      deps.refreshUi();
    }),

    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc.fileName.toLowerCase().endsWith(".feature")) {
        deps.onFeatureDocumentSaved(doc.uri.fsPath, doc.getText());
      }
    }),

    vscode.workspace.onDidDeleteFiles((event) => {
      const paths = event.files
        .map((file) => file.fsPath)
        .filter((filePath) => filePath.toLowerCase().endsWith(".feature"));
      if (paths.length > 0) {
        deps.onFeatureFilesDeleted(paths);
      }
    }),

    vscode.workspace.onDidRenameFiles((event) => {
      const moves = event.files
        .filter(
          (file) =>
            file.oldUri.fsPath.toLowerCase().endsWith(".feature") ||
            file.newUri.fsPath.toLowerCase().endsWith(".feature"),
        )
        .map((file) => ({ oldPath: file.oldUri.fsPath, newPath: file.newUri.fsPath }));
      if (moves.length > 0) {
        deps.onFeatureFilesRenamed(moves);
      }
    }),

    deps.runService.onDebugEnded(() => {
      clearDebugTerminateWatchdog();
      deps.handleDebugSessionEnded();
    }),
    { dispose: () => clearDebugTerminateWatchdog() },
  ];
}

async function runDeclaredExamples(
  deps: RegisterCommandsDeps,
  node: TreeNode | undefined,
  kind: "parameter" | "exampleTag",
): Promise<void> {
  if (!node || node.kind !== "scenario") {
    return;
  }
  const result = await conductDeclaredRowSelection({
    started: loadDeclaredRowContext(deps, node),
    kind,
    pick: (step, items) => pickDeclared(deps, step, items),
    confirm: (notice) => confirmDeclared(deps, notice),
    reload: () => loadDeclaredRowContext(deps, node),
  });
  if (result.action === "run") {
    await deps.executeRun(result.targets, { origin: "tree", declaredSelection: result.gate });
    return;
  }
  const key = declaredStopMessage(result.reason);
  if (key) {
    void vscode.window.showWarningMessage(deps.tr(key));
  }
}

function loadDeclaredRowContext(
  deps: RegisterCommandsDeps,
  node: Extract<TreeNode, { kind: "scenario" }>,
): DeclaredRowRunContext | undefined {
  let content: string;
  try {
    content = readFeatureContent(node.feature.filePath);
  } catch {
    return undefined;
  }
  const feature = parseFeature(node.feature.filePath, content);
  const scenario = feature.scenarios.find(
    (candidate) => candidate.line === node.scenario.line && candidate.name === node.scenario.name,
  );
  const source = readSourceRevision([node.feature.filePath]);
  if (!scenario || !source.revision) {
    return undefined;
  }
  const project = deps.getProjectContext();
  const settings = readSettings();
  return {
    feature,
    scenario,
    outline: readDeclaredOutline(feature, scenario),
    sourceRevision: source.revision,
    projectDir: project?.projectDir ?? "",
    testTarget: project?.testTarget ?? "",
    runner: readTestRunner(project?.projectDir ?? "", process.env),
    facts: readProjectSelectionFacts(project?.testTarget, project?.projectDir ?? ""),
    mapping: settings.filterMapping,
  };
}

async function pickDeclared(
  deps: RegisterCommandsDeps,
  step: "header" | "value" | "tag",
  items: readonly DeclaredPick[],
): Promise<string | undefined> {
  const placeHolder =
    step === "header"
      ? deps.tr("select.declaredRows.header")
      : step === "tag"
        ? deps.tr("select.declaredRows.tag")
        : deps.tr("select.declaredRows.value");
  const picked = await vscode.window.showQuickPick<vscode.QuickPickItem & { id: string }>(
    items.map((item) => ({
      label: item.empty ? deps.tr("tooltip.emptyValue") : item.label,
      description: deps.tr("select.declaredRows.count", { count: item.count }),
      id: item.id,
    })),
    { placeHolder },
  );
  return picked?.id;
}

async function confirmDeclared(deps: RegisterCommandsDeps, notice: DeclaredRowNotice): Promise<boolean> {
  const parts: string[] = [];
  if (notice.incomplete) {
    parts.push(deps.tr("select.declaredRows.incomplete"));
  }
  if (notice.duplicateHeader) {
    parts.push(deps.tr("select.declaredRows.duplicateHeader"));
  }
  if (notice.extraCount > 0) {
    parts.push(
      deps.tr("select.declaredRows.extra", {
        count: notice.extraCount,
        rows: notice.extraRowIndexes.join(", "),
      }),
    );
  }
  parts.push(
    deps.tr("select.declaredRows.confirm", {
      requested: notice.requestedCount,
      precision: notice.precision,
    }),
  );
  const run = deps.tr("action.run");
  const choice = await vscode.window.showWarningMessage(parts.join(""), { modal: true }, run);
  return choice === run;
}

function declaredStopMessage(reason: string): MessageKey | undefined {
  switch (reason) {
    case "empty":
      return "toast.declaredSelectionNone";
    case "not-representable":
    case "opaque":
      return "toast.declaredSelectionBlocked";
    case "unknown":
      return "toast.declaredSelectionUnknown";
    case "stale-pick":
    case "stale-confirm":
      return "toast.declaredSelectionStale";
    case "no-project":
      return "toast.projectNotFound";
    default:
      return undefined;
  }
}
