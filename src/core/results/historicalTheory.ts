import { PilotLocale, t } from "../i18n";
import { DeclaredOutline, DeclaredRow } from "../gherkin/theoryKnowledge";
import { FeatureInfo, ScenarioInfo } from "../gherkin/model";
import { outlineRowKey } from "../runner/runScope";
import { FrozenLeaf } from "./frozenCatalog";
import { leafCompatible, sourceStillCompatible } from "./reconciliation";
import { RUN_HISTORY_LIMIT, RunHistoryEntry, ScenarioRunRecord } from "./runHistory";
import type { TestOutcome } from "./trxParser";

export type HistoricalAvailability = "compatible" | "none" | "unverifiable";

export type HistoricalSourceState = "checked" | "project-unavailable" | "revision-unavailable";

export interface HistoricalTheoryRequest {
  outline: DeclaredOutline;
  featurePath: string;
  projectKey: string | undefined;
  /** Current revision. Absent when the feature files could not be read. */
  sourceRevision: string | undefined;
  history: readonly RunHistoryEntry[];
}

export interface HistoricalObservation {
  outcome: TestOutcome;
  observedAt: number;
  executionStatus: "completed" | "canceled";
  durationMs?: number;
}

export interface HistoricalRowEvidence {
  key: string;
  rowIndex: number;
  availability: HistoricalAvailability;
  observations: number;
  passed: number;
  failed: number;
  skipped: number;
  unknown: number;
  /** Same key, source revision not compatible. Not part of the counts above. */
  withheld: number;
  /** Subset of `withheld` whose fingerprint still matches the current row. Still withheld. */
  withheldSameFingerprint: number;
  /** Other current rows in this outline with the same fingerprint. They do not inherit counts. */
  sameFingerprintRowIndexes: readonly number[];
  durations: "complete" | "partial" | "absent";
  durationMinMs?: number;
  durationMaxMs?: number;
  last?: HistoricalObservation;
}

export interface HistoricalLimits {
  otherProjectRuns: number;
  legacyRuns: number;
  unverifiableRuns: number;
  unverifiableRowRecords: number;
  sourceIncompatibleRowRecords: number;
  displacedRowRecords: number;
  disappearedRowRecords: number;
  otherOutlineRowRecords: number;
  notRowRecords: number;
}

export interface HistoricalOutlineEvidence {
  source: HistoricalSourceState;
  declaredRows: number;
  rowsWithEvidence: number;
  rowsWithoutEvidence: number;
  rowsUnverifiable: number;
  windowRuns: number;
  /** True when the received array has reached the retention limit. The function does not trim. */
  windowFull: boolean;
  incomplete: boolean;
  rows: readonly HistoricalRowEvidence[];
  limits: HistoricalLimits;
}

export interface HistoricalPaint {
  projectKey: string | undefined;
  sourceRevision: string | undefined;
  history: readonly RunHistoryEntry[];
  projections: Map<string, HistoricalOutlineEvidence>;
}

const FINGERPRINT = /^[0-9a-f]{64}$/;

interface RowAcc {
  key: string;
  rowIndex: number;
  fingerprint: string;
  observations: number;
  passed: number;
  failed: number;
  skipped: number;
  unknown: number;
  withheld: number;
  withheldSameFingerprint: number;
  durations: number[];
  last?: HistoricalObservation & { entryIndex: number; scenarioIndex: number };
}

/**
 * One pure description of retained history for the current declared rows.
 * It does not trim, re-read artifacts, or move an observation onto another key.
 */
export function describeHistoricalRows(request: HistoricalTheoryRequest): HistoricalOutlineEvidence {
  if (!request.projectKey || !request.sourceRevision) {
    return blockedOutline(
      request,
      !request.projectKey ? "project-unavailable" : "revision-unavailable",
    );
  }
  const rows = new Map<string, RowAcc>();
  const fingerprints = new Map<string, number[]>();
  for (const row of request.outline.rows) {
    rows.set(row.key, emptyAcc(row));
    const list = fingerprints.get(row.fingerprint) ?? [];
    list.push(row.rowIndex);
    fingerprints.set(row.fingerprint, list);
  }
  const limits = emptyLimits();
  request.history.forEach((entry, entryIndex) => {
    const gate = acceptEntry(entry, request.projectKey!);
    if (gate === "other-project") {
      limits.otherProjectRuns += 1;
      return;
    }
    if (gate === "legacy") {
      limits.legacyRuns += 1;
      return;
    }
    if (gate === "unverifiable") {
      limits.unverifiableRuns += 1;
      return;
    }
    const sourceState = sourceStateOf(entry, request.sourceRevision!);
    entry.scenarios.forEach((scenario, scenarioIndex) => {
      if (!isRowIndex(scenario.rowIndex)) {
        limits.notRowRecords += 1;
        return;
      }
      if (!isFingerprint(scenario.rowFingerprint)) {
        limits.unverifiableRowRecords += 1;
        return;
      }
      const key = rowIdentityKey(scenario.featurePath, scenario.scenarioLine, scenario.scenarioName, scenario.rowIndex);
      if (sourceState === "unverifiable") {
        limits.unverifiableRowRecords += 1;
        return;
      }
      if (sourceState === "incompatible") {
        limits.sourceIncompatibleRowRecords += 1;
        const current = rows.get(key);
        if (current && compatibleRow(key, scenario.rowIndex, scenario.rowFingerprint, current)) {
          current.withheld += 1;
          current.withheldSameFingerprint += 1;
        } else if (current) {
          current.withheld += 1;
        }
        return;
      }
      const current = rows.get(key);
      if (current && compatibleRow(key, scenario.rowIndex, scenario.rowFingerprint, current)) {
        addObservation(current, entry, scenario, entryIndex, scenarioIndex);
        return;
      }
      if (!sameOutline(request, scenario)) {
        limits.otherOutlineRowRecords += 1;
        return;
      }
      const holders = fingerprints.get(scenario.rowFingerprint) ?? [];
      if (holders.some((index) => index !== scenario.rowIndex)) {
        limits.displacedRowRecords += 1;
        return;
      }
      limits.disappearedRowRecords += 1;
    });
  });

  const projected = request.outline.rows.map((row) => projectRow(rows.get(row.key)!, fingerprints));
  return finishOutline(request, "checked", projected, limits);
}

/** One refresh. A later refresh opens another paint instead of reusing this one. */
export function openHistoricalPaint(input: {
  projectKey: string | undefined;
  sourceRevision: string | undefined;
  history: readonly RunHistoryEntry[];
}): HistoricalPaint {
  return {
    projectKey: input.projectKey,
    sourceRevision: input.sourceRevision,
    history: input.history,
    projections: new Map(),
  };
}

/** One projection per outline inside a paint. A second call returns the same object. */
export function paintOutline(
  paint: HistoricalPaint,
  featurePath: string,
  outline: DeclaredOutline,
): HistoricalOutlineEvidence {
  const key = `${featurePath}::${outline.scenarioLine}::${outline.scenarioName}`;
  const existing = paint.projections.get(key);
  if (existing) {
    return existing;
  }
  const described = describeHistoricalRows({
    outline,
    featurePath,
    projectKey: paint.projectKey,
    sourceRevision: paint.sourceRevision,
    history: paint.history,
  });
  paint.projections.set(key, described);
  return described;
}

export function formatHistoricalOutlineMarkdown(
  evidence: HistoricalOutlineEvidence,
  locale: PilotLocale,
): string {
  const lines = [t(locale, "tooltip.historyTitle")];
  lines.push(t(locale, "tooltip.historyDeclared", { count: evidence.declaredRows }));
  if (evidence.source === "checked") {
    lines.push(t(locale, "tooltip.historyWith", { count: evidence.rowsWithEvidence }));
    lines.push(t(locale, "tooltip.historyWithout", { count: evidence.rowsWithoutEvidence }));
  } else if (evidence.source === "project-unavailable") {
    lines.push(t(locale, "tooltip.historyProjectUnavailable"));
  } else {
    lines.push(t(locale, "tooltip.historyRevisionUnavailable"));
  }
  lines.push(...windowLines(evidence, locale));
  return lines.join("\n");
}

export function formatHistoricalRowMarkdown(
  evidence: HistoricalOutlineEvidence,
  row: HistoricalRowEvidence,
  locale: PilotLocale,
): string {
  const lines = [t(locale, "tooltip.historyTitle")];
  if (evidence.source !== "checked" || row.availability === "unverifiable") {
    lines.push(
      evidence.source === "project-unavailable"
        ? t(locale, "tooltip.historyProjectUnavailable")
        : t(locale, "tooltip.historyRevisionUnavailable"),
    );
  } else if (row.availability === "compatible") {
    lines.push(countLine(locale, row.observations, "tooltip.historyObservation", "tooltip.historyObservations"));
    appendOutcome(lines, locale, row.passed, "tooltip.historyPassedOne", "tooltip.historyPassed");
    appendOutcome(lines, locale, row.failed, "tooltip.historyFailedOne", "tooltip.historyFailed");
    appendOutcome(lines, locale, row.skipped, "tooltip.historySkippedOne", "tooltip.historySkipped");
    appendOutcome(lines, locale, row.unknown, "tooltip.historyUnknownOne", "tooltip.historyUnknown");
    if (row.last) {
      const when = formatHistoricalTimestamp(row.last.observedAt);
      const outcome = outcomeLabel(locale, row.last.outcome);
      lines.push(
        row.last.executionStatus === "canceled"
          ? t(locale, "tooltip.historyLastCanceled", { outcome, when })
          : t(locale, "tooltip.historyLast", { outcome, when }),
      );
      if (row.last.durationMs !== undefined) {
        lines.push(t(locale, "tooltip.historyDuration", { ms: row.last.durationMs }));
      }
    }
  } else {
    lines.push(t(locale, "tooltip.historyNone"));
  }
  if (row.withheldSameFingerprint > 0) {
    lines.push(
      countLine(
        locale,
        row.withheldSameFingerprint,
        "tooltip.historyWithheldFingerprintOne",
        "tooltip.historyWithheldFingerprint",
      ),
    );
  }
  const withheldKey = row.withheld - row.withheldSameFingerprint;
  if (withheldKey > 0) {
    lines.push(countLine(locale, withheldKey, "tooltip.historyWithheldKeyOne", "tooltip.historyWithheldKey"));
  }
  lines.push(...windowLines(evidence, locale));
  return lines.join("\n");
}

/** UTC minute, so the tooltip does not depend on the machine zone. */
export function formatHistoricalTimestamp(timestamp: number): string {
  if (!Number.isFinite(timestamp)) {
    return "";
  }
  return new Date(timestamp).toISOString().replace("T", " ").slice(0, 16);
}

function blockedOutline(
  request: HistoricalTheoryRequest,
  source: HistoricalSourceState,
): HistoricalOutlineEvidence {
  const limits = emptyLimits();
  limits.unverifiableRuns = request.history.length;
  const rows = request.outline.rows.map((row) => ({
    ...projectRow(emptyAcc(row), new Map()),
    availability: "unverifiable" as const,
  }));
  return finishOutline(request, source, rows, limits);
}

function finishOutline(
  request: HistoricalTheoryRequest,
  source: HistoricalSourceState,
  rows: readonly HistoricalRowEvidence[],
  limits: HistoricalLimits,
): HistoricalOutlineEvidence {
  return {
    source,
    declaredRows: request.outline.rows.length,
    rowsWithEvidence: rows.filter((row) => row.availability === "compatible").length,
    rowsWithoutEvidence: rows.filter((row) => row.availability === "none").length,
    rowsUnverifiable: rows.filter((row) => row.availability === "unverifiable").length,
    windowRuns: request.history.length,
    windowFull: request.history.length >= RUN_HISTORY_LIMIT,
    incomplete: request.outline.incomplete,
    rows,
    limits,
  };
}

function projectRow(item: RowAcc, fingerprints: ReadonlyMap<string, readonly number[]>): HistoricalRowEvidence {
  const durationComplete = item.observations > 0 && item.durations.length === item.observations;
  const sameFingerprintRowIndexes = (fingerprints.get(item.fingerprint) ?? []).filter((index) => index !== item.rowIndex);
  return {
    key: item.key,
    rowIndex: item.rowIndex,
    availability: item.observations > 0 ? "compatible" : "none",
    observations: item.observations,
    passed: item.passed,
    failed: item.failed,
    skipped: item.skipped,
    unknown: item.unknown,
    withheld: item.withheld,
    withheldSameFingerprint: item.withheldSameFingerprint,
    sameFingerprintRowIndexes,
    durations: item.observations === 0 ? "absent" : durationComplete ? "complete" : item.durations.length > 0 ? "partial" : "absent",
    ...(durationComplete
      ? { durationMinMs: Math.min(...item.durations), durationMaxMs: Math.max(...item.durations) }
      : {}),
    ...(item.last
      ? {
          last: {
            outcome: item.last.outcome,
            observedAt: item.last.observedAt,
            executionStatus: item.last.executionStatus,
            ...(item.last.durationMs !== undefined ? { durationMs: item.last.durationMs } : {}),
          },
        }
      : {}),
  };
}

function addObservation(
  current: RowAcc,
  entry: RunHistoryEntry,
  scenario: ScenarioRunRecord,
  entryIndex: number,
  scenarioIndex: number,
): void {
  current.observations += 1;
  const outcome = knownOutcome(scenario.outcome);
  current[outcome] += 1;
  const durationMs = measuredDuration(scenario.durationMs);
  if (durationMs !== undefined) {
    current.durations.push(durationMs);
  }
  const candidate: RowAcc["last"] = {
    outcome,
    observedAt: entry.timestamp,
    executionStatus: entry.status === "canceled" ? "canceled" : "completed",
    ...(durationMs !== undefined ? { durationMs } : {}),
    entryIndex,
    scenarioIndex,
  };
  if (!current.last || laterObservation(candidate, current.last)) {
    current.last = candidate;
  }
}

function laterObservation(
  candidate: NonNullable<RowAcc["last"]>,
  current: NonNullable<RowAcc["last"]>,
): boolean {
  if (candidate.observedAt !== current.observedAt) {
    return candidate.observedAt > current.observedAt;
  }
  if (candidate.entryIndex !== current.entryIndex) {
    return candidate.entryIndex > current.entryIndex;
  }
  return candidate.scenarioIndex > current.scenarioIndex;
}

function compatibleRow(key: string, rowIndex: number, fingerprint: string, row: RowAcc): boolean {
  return leafCompatible({ key, rowIndex, rowFingerprint: fingerprint }, [leafFor(row)]);
}

function leafFor(row: RowAcc): FrozenLeaf {
  return {
    key: row.key,
    featurePath: "",
    featureName: "",
    scenarioName: "",
    scenarioLine: 0,
    rowIndex: row.rowIndex,
    rowFingerprint: row.fingerprint,
    expectedClass: "",
    expectedMethod: "",
  };
}

function rowIdentityKey(featurePath: string, scenarioLine: number, scenarioName: string, rowIndex: number): string {
  const feature: FeatureInfo = { name: "", filePath: featurePath, tags: [], scenarios: [] };
  const scenario: ScenarioInfo = { name: scenarioName, tags: [], line: scenarioLine, isOutline: true };
  return outlineRowKey(feature, scenario, rowIndex);
}

function sameOutline(request: HistoricalTheoryRequest, scenario: ScenarioRunRecord): boolean {
  return scenario.featurePath === request.featurePath
    && scenario.scenarioLine === request.outline.scenarioLine
    && scenario.scenarioName === request.outline.scenarioName;
}

function acceptEntry(entry: RunHistoryEntry, projectKey: string): "other-project" | "legacy" | "unverifiable" | "candidate" {
  if (entry.projectKey !== projectKey) {
    return "other-project";
  }
  if (entry.attribution !== "reconciliation-v1") {
    return "legacy";
  }
  const evidence = entry.reconciliation?.evidence;
  if (entry.publication !== "accepted" || (evidence !== "accepted-trx" && evidence !== "accepted-cucumber")) {
    return "unverifiable";
  }
  if (cancellationConflicts(entry)) {
    return "unverifiable";
  }
  return "candidate";
}

function cancellationConflicts(entry: RunHistoryEntry): boolean {
  const status = entry.status;
  const canceled = entry.reconciliation?.canceled;
  if (status !== "completed" && status !== "canceled") {
    return true;
  }
  if (typeof canceled !== "boolean") {
    return true;
  }
  return (status === "canceled") !== canceled;
}

function sourceStateOf(entry: RunHistoryEntry, currentRevision: string): "compatible" | "incompatible" | "unverifiable" {
  const review = entry.reconciliation?.sourceReview;
  const stored = entry.reconciliation?.sourceRevision;
  if (review === "modified") {
    return "incompatible";
  }
  if (review !== "unchanged" || !stored || !sourceStillCompatible(stored, currentRevision)) {
    return !stored || review !== "unchanged" ? "unverifiable" : "incompatible";
  }
  return "compatible";
}

function isRowIndex(value: number | undefined): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isFingerprint(value: string | undefined): value is string {
  return typeof value === "string" && FINGERPRINT.test(value);
}

function knownOutcome(outcome: TestOutcome): "passed" | "failed" | "skipped" | "unknown" {
  if (outcome === "passed" || outcome === "failed" || outcome === "skipped" || outcome === "unknown") {
    return outcome;
  }
  return "unknown";
}

function measuredDuration(value: number | undefined): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }
  return undefined;
}

function emptyAcc(row: DeclaredRow): RowAcc {
  return {
    key: row.key,
    rowIndex: row.rowIndex,
    fingerprint: row.fingerprint,
    observations: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    unknown: 0,
    withheld: 0,
    withheldSameFingerprint: 0,
    durations: [],
  };
}

function emptyLimits(): HistoricalLimits {
  return {
    otherProjectRuns: 0,
    legacyRuns: 0,
    unverifiableRuns: 0,
    unverifiableRowRecords: 0,
    sourceIncompatibleRowRecords: 0,
    displacedRowRecords: 0,
    disappearedRowRecords: 0,
    otherOutlineRowRecords: 0,
    notRowRecords: 0,
  };
}

function windowLines(evidence: HistoricalOutlineEvidence, locale: PilotLocale): string[] {
  const lines = [
    countLine(locale, evidence.windowRuns, "tooltip.historyWindowOne", "tooltip.historyWindow"),
  ];
  if (evidence.windowFull) {
    lines.push(t(locale, "tooltip.historyWindowFull"));
  }
  return lines;
}

function appendOutcome(
  lines: string[],
  locale: PilotLocale,
  count: number,
  one: "tooltip.historyPassedOne" | "tooltip.historyFailedOne" | "tooltip.historySkippedOne" | "tooltip.historyUnknownOne",
  many: "tooltip.historyPassed" | "tooltip.historyFailed" | "tooltip.historySkipped" | "tooltip.historyUnknown",
): void {
  if (count > 0) {
    lines.push(countLine(locale, count, one, many));
  }
}

function countLine<One extends Parameters<typeof t>[1], Many extends Parameters<typeof t>[1]>(
  locale: PilotLocale,
  count: number,
  one: One,
  many: Many,
): string {
  return count === 1 ? t(locale, one) : t(locale, many, { count });
}

function outcomeLabel(locale: PilotLocale, outcome: TestOutcome): string {
  switch (outcome) {
    case "passed":
      return t(locale, "outcome.passed");
    case "failed":
      return t(locale, "outcome.failed");
    case "skipped":
      return t(locale, "outcome.skipped");
    default:
      return t(locale, "outcome.unknown");
  }
}
