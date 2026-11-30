import { LastRunSnapshot } from "../diagnostics/aiFailureContext";
import { DomainGroup } from "../gherkin/model";
import { isCanceledRun } from "./dashboardLastKnown";
import { FilterMappingConfig } from "../runner/filterMapping";
import { decideHistoryRerun, RerunDecision } from "../runner/rerunDecision";
import { RunHistoryEntry } from "./runHistory";

export interface DashboardActionTarget {
  kind: "session" | "history";
  entryId?: string;
  failed: number;
  stage: string;
  mode: string;
  filter?: string;
  timestamp: number;
}

export interface DashboardActionsViewModel {
  target?: DashboardActionTarget;
  canRerunFailed: boolean;
  canCopyForAi: boolean;
  aiEnabled: boolean;
}

export interface BuildDashboardActionsOptions {
  history: RunHistoryEntry[];
  sessionSnapshot?: LastRunSnapshot;
  /** Decision for the session slot, already revalidated against the current snapshot. */
  sessionDecision?: RerunDecision;
  activeProjectKey?: string;
  domains?: DomainGroup[];
  filterMapping?: FilterMappingConfig;
  aiEnabled: boolean;
}

export function resolveDashboardActionTarget(
  history: RunHistoryEntry[],
  sessionSnapshot?: LastRunSnapshot,
): DashboardActionTarget | undefined {
  if (sessionSnapshot && sessionSnapshot.summary.failed > 0) {
    return {
      kind: "session",
      failed: sessionSnapshot.summary.failed,
      stage: sessionSnapshot.stage,
      mode: sessionSnapshot.mode,
      filter: sessionSnapshot.filter,
      timestamp: sessionSnapshot.timestamp,
    };
  }

  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i]!;
    if (entry.failed > 0 && !isCanceledRun(entry)) {
      return targetFromHistoryEntry(entry);
    }
  }

  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i]!;
    if (entry.failed > 0 && isCanceledRun(entry)) {
      return targetFromHistoryEntry(entry);
    }
  }

  return undefined;
}

export function buildDashboardActionsViewModel(
  options: BuildDashboardActionsOptions,
): DashboardActionsViewModel {
  const target = resolveDashboardActionTarget(options.history, options.sessionSnapshot);
  if (!target) {
    return { canRerunFailed: false, canCopyForAi: false, aiEnabled: options.aiEnabled };
  }

  const historyEntry =
    target.kind === "history" && target.entryId
      ? options.history.find((e) => e.id === target.entryId)
      : undefined;

  const canRerunFailed = canRerunFailedForTarget(
    target,
    options.sessionDecision,
    historyEntry,
    options.domains,
    options.activeProjectKey,
  );

  const canCopyForAi =
    options.aiEnabled && target.kind === "session" && !!options.sessionSnapshot;

  return {
    target,
    canRerunFailed,
    canCopyForAi,
    aiEnabled: options.aiEnabled,
  };
}

export function canRerunFailedForTarget(
  target: DashboardActionTarget,
  sessionDecision: RerunDecision | undefined,
  historyEntry: RunHistoryEntry | undefined,
  domains: DomainGroup[] | undefined,
  activeProjectKey: string | undefined,
): boolean {
  if (target.kind === "session") {
    return !!sessionDecision && sessionDecision.kind !== "unavailable";
  }
  if (!historyEntry) {
    return false;
  }
  return (
    decideHistoryRerun({
      entry: historyEntry,
      activeProjectKey,
      domains: domains ?? [],
    }).kind !== "unavailable"
  );
}

function targetFromHistoryEntry(entry: RunHistoryEntry): DashboardActionTarget {
  return {
    kind: "history",
    entryId: entry.id,
    failed: entry.failed,
    stage: entry.stage,
    mode: entry.mode,
    filter: entry.filter,
    timestamp: entry.timestamp,
  };
}

export type DashboardWebviewCommand = "showOutput" | "rerunFailed" | "copyForAi" | "clearHistory";

/** False while a run or debug session is active. */
export function canClearDashboardHistory(running: boolean): boolean {
  return !running;
}

const WEBVIEW_COMMANDS = new Set<DashboardWebviewCommand>([
  "showOutput",
  "rerunFailed",
  "copyForAi",
  "clearHistory",
]);

export function parseDashboardWebviewMessage(
  message: unknown,
): DashboardWebviewCommand | undefined {
  if (!message || typeof message !== "object") {
    return undefined;
  }
  const command = (message as { command?: unknown }).command;
  if (typeof command !== "string" || !WEBVIEW_COMMANDS.has(command as DashboardWebviewCommand)) {
    return undefined;
  }
  return command as DashboardWebviewCommand;
}
