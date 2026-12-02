import * as path from "path";
import * as vscode from "vscode";
import { maybeWriteLastFailureArtifactFromRehydrate } from "../core/diagnostics/lastFailureArtifact";
import { buildFailureSnapshotFromHistoryEntry } from "../core/diagnostics/failureSnapshotFromArtifacts";
import { RehydrateNotice } from "../core/results/rehydrateNotice";
import { planRestoredCommit, restoredEvidence } from "../core/results/resultEvidence";
import { RunTarget } from "../core/runner/runTarget";
import { UnifiedSummary } from "../core/results/resultLoader";
import { ReconciliationReport } from "../core/results/reconciliation";
import { unobservedLeaves } from "../core/results/reconciliationPaint";
import { leafCompatible, sourceStillCompatible } from "../core/results/reconciliation";
import { freezeCatalog } from "../core/results/frozenCatalog";
import { catalogFeaturePaths } from "../core/results/frozenCatalog";
import { readSourceRevision } from "../core/results/rowIdentity";
import { TreeMappingReport } from "../core/results/trxTreeMapping";
import {
  planHonestyOutput,
} from "../core/results/mappingReportFormat";
import { clearLastMappingReport, setLastMappingReport } from "../core/results/lastMappingReport";
import { buildSkipReasonSnapshot } from "../core/results/skipReasonSnapshot";
import { MessageKey } from "../core/i18n";
import { OutcomeStore } from "../providers/outcomeStore";
import { RunService } from "../providers/runService";
import { TestTreeProvider } from "../providers/testTreeProvider";
import { ProjectContext } from "../providers/testController";
import { readAiSettings, readOutcomeRehydrateSettings } from "./extensionSettings";
import { identityForExecutedTarget } from "./projectIdentity";
import { selectStoredFailureSnapshot } from "../core/diagnostics/failureSnapshotScope";
import { SKIP_REASON_SNAPSHOT_KEY } from "./storageKeys";
import { isTraceEnabled, trace } from "../core/observability/lifecycleTrace";

export interface RehydrateDeps {
  context: vscode.ExtensionContext;
  output: vscode.OutputChannel;
  tr: (key: MessageKey, params?: Record<string, string | number>) => string;
  runService: RunService;
  outcomeStore: OutcomeStore;
  treeProvider: TestTreeProvider;
  refreshManaged: () => void;
  refreshPilotSurfaces: () => void;
  getProjectContext: () => ProjectContext | undefined;
  isRunActive: () => boolean;
  getRehydrateNotice: () => RehydrateNotice | undefined;
  setRehydrateNotice: (notice: RehydrateNotice | undefined) => void;
}

function storedKey(featurePath: string, line: number, name: string, rowIndex?: number): string {
  const scenario = `${featurePath}::${line}::${name}`;
  return rowIndex === undefined ? scenario : `${scenario}::row${rowIndex}`;
}

function paintStoredEntry(
  store: OutcomeStore,
  domains: import("../core/gherkin/model").DomainGroup[],
  projectDir: string,
  entry: import("../core/results/runHistory").RunHistoryEntry,
): { painted: boolean; label: string } {
  if (entry.attribution === "reconciliation-v1") {
    const persisted = entry.reconciliation;
    if (!persisted || persisted.sourceReview !== "unchanged") {
      return { painted: false, label: "source-unverified" };
    }
    const current = readSourceRevision(catalogFeaturePaths(domains));
    if (!sourceStillCompatible(persisted.sourceRevision, current.revision)) {
      return { painted: false, label: "source-changed" };
    }
    const catalog = freezeCatalog(domains, { generatorHint: "unverified", config: { admission: "admitted", causes: [] } }, projectDir);
    let painted = 0;
    for (const scenario of entry.scenarios) {
      if (!scenario.featurePath.trim()) {
        continue;
      }
      const key = storedKey(scenario.featurePath, scenario.scenarioLine, scenario.scenarioName, scenario.rowIndex);
      if (!leafCompatible({ key, rowIndex: scenario.rowIndex, rowFingerprint: scenario.rowFingerprint }, catalog)) {
        continue;
      }
      store.set(key, scenario.outcome, scenario.durationMs, scenario.errorMessage);
      painted += 1;
    }
    return { painted: painted > 0, label: painted > 0 ? "reconciliation-v1" : "incompatible" };
  }
  let painted = 0;
  for (const scenario of entry.scenarios) {
    if (!scenario.featurePath.trim() || scenario.scenarioLine <= 0) {
      continue;
    }
    store.set(
      storedKey(scenario.featurePath, scenario.scenarioLine, scenario.scenarioName, scenario.rowIndex),
      scenario.outcome,
      scenario.durationMs,
      scenario.errorMessage,
    );
    painted += 1;
  }
  return { painted: painted > 0, label: painted > 0 ? "legacy" : "legacy-empty" };
}

export function createRehydrateHandlers(deps: RehydrateDeps) {
  function persistSkipReasonSnapshot(report: TreeMappingReport | undefined): void {
    if (!report || report.inScope === 0) {
      return;
    }
    const lastHistory = deps.runService.getHistory().at(-1);
    const trxPath = lastHistory?.trxPath ? path.resolve(lastHistory.trxPath) : undefined;
    const snapshot = buildSkipReasonSnapshot({
      report,
      store: deps.outcomeStore,
      trxPath,
    });
    void deps.context.workspaceState.update(SKIP_REASON_SNAPSHOT_KEY, snapshot);
  }

  function logTreeMapping(report: TreeMappingReport | undefined): void {
    if (!report) {
      clearLastMappingReport();
      return;
    }
    const honesty = planHonestyOutput(report);
    const honestyOnly = report.inScope === 0;
    if (honestyOnly && !honesty.unused && !honesty.ambiguous && honesty.sharedCount === 0) {
      clearLastMappingReport();
      return;
    }
    setLastMappingReport(report);
    if (!honestyOnly) {
      persistSkipReasonSnapshot(report);
    }
  }

  function applyRunSummaryToTree(
    summary: UnifiedSummary,
    _targets: RunTarget[],
    options?: { canceled?: boolean; rawFilter?: boolean; reconciliation?: ReconciliationReport },
  ): void {
    if (options?.reconciliation) {
      deps.treeProvider.applyVerdict(options.reconciliation);
      const leaves = unobservedLeaves(options.reconciliation);
      if (leaves.length > 0) {
        setLastMappingReport({
          inScope: leaves.length,
          mapped: 0,
          unmapped: leaves.length,
          unmappedLeaves: leaves,
        });
      } else {
        clearLastMappingReport();
      }
    } else {
      clearLastMappingReport();
    }
    deps.refreshPilotSurfaces();
    deps.refreshManaged();
    if (isTraceEnabled()) {
      trace("results.published", {
        mode: options?.rawFilter || _targets.length === 0 ? "unscoped" : "scoped",
        total: summary.total,
        canceled: options?.canceled === true,
      });
    }
  }

  function tryRehydrateOutcomes(): void {
    const tracing = isTraceEnabled();
    const started = tracing ? performance.now() : 0;
    if (tracing) {
      trace("rehydrate.start");
    }
    const finish = (result: string): void => {
      if (!tracing) {
        return;
      }
      trace("rehydrate.finish", {
        result,
        durationMs: Math.round(performance.now() - started),
      });
    };

    const rehydrate = readOutcomeRehydrateSettings();
    if (!rehydrate.enabled) {
      finish("disabled");
      return;
    }
    if (deps.isRunActive()) {
      finish("run-active");
      return;
    }
    if (!deps.outcomeStore.isEmpty()) {
      finish("store-not-empty");
      return;
    }

    const ctx = deps.getProjectContext();
    if (!ctx) {
      finish("no-project");
      return;
    }

    const identity = identityForExecutedTarget(ctx.testTarget);
    const entry = [...deps.runService.getHistory()]
      .reverse()
      .find((item) => !identity?.projectKey || !item.projectKey || item.projectKey === identity.projectKey);
    if (!entry) {
      finish("no-verdict");
      return;
    }
    const lastHistory = entry;
    const token = deps.outcomeStore.beginExclusiveWrite();
    const painted = paintStoredEntry(deps.outcomeStore, deps.treeProvider.getDomains(), ctx.projectDir, entry);
    const publication = planRestoredCommit(entry, painted.label);
    if (!publication || !deps.outcomeStore.commitExclusiveEvidence(token, restoredEvidence(publication))) {
      deps.outcomeStore.abandonExclusiveWrite(token);
    }
    if (!painted.painted) {
      finish(painted.label);
      return;
    }
    deps.refreshManaged();
    deps.setRehydrateNotice({
      trxFileName: entry.trxPath ? path.basename(entry.trxPath) : "history",
      mtimeMs: entry.timestamp,
      passed: entry.passed,
      failed: entry.failed,
      skipped: entry.skipped,
      total: entry.total,
    });
    deps.refreshPilotSurfaces();

    if (readAiSettings().rehydrateFromTrx && lastHistory && lastHistory.failed > 0 && !deps.isRunActive()) {
      const aiSnapshot = buildFailureSnapshotFromHistoryEntry({
        projectDir: ctx.projectDir,
        entry: lastHistory,
        trxAbsolutePath: entry.trxPath ?? "",
      });
      if (aiSnapshot) {
        if (!aiSnapshot.projectKey && identity?.projectKey) {
          aiSnapshot.projectKey = identity.projectKey;
        }
        const stored = deps.runService.getLastFailedRunSnapshot();
        if (selectStoredFailureSnapshot(stored, identity?.projectKey).mayReplaceStored) {
          deps.runService.hydrateLastFailedRunSnapshot(aiSnapshot);
        }
      }
    }

    maybeWriteLastFailureArtifactFromRehydrate({
      projectDir: ctx.projectDir,
      trxAbsolutePath: entry.trxPath ?? "",
      summary: {
        source: entry.source === "cucumber" ? "cucumber" : "trx",
        total: entry.total,
        passed: entry.passed,
        failed: entry.failed,
        skipped: entry.skipped,
        results: [],
      },
      trxMtimeMs: entry.timestamp,
      workspaceRoot: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
      history: lastHistory
        ? { stage: lastHistory.stage, mode: lastHistory.mode, filter: lastHistory.filter }
        : undefined,
    });
    finish("applied");
  }

  return { tryRehydrateOutcomes, applyRunSummaryToTree, logTreeMapping };
}

export type RehydrateHandlers = ReturnType<typeof createRehydrateHandlers>;
