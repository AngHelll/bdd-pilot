import * as path from "path";
import * as vscode from "vscode";
import { Stage } from "../core/config/types";
import { buildAiFailureContext } from "../core/diagnostics/aiFailureContext";
import { buildFailureSnapshotFromHistoryEntry } from "../core/diagnostics/failureSnapshotFromArtifacts";
import {
  buildFailureTriage,
} from "../core/diagnostics/failureTriage";
import {
  clearLastFailureTriage,
  setLastFailureTriage,
} from "../core/diagnostics/lastFailureTriage";
import { DomainGroup } from "../core/gherkin/model";
import {
  buildMatchingDebugPack,
  collectMatchingDebugLayoutLeaves,
} from "../core/results/matchingDebugPack";
import { getLastMappingReport } from "../core/results/lastMappingReport";
import { getMatchingDebugSource } from "../core/results/matchingDebugSession";
import { readTreeGroupBy } from "../providers/treeSettings";
import {
  buildPostRunFeedback,
  PostRunFeedbackRequest,
  PostRunFeedbackViewModel,
} from "../core/feedback/postRunFeedback";
import { showRunTerminal } from "./runTerminal";
import { MessageKey } from "../core/i18n";
import { findPilotTrxCandidates } from "../core/results/pilotTrxDiscovery";
import { selectContextualTrx } from "../core/results/historyContext";
import { selectStoredFailureSnapshot } from "../core/diagnostics/failureSnapshotScope";
import { identityForExecutedTarget } from "./projectIdentity";
import { TestResult } from "../core/results/trxParser";
import { ProjectContext } from "../providers/testController";
import { LocaleService } from "../providers/localeService";
import { RunService } from "../providers/runService";
import {
  readAiSettings,
  readAnalyzeOptions,
  readAutoShowOutput,
  readOutcomeRehydrateSettings,
  readPostRunToast,
  readSettings,
} from "./extensionSettings";
import { shouldAutoShowOutput } from "../core/results/failureTreeNav";

export interface PostRunDeps {
  context: vscode.ExtensionContext;
  output: vscode.OutputChannel;
  localeService: LocaleService;
  runService: RunService;
  tr: (key: MessageKey, params?: Record<string, string | number>) => string;
  copyFailureContextForAi: () => Promise<void>;
  getDomains: () => DomainGroup[];
  getActiveProjectKey: () => string | undefined;
}

export function createPostRunHandlers(deps: PostRunDeps) {
  function appendFailureTriageToOutput(summary: {
    failed: number;
    results: TestResult[];
  }): ReturnType<typeof buildFailureTriage> {
    if (summary.failed <= 0 || summary.results.length === 0) {
      clearLastFailureTriage();
      return undefined;
    }
    const triage = buildFailureTriage(summary.results, deps.getDomains());
    setLastFailureTriage(triage);
    return triage;
  }

  function presentPostRunFeedback(vm: PostRunFeedbackViewModel | undefined): void {
    if (!vm?.message) {
      return;
    }
    const labels = vm.actions.map((action) => {
      switch (action) {
        case "showOutput":
          return deps.tr("action.showOutput");
        case "jumpToFailure":
          return deps.tr("action.jumpToFailure");
        case "rerunFailed":
          return deps.tr("action.rerunFailed");
        case "copyForAi":
          return deps.tr("action.copyForAi");
      }
    });
    const show =
      vm.severity === "error"
        ? vscode.window.showErrorMessage
        : vm.severity === "warning"
          ? vscode.window.showWarningMessage
          : vscode.window.showInformationMessage;
    void show(vm.message, ...labels).then((choice) => {
      if (choice === deps.tr("action.showOutput")) {
        showRunTerminal(true);
      } else if (choice === deps.tr("action.jumpToFailure")) {
        void vscode.commands.executeCommand("bddPilot.jumpToFirstFailure");
      } else if (choice === deps.tr("action.rerunFailed")) {
        void vscode.commands.executeCommand("bddPilot.rerunFailed", "post-run");
      } else if (choice === deps.tr("action.copyForAi")) {
        void deps.copyFailureContextForAi();
      }
    });
  }

  function maybeAutoShowOutput(request: PostRunFeedbackRequest): void {
    if (request.debug) {
      return;
    }
    if (
      shouldAutoShowOutput(readAutoShowOutput(), {
        exitCode: request.exitCode,
        failed: request.summary?.failed ?? 0,
        canceled: request.canceled,
      })
    ) {
      showRunTerminal(true);
    }
  }

  function notifyPostRunFeedback(request: PostRunFeedbackRequest): void {
    let failureTriage: ReturnType<typeof buildFailureTriage>;
    if (!request.debug && request.summary && request.summary.failed > 0) {
      failureTriage = appendFailureTriageToOutput({
        failed: request.summary.failed,
        results: request.summary.results,
      });
    } else if (!request.debug) {
      clearLastFailureTriage();
    }
    maybeAutoShowOutput(request);
    const vm = buildPostRunFeedback({
      ...request,
      locale: deps.localeService.getLocale(),
      analyzeOptions: {
        ...readAnalyzeOptions(deps.localeService.getLocale()),
        trxSummary: request.summary
          ? {
              total: request.summary.total,
              passed: request.summary.passed,
              failed: request.summary.failed,
              skipped: request.summary.skipped,
              results: request.summary.results,
            }
          : undefined,
      },
      toastMode: readPostRunToast(),
      canRerunFailed:
        deps.runService.decideSessionRerun(
          deps.getDomains(),
          deps.getActiveProjectKey(),
          readSettings().filterMapping,
        ).kind !== "unavailable",
      canCopyForAi: readAiSettings().enabled && !!deps.runService.getLastFailedRunSnapshot(),
      failureTriage,
    });
    presentPostRunFeedback(vm);
  }

  return {
    notifyPostRunFeedback,
    presentPostRunFeedback,
    appendFailureTriageToOutput,
  };
}

export function createCopyFailureContextForAi(deps: {
  context: vscode.ExtensionContext;
  runService: RunService;
  localeService: LocaleService;
  tr: (key: MessageKey, params?: Record<string, string | number>) => string;
  getProjectContext: () => ProjectContext | undefined;
  isRunActive: () => boolean;
}): () => Promise<void> {
  return async (): Promise<void> => {
    const active = identityForExecutedTarget(deps.getProjectContext()?.testTarget);
    const stored = deps.runService.getLastFailedRunSnapshot();
    const decision = selectStoredFailureSnapshot(stored, active?.projectKey);
    let snapshot = decision.present;
    const ai = readAiSettings();
    if (!snapshot && ai.rehydrateFromTrx && !deps.isRunActive() && active?.projectKey) {
      const ctx = deps.getProjectContext();
      if (ctx) {
        const outcomeAge = readOutcomeRehydrateSettings();
        const matched = selectContextualTrx({
          activeKey: active.projectKey,
          history: deps.runService.getHistory(),
          candidates: findPilotTrxCandidates(ctx.projectDir),
          maxAgeMs: outcomeAge.maxAgeMs,
        });
        if (matched) {
          snapshot = buildFailureSnapshotFromHistoryEntry({
            projectDir: ctx.projectDir,
            entry: matched.entry,
            trxAbsolutePath: matched.candidate.absolutePath,
          });
          if (snapshot) {
            if (!snapshot.projectKey) {
              snapshot.projectKey = active.projectKey;
            }
            if (decision.mayReplaceStored) {
              deps.runService.hydrateLastFailedRunSnapshot(snapshot);
            }
          }
        }
      }
    }

    if (!snapshot) {
      void vscode.window.showInformationMessage(deps.tr("toast.noFailureContext"));
      return;
    }

    const sensitiveStages = new Set<Stage>(["stg", "prod"]);
    if (sensitiveStages.has(snapshot.stage as Stage)) {
      const copyAnyway = deps.tr("action.copyAnyway");
      const choice = await vscode.window.showWarningMessage(
        deps.tr("toast.failureContextProdWarning"),
        { modal: true },
        copyAnyway,
      );
      if (choice !== copyAnyway) {
        return;
      }
    }

    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const trxFile = snapshot.trxPath ? path.basename(snapshot.trxPath) : "TRX";
    const markdown = buildAiFailureContext(snapshot, {
      maxOutputLines: ai.contextMaxOutputLines,
      extensionVersion: deps.context.extension.packageJSON.version,
      workspaceRoot,
      analyzeOptions: {
        ...readAnalyzeOptions(deps.localeService.getLocale()),
        trxSummary: snapshot.trxSummary,
      },
      rehydratedFromTrxNote:
        snapshot.provenance === "rehydrated-trx"
          ? deps.tr("ai.rehydratedFromTrxNote", { file: trxFile })
          : undefined,
      outputNotRetainedNote:
        snapshot.provenance === "rehydrated-trx" && !snapshot.outputForAnalysis.trim()
          ? deps.tr("ai.outputNotRetained")
          : undefined,
    });
    await vscode.env.clipboard.writeText(markdown);
    void vscode.window.showInformationMessage(deps.tr("toast.failureContextCopied"));
  };
}

/** Copies the last session `dotnet test …` line (CF1 Cockpit fidelity). */
export function createCopyEffectiveDotnetCommand(deps: {
  runService: RunService;
  tr: (key: MessageKey, params?: Record<string, string | number>) => string;
}): () => Promise<void> {
  return async (): Promise<void> => {
    const snapshot = deps.runService.getLastEffectiveDotnetCommand();
    if (!snapshot) {
      void vscode.window.showInformationMessage(deps.tr("toast.noEffectiveCommand"));
      return;
    }
    await vscode.env.clipboard.writeText(snapshot.commandLine);
    void vscode.window.showInformationMessage(deps.tr("toast.effectiveCommandCopied"));
  };
}

/** Copies Matching Debug Pack from last session mapping report (D1 + D3 layout). */
export function createCopyMatchingDebugPack(deps: {
  context: vscode.ExtensionContext;
  runService: RunService;
  tr: (key: MessageKey, params?: Record<string, string | number>) => string;
  getDomains: () => DomainGroup[];
  getProjectContext: () => ProjectContext | undefined;
}): () => Promise<void> {
  return async (): Promise<void> => {
    const report = getLastMappingReport();
    if (!report) {
      void vscode.window.showInformationMessage(deps.tr("toast.noMatchingReport"));
      return;
    }

    const session = deps.runService.getLastRunSnapshot();
    const lastHistory = deps.runService.getHistory().at(-1);
    const debugSource = getMatchingDebugSource();
    const projectCtx = deps.getProjectContext();
    const projectDir = session?.projectDir ?? projectCtx?.projectDir ?? "";
    const layoutLeaves = collectMatchingDebugLayoutLeaves(report, deps.getDomains());
    const markdown = buildMatchingDebugPack({
      report,
      meta: {
        stage: session?.stage ?? lastHistory?.stage ?? "unknown",
        mode: session?.mode ?? lastHistory?.mode ?? "unknown",
        filter: session?.filter ?? lastHistory?.filter,
        testTarget: session?.testTarget,
        extensionVersion: deps.context.extension.packageJSON.version as string,
      },
      candidatesByLabel: debugSource?.candidatesByLabel,
      layout: {
        projectDir: projectDir || ".",
        groupBy: readTreeGroupBy(),
        leaves: layoutLeaves,
      },
    });

    if (!markdown) {
      void vscode.window.showInformationMessage(deps.tr("toast.matchingDebugNoGaps"));
      return;
    }

    await vscode.env.clipboard.writeText(markdown);
    void vscode.window.showInformationMessage(deps.tr("toast.matchingDebugCopied"));
  };
}

export type PostRunHandlers = ReturnType<typeof createPostRunHandlers>;
