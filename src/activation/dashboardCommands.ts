import * as vscode from "vscode";
import {
  canClearDashboardHistory,
  DashboardWebviewCommand,
} from "../core/results/dashboardActions";
import { isExecutionId } from "../core/runner/executionIdentity";
import { decideHistoryRerun, performRerunDecision, traceRerunRequest } from "../core/runner/rerunDecision";
import { resolveFlakyFeaturePath } from "../core/results/flakyDashboard";
import { DeclaredSelectionGate } from "../core/runner/declaredRowSelection";
import { RunTarget } from "../core/runner/runTarget";
import { MessageKey } from "../core/i18n";
import { ExecutionOrigin, RunKind } from "../core/results/runHistory";
import { DashboardContext } from "../providers/dashboardPanel";
import { RunService } from "../providers/runService";
import { TestTreeProvider } from "../providers/testTreeProvider";
import { showRunTerminal } from "./runTerminal";

export type ExecuteRunFn = (
  target: RunTarget | RunTarget[],
  opts?: {
    debug?: boolean;
    rawFilter?: string;
    runKind?: RunKind;
    origin?: ExecutionOrigin;
    priorExecutionId?: string;
    declaredSelection?: DeclaredSelectionGate;
  },
) => Promise<void>;

export interface DashboardCommandsDeps {
  output: vscode.OutputChannel;
  runService: RunService;
  treeProvider: TestTreeProvider;
  tr: (key: MessageKey, params?: Record<string, string | number>) => string;
  buildDashboardContext: () => DashboardContext;
  copyFailureContextForAi: () => Promise<void>;
  executeRun: ExecuteRunFn;
}

export function createDashboardCommands(deps: DashboardCommandsDeps) {
  async function openFlakyScenario(target: {
    featurePath: string;
    scenarioLine: number;
  }): Promise<void> {
    try {
      const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
      const resolvedPath = resolveFlakyFeaturePath(target.featurePath, roots);
      const uri = vscode.Uri.file(resolvedPath);
      const doc = await vscode.workspace.openTextDocument(uri);
      const line = Math.max(0, target.scenarioLine - 1);
      const position = new vscode.Position(line, 0);
      const range = new vscode.Range(position, position);
      const editor = await vscode.window.showTextDocument(doc, { selection: range });
      editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
    } catch {
      void vscode.window.showWarningMessage(deps.tr("dashboard.flakyOpenFailed"));
    }
  }

  async function handleDashboardCommand(command: DashboardWebviewCommand): Promise<void> {
    const ctx = deps.buildDashboardContext();
    const target = ctx.actions?.target;
    switch (command) {
      case "showOutput":
        showRunTerminal(true);
        return;
      case "copyForAi":
        await deps.copyFailureContextForAi();
        return;
      case "rerunFailed": {
        if (!target) {
          return;
        }
        if (target.kind === "session") {
          await vscode.commands.executeCommand("bddPilot.rerunFailed", "dashboard");
          return;
        }
        if (!target.entryId) {
          return;
        }
        const entry = deps.runService.getHistory().find((e) => e.id === target.entryId);
        if (!entry) {
          return;
        }
        const decision = decideHistoryRerun({
          entry,
          activeProjectKey: ctx.activeProjectKey,
          domains: deps.treeProvider.getDomains(),
        });
        traceRerunRequest("dashboard", decision);
        const priorExecutionId = isExecutionId(entry.id) ? entry.id : undefined;
        await performRerunDecision(decision, {
          notify: (toast) => {
            void vscode.window.showInformationMessage(deps.tr(toast));
          },
          executeTargets: (targets) => deps.executeRun(targets, { origin: "dashboard", priorExecutionId }),
          executeOpaque: (filter) =>
            deps.executeRun({ kind: "all" }, { rawFilter: filter, origin: "dashboard", priorExecutionId }),
        });
        return;
      }
      case "clearHistory": {
        if (!canClearDashboardHistory(deps.buildDashboardContext().running === true)) {
          return;
        }
        const action = deps.tr("dashboard.clearHistoryAction");
        const choice = await vscode.window.showWarningMessage(
          deps.tr("dashboard.clearHistoryConfirm"),
          { modal: true },
          action,
        );
        if (choice !== action) {
          return;
        }
        if (!canClearDashboardHistory(deps.buildDashboardContext().running === true)) {
          return;
        }
        deps.runService.setHistory([]);
        return;
      }
    }
  }

  return { handleDashboardCommand, openFlakyScenario };
}

export type DashboardCommands = ReturnType<typeof createDashboardCommands>;
