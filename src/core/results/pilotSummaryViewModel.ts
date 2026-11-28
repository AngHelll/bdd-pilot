import { TreeGroupBy } from "../gherkin/treeDisplaySettings";
import { FILTER_CHIP_MAX_LEN } from "../gherkin/treeSearch";
import { OutcomeRollup } from "../gherkin/outcomeRollup";
import { TreeEmptyKind } from "../gherkin/treeEmptyState";
import { Diagnostic } from "../diagnostics/analyzer";
import { diagnosticHint } from "../diagnostics/diagnosticCatalog";
import { PilotLocale, t } from "../i18n";
import { formatRunNotStartedNotice, RunNotStartedNotice } from "../bindings/runPreflight";
import { formatOutputsRemovedLabel } from "../runner/buildOutputReadiness";
import { LiveProgressState, formatProgressMessage } from "../runner/liveProgress";
import {
  resolveLastKnownSnapshot,
  formatLastKnownCounts,
  formatTrxDivergenceTooltip,
  LastKnownSnapshot,
} from "./dashboardLastKnown";
import { RehydrateNotice } from "./rehydrateNotice";
import { RunHistoryEntry } from "./runHistory";
import { EvidenceCode, selectVisibleEvidence, StoreEvidence } from "./resultEvidence";

export const PILOT_SUMMARY_DASHBOARD_COMMAND = "bddPilot.showDashboard";
export const PILOT_SUMMARY_UNMAPPED_COMMAND = "bddPilot.showUnmappedScenarios";

const LABEL_MAX = 160;

export interface PilotSummaryViewModel {
  lastKnown?: LastKnownSnapshot;
  rehydrateNotice?: RehydrateNotice;
  running: boolean;
  debugging?: boolean;
  emptyKind?: TreeEmptyKind;
  /** Active tree search filter (display form). */
  searchQuery?: string;
  /** Top diagnostic from last run (hidden while running). */
  topDiagnostic?: Diagnostic;
  /** First store failure snippet when no session diagnostic (e.g. post-rehydrate). */
  storeFailureSnippet?: string;
  /** Live stdout progress during an active run (normal run only). */
  liveProgress?: LiveProgressState;
  /** Unmapped leaf count from last scoped mapping report (session). */
  unmappedCount?: number;
  /** Current STAGE for cockpit chrome (idle stage chip and identity). */
  stage?: string;
  /** Tree grouping. Identity defaults to domain when omitted. */
  groupBy?: TreeGroupBy;
  /** Session notice when the last requested run did not start. Hidden while running. */
  notStarted?: RunNotStartedNotice;
  /** Discover listed 0 tests; hold the short progress line until the first result. */
  listedZeroHold?: boolean;
  /** Idle notice: `bin/` has no dll. Hidden while running. */
  outputsRemoved?: boolean;
  /** Current `run.noBuild`, used only to pick the removed phrase. */
  noBuild?: boolean;
  /** MSB3021/3026/3027 seen on the active run. Dies with the run. */
  buildContended?: boolean;
  /** Evidence of the subject currently on screen. `unspecified` adds no phrase. */
  evidenceCode?: EvidenceCode;
}

export interface BuildPilotSummaryOptions {
  storeRollup: OutcomeRollup | undefined;
  storeNonEmpty: boolean;
  storeEvidence?: StoreEvidence;
  /** Set when the latest finish wrote no history entry. */
  unrecordedFinish?: boolean;
  lastHistory: RunHistoryEntry | undefined;
  rehydrateNotice: RehydrateNotice | undefined;
  running: boolean;
  debugging?: boolean;
  emptyKind?: TreeEmptyKind;
  searchQuery?: string;
  topDiagnostic?: Diagnostic;
  storeFailureSnippet?: string;
  liveProgress?: LiveProgressState;
  unmappedCount?: number;
  stage?: string;
  groupBy?: TreeGroupBy;
  notStarted?: RunNotStartedNotice;
  listedZeroHold?: boolean;
  outputsRemoved?: boolean;
  noBuild?: boolean;
  buildContended?: boolean;
}

export { formatTrxDivergenceTooltip, LastKnownSnapshot };

export function buildPilotSummaryViewModel(options: BuildPilotSummaryOptions): PilotSummaryViewModel {
  const lastKnown = resolveLastKnownSnapshot(
    options.storeRollup,
    options.storeNonEmpty,
    options.lastHistory,
    options.rehydrateNotice,
  );
  const evidenceCode = selectVisibleEvidence({
    storeNonEmpty: options.storeNonEmpty,
    storeEvidence: options.storeEvidence,
    history: options.lastHistory,
    unrecordedFinish: options.unrecordedFinish,
  });
  return {
    lastKnown: lastKnown ? { ...lastKnown, evidenceCode } : undefined,
    evidenceCode,
    rehydrateNotice: options.rehydrateNotice,
    running: options.running,
    debugging: options.debugging,
    emptyKind: options.emptyKind ?? "none",
    searchQuery: options.searchQuery?.trim() || undefined,
    topDiagnostic: options.running ? undefined : options.topDiagnostic,
    storeFailureSnippet: options.running ? undefined : options.storeFailureSnippet,
    liveProgress: options.running ? options.liveProgress : undefined,
    unmappedCount: options.running ? undefined : options.unmappedCount,
    stage: options.stage,
    groupBy: options.groupBy,
    notStarted: options.running ? undefined : options.notStarted,
    listedZeroHold: options.running ? options.listedZeroHold : undefined,
    outputsRemoved: options.running ? undefined : options.outputsRemoved,
    noBuild: options.noBuild,
    buildContended: options.running ? options.buildContended : undefined,
  };
}

const SUMMARY_DIAGNOSTIC_CHIP_MAX = 48;

/** Active diagnostic for summary row UI (none while running). */
export function resolveSummaryDiagnostic(model: PilotSummaryViewModel): Diagnostic | undefined {
  if (model.running) {
    return undefined;
  }
  return model.topDiagnostic;
}

/** Codicon id for the pilot summary tree row. */
export function resolvePilotSummaryIcon(
  running: boolean,
  debugging: boolean,
  diagnostic?: Diagnostic,
  hasStoreFailures?: boolean,
  notStarted?: boolean,
  outputsRemoved?: boolean,
): string {
  if (running) {
    if (debugging) {
      return "debug-alt";
    }
    return "loading~spin";
  }
  if (notStarted || outputsRemoved) {
    return "warning";
  }
  if (diagnostic?.severity === "error" || hasStoreFailures) {
    return "warning";
  }
  if (diagnostic?.severity === "warning") {
    return "info";
  }
  return "history";
}

export const PILOT_SUMMARY_CANCEL_COMMAND = "bddPilot.cancel";

export type PilotSummaryChipKind =
  | "liveProgress"
  | "unmapped"
  | "diagnostic"
  | "storeFailure"
  | "filter"
  | "stage";

export interface PilotSummaryChip {
  kind: PilotSummaryChipKind;
  text: string;
}

/**
 * Idle chip priority (Gherkin cockpit vs TE): unmapped → diagnostic/store → filter → STAGE.
 * While running, live progress wins when meaningful.
 */
export function resolvePilotSummaryChip(
  model: PilotSummaryViewModel,
  locale: PilotLocale,
): PilotSummaryChip | undefined {
  if (model.running) {
    const liveText = resolveLiveProgressSummaryText(model, locale);
    if (liveText) {
      return { kind: "liveProgress", text: liveText };
    }
    return undefined;
  }
  if (model.unmappedCount && model.unmappedCount > 0) {
    return {
      kind: "unmapped",
      text: t(locale, "tree.summaryUnmappedChip", { count: model.unmappedCount }),
    };
  }
  const diagnostic = resolveSummaryDiagnostic(model);
  if (diagnostic) {
    return { kind: "diagnostic", text: formatSummaryDiagnosticChip(diagnostic, locale) };
  }
  if (model.storeFailureSnippet) {
    return {
      kind: "storeFailure",
      text: formatStoreFailureChip(model.storeFailureSnippet, locale),
    };
  }
  if (model.searchQuery) {
    return { kind: "filter", text: formatFilterChipDescription(model.searchQuery, locale) };
  }
  if (model.stage) {
    return {
      kind: "stage",
      text: t(locale, "tree.summaryStageChip", { stage: model.stage }),
    };
  }
  return undefined;
}

/** Command + tooltip title for the summary row (running → cancel). */
export function resolvePilotSummaryCommand(
  model: PilotSummaryViewModel,
  locale: PilotLocale,
): { command: string; title: string } {
  if (model.running) {
    return {
      command: PILOT_SUMMARY_CANCEL_COMMAND,
      title: t(locale, "tree.pilotSummaryCancelHint"),
    };
  }
  const chip = resolvePilotSummaryChip(model, locale);
  if (chip?.kind === "unmapped") {
    return {
      command: PILOT_SUMMARY_UNMAPPED_COMMAND,
      title: chip.text,
    };
  }
  if (chip?.kind === "filter") {
    return {
      command: "bddPilot.searchTests",
      title: t(locale, "tree.pilotSummaryEditFilter"),
    };
  }
  return {
    command: PILOT_SUMMARY_DASHBOARD_COMMAND,
    title: t(locale, "tree.pilotSummaryHint"),
  };
}

function emptyStateSummaryLabel(kind: TreeEmptyKind, locale: PilotLocale): string {
  switch (kind) {
    case "no_project":
      return t(locale, "tree.emptyNoProject");
    case "no_features":
      return t(locale, "tree.emptyNoFeatures");
    case "search_no_match":
      return t(locale, "tree.emptySearchNoMatch");
    default:
      return t(locale, "tree.summaryEmpty");
  }
}

/** Live progress text for summary row when meaningful (not "Starting…"). */
function resolveLiveProgressSummaryText(
  model: PilotSummaryViewModel,
  locale: PilotLocale,
): string | undefined {
  if (!model.running || !model.liveProgress) {
    return undefined;
  }
  const message = formatProgressMessage(model.liveProgress, locale);
  if (message === t(locale, "progress.starting")) {
    return undefined;
  }
  return message;
}

/** Tree row label for the global pilot summary (Capa 1). */
export function formatPilotSummaryLabel(model: PilotSummaryViewModel, locale: PilotLocale): string {
  if (!model.running && model.notStarted) {
    return formatRunNotStartedNotice(locale, model.notStarted);
  }

  if (!model.running && model.outputsRemoved) {
    return formatOutputsRemovedLabel(locale, model.noBuild ?? false);
  }

  const parts: string[] = [];

  if (model.running) {
    parts.push(t(locale, "tree.summaryRunning"));
    if (model.buildContended) {
      parts.push(t(locale, "tree.buildFilesInUse"));
    } else if (model.listedZeroHold) {
      parts.push(t(locale, "progress.listedZero"));
    } else {
      const liveText = resolveLiveProgressSummaryText(model, locale);
      if (liveText) {
        parts.push(liveText);
      }
    }
  } else if (model.lastKnown) {
    const rehydrate = model.rehydrateNotice ? t(locale, "tree.summaryRehydrate") : undefined;
    const reserved = rehydrate ? ` · ${rehydrate}`.length : 0;
    const body = formatLastKnownCounts(model.lastKnown, locale, LABEL_MAX - reserved);
    if (body) {
      parts.push(body);
    }
    if (rehydrate) {
      parts.push(rehydrate);
    }
    return parts.join(" · ");
  } else {
    parts.push(emptyStateSummaryLabel(model.emptyKind ?? "none", locale));
  }

  if (model.rehydrateNotice) {
    parts.push(t(locale, "tree.summaryRehydrate"));
  }

  let label = parts.join(" · ");
  if (label.length > LABEL_MAX) {
    label = `${label.slice(0, LABEL_MAX - 1)}…`;
  }
  return label;
}

function isEmptyGuide(kind: TreeEmptyKind | undefined): boolean {
  return kind === "no_project" || kind === "no_features" || kind === "search_no_match";
}

/**
 * Permanent Pilot identity. Counts stay on the label; this does not wait for the STAGE chip.
 * Empty-guide rows already speak as Pilot, so they skip the prefix.
 */
export function formatPilotIdentity(
  model: PilotSummaryViewModel,
  locale: PilotLocale,
): string | undefined {
  if (isEmptyGuide(model.emptyKind)) {
    return undefined;
  }
  const by = t(
    locale,
    model.groupBy === "tag" ? "tree.identityByTag" : "tree.identityByDomain",
  );
  if (model.stage) {
    return t(locale, "tree.identityWithStage", { stage: model.stage, by });
  }
  return t(locale, "tree.identity", { by });
}

/** Tree row description: identity, then the cockpit chip when it adds something else. */
export function formatPilotSummaryDescription(
  model: PilotSummaryViewModel,
  locale: PilotLocale,
): string | undefined {
  const identity = formatPilotIdentity(model, locale);
  const chip = resolvePilotSummaryChip(model, locale);
  const chipText = chip && chip.kind !== "stage" ? chip.text : undefined;
  if (identity && chipText) {
    return `${identity} · ${chipText}`;
  }
  return identity ?? chip?.text;
}

/** Summary row description when a tree search filter is active. */
export function formatFilterChipDescription(query: string, locale: PilotLocale): string {
  const truncated =
    query.length > FILTER_CHIP_MAX_LEN ? `${query.slice(0, FILTER_CHIP_MAX_LEN - 1)}…` : query;
  return t(locale, "tree.summaryFilterChip", { query: truncated });
}

export function formatPilotSummaryFilterTooltip(query: string, locale: PilotLocale): string {
  return t(locale, "tree.summaryFilterTooltip", { query });
}

export function formatStoreFailureChip(snippet: string, locale: PilotLocale): string {
  let title = snippet;
  if (title.length > SUMMARY_DIAGNOSTIC_CHIP_MAX) {
    title = `${title.slice(0, SUMMARY_DIAGNOSTIC_CHIP_MAX - 1)}…`;
  }
  return t(locale, "tree.summaryStoreFailureChip", { title });
}

export function formatSummaryDiagnosticChip(diagnostic: Diagnostic, locale: PilotLocale): string {
  let title = diagnostic.title;
  if (title.length > SUMMARY_DIAGNOSTIC_CHIP_MAX) {
    title = `${title.slice(0, SUMMARY_DIAGNOSTIC_CHIP_MAX - 1)}…`;
  }
  return t(locale, "tree.summaryDiagnosticChip", { title });
}

export function formatSummaryDiagnosticTooltip(diagnostic: Diagnostic, locale: PilotLocale): string {
  const hint = diagnostic.hint || diagnosticHint(locale, diagnostic.code);
  const body = t(locale, "tree.summaryDiagnosticTooltip", {
    code: diagnostic.code,
    title: diagnostic.title,
    hint,
  });
  if (diagnostic.detail) {
    return `${diagnostic.detail}\n\n${body}`;
  }
  return body;
}
