import { FeatureInfo, ScenarioInfo } from "../gherkin/model";
import { MessageKey } from "../i18n";
import { outlineRowKey } from "../runner/runScope";
import { FrozenLeaf } from "./frozenCatalog";
import { sanitizeErrorForStore, truncateErrorSnippet } from "./outcomeFeedback";
import { leafCompatible } from "./reconciliation";
import { fingerprintRow } from "./rowIdentity";
import {
  effectiveRunKind,
  RunHistoryEntry,
  RunHistoryStatus,
  RunKind,
  scenarioHistoryKey,
  ScenarioRunRecord,
} from "./runHistory";
import { runHistoryStatus } from "./dashboardLastKnown";
import { TestOutcome } from "./trxParser";

export const SCENARIO_HISTORY_DEFAULT_WINDOW = 10;

/**
 * Question A: retained observations of the requested object.
 * This is not compatible evidence and it is not a demonstrated verdict.
 */
export type ScenarioHistoryQuestion = "retained-observations";

export type ScenarioHistoryAbsence =
  | "none-in-window"
  | "identity-not-current"
  | "legacy-without-row-identity"
  | "retained-outside-window";

export interface ScenarioHistoryRequest {
  kind: "scenario" | "outline" | "row";
  featurePath: string;
  scenarioLine: number;
  scenarioName: string;
  /**
   * Project open now. An entry that names a different project stays out.
   * Absence of this value does not adopt entries that already name a project.
   */
  projectKey?: string;
  rowIndex?: number;
  headers?: readonly string[];
  values?: readonly string[];
  window?: number;
}

export interface OutlineObservationTally {
  rows: number;
  passed: number;
  failed: number;
  skipped: number;
  unknown: number;
}

export interface ScenarioHistoryRow {
  entryId: string;
  timestamp: number;
  stage: string;
  runKind: RunKind;
  /** Stored outcome of one record. Absent on an outline tally, which is not one row. */
  outcome?: TestOutcome;
  durationMs?: number;
  errorSnippet?: string;
  scopeLabel?: string;
  status: RunHistoryStatus;
  /** The entry did not record a project. It is not the project that is open now. */
  projectUnrecorded: boolean;
  /** Same scenario, without a row index. Not evidence for a row. */
  withoutRowIdentity: boolean;
  /** Stored row outcomes of one outline run. Not the first row, and not a verdict. */
  tally?: OutlineObservationTally;
}

export interface ScenarioHistoryView {
  question: ScenarioHistoryQuestion;
  /** Scenario and outline use `scenarioHistoryKey`. A row uses `outlineRowKey`. */
  key: string;
  scenarioName: string;
  featurePath: string;
  scenarioLine: number;
  rows: ScenarioHistoryRow[];
  absence?: ScenarioHistoryAbsence;
}

interface ProjectAdmission {
  entry: RunHistoryEntry;
  projectUnrecorded: boolean;
}

function admitProject(entry: RunHistoryEntry, activeProjectKey: string | undefined): ProjectAdmission | undefined {
  if (!entry.projectKey) {
    return { entry, projectUnrecorded: true };
  }
  if (activeProjectKey && entry.projectKey === activeProjectKey) {
    return { entry, projectUnrecorded: false };
  }
  return undefined;
}

function sameScenario(record: ScenarioRunRecord, request: ScenarioHistoryRequest): boolean {
  return scenarioHistoryKey(record.featurePath, record.scenarioLine, record.scenarioName)
    === scenarioHistoryKey(request.featurePath, request.scenarioLine, request.scenarioName);
}

function validRowIndex(value: number | undefined): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function rowIdentity(featurePath: string, scenarioLine: number, scenarioName: string, rowIndex: number): string {
  const feature: FeatureInfo = { name: "", filePath: featurePath, tags: [], scenarios: [] };
  const scenario: ScenarioInfo = { name: scenarioName, tags: [], line: scenarioLine, isOutline: true };
  return outlineRowKey(feature, scenario, rowIndex);
}

function currentLeaf(request: ScenarioHistoryRequest, fingerprint: string): FrozenLeaf {
  const rowIndex = request.rowIndex ?? 0;
  return {
    key: rowIdentity(request.featurePath, request.scenarioLine, request.scenarioName, rowIndex),
    featurePath: request.featurePath,
    featureName: "",
    scenarioName: request.scenarioName,
    scenarioLine: request.scenarioLine,
    rowIndex,
    rowFingerprint: fingerprint,
    expectedClass: "",
    expectedMethod: "",
  };
}

function rowMatches(record: ScenarioRunRecord, leaf: FrozenLeaf): boolean {
  if (!validRowIndex(record.rowIndex) || !record.rowFingerprint) {
    return false;
  }
  return leafCompatible(
    {
      key: rowIdentity(record.featurePath, record.scenarioLine, record.scenarioName, record.rowIndex),
      rowIndex: record.rowIndex,
      rowFingerprint: record.rowFingerprint,
    },
    [leaf],
  );
}

function changedCells(record: ScenarioRunRecord, request: ScenarioHistoryRequest, leaf: FrozenLeaf): boolean {
  if (!sameScenario(record, request) || !validRowIndex(record.rowIndex) || record.rowIndex !== leaf.rowIndex) {
    return false;
  }
  return Boolean(record.rowFingerprint) && record.rowFingerprint !== leaf.rowFingerprint;
}

function legacyWithoutRowIdentity(record: ScenarioRunRecord, request: ScenarioHistoryRequest): boolean {
  if (!sameScenario(record, request)) {
    return false;
  }
  return !validRowIndex(record.rowIndex) || !record.rowFingerprint;
}

function isScenarioObservation(record: ScenarioRunRecord, request: ScenarioHistoryRequest): boolean {
  return sameScenario(record, request) && !validRowIndex(record.rowIndex);
}

function observationRow(
  admitted: ProjectAdmission,
  record: ScenarioRunRecord,
  withoutRowIdentity: boolean,
): ScenarioHistoryRow {
  const snippet = record.outcome === "failed" && record.errorMessage?.trim()
    ? truncateErrorSnippet(sanitizeErrorForStore(record.errorMessage) ?? "")
    : undefined;
  return {
    entryId: admitted.entry.id,
    timestamp: admitted.entry.timestamp,
    stage: admitted.entry.stage,
    runKind: effectiveRunKind(admitted.entry),
    outcome: record.outcome,
    ...(record.durationMs !== undefined ? { durationMs: record.durationMs } : {}),
    ...(snippet ? { errorSnippet: snippet } : {}),
    ...(admitted.entry.scopeLabel ? { scopeLabel: admitted.entry.scopeLabel } : {}),
    status: runHistoryStatus(admitted.entry),
    projectUnrecorded: admitted.projectUnrecorded,
    withoutRowIdentity,
  };
}

function tallyOf(records: readonly ScenarioRunRecord[]): OutlineObservationTally {
  const tally: OutlineObservationTally = { rows: records.length, passed: 0, failed: 0, skipped: 0, unknown: 0 };
  for (const record of records) {
    if (record.outcome === "passed" || record.outcome === "failed" || record.outcome === "skipped") {
      tally[record.outcome] += 1;
    } else {
      tally.unknown += 1;
    }
  }
  return tally;
}

function tallyRow(admitted: ProjectAdmission, records: readonly ScenarioRunRecord[]): ScenarioHistoryRow {
  return {
    entryId: admitted.entry.id,
    timestamp: admitted.entry.timestamp,
    stage: admitted.entry.stage,
    runKind: effectiveRunKind(admitted.entry),
    ...(admitted.entry.scopeLabel ? { scopeLabel: admitted.entry.scopeLabel } : {}),
    status: runHistoryStatus(admitted.entry),
    projectUnrecorded: admitted.projectUnrecorded,
    withoutRowIdentity: false,
    tally: tallyOf(records),
  };
}

function appendVisible(
  rows: ScenarioHistoryRow[],
  admitted: ProjectAdmission,
  request: ScenarioHistoryRequest,
  leaf: FrozenLeaf | undefined,
): void {
  if (request.kind === "row") {
    if (!leaf) {
      return;
    }
    for (const record of admitted.entry.scenarios) {
      if (rowMatches(record, leaf)) {
        rows.push(observationRow(admitted, record, false));
      }
    }
    return;
  }
  if (request.kind === "scenario") {
    for (const record of admitted.entry.scenarios) {
      if (isScenarioObservation(record, request)) {
        rows.push(observationRow(admitted, record, false));
      }
    }
    return;
  }
  const keyed = admitted.entry.scenarios.filter((record) => sameScenario(record, request));
  const storedRows = keyed.filter((record) => validRowIndex(record.rowIndex));
  if (storedRows.length > 0) {
    rows.push(tallyRow(admitted, storedRows));
  }
  for (const record of keyed) {
    if (!validRowIndex(record.rowIndex)) {
      rows.push(observationRow(admitted, record, true));
    }
  }
}

function collectVisible(
  history: RunHistoryEntry[],
  request: ScenarioHistoryRequest,
  leaf: FrozenLeaf | undefined,
  window: number,
): ScenarioHistoryRow[] {
  const visible = history.slice(-window);
  const rows: ScenarioHistoryRow[] = [];
  for (let index = visible.length - 1; index >= 0; index--) {
    const admitted = admitProject(visible[index]!, request.projectKey);
    if (admitted) {
      appendVisible(rows, admitted, request, leaf);
    }
  }
  return rows;
}

function relevant(record: ScenarioRunRecord, request: ScenarioHistoryRequest, leaf: FrozenLeaf | undefined): boolean {
  if (request.kind === "row") {
    return leaf !== undefined && rowMatches(record, leaf);
  }
  if (request.kind === "scenario") {
    return isScenarioObservation(record, request);
  }
  return sameScenario(record, request);
}

function classifyAbsence(
  history: RunHistoryEntry[],
  request: ScenarioHistoryRequest,
  leaf: FrozenLeaf | undefined,
  window: number,
): ScenarioHistoryAbsence {
  const outsideAt = Math.max(0, history.length - window);
  let outside = false;
  let changed = false;
  let legacy = false;
  history.forEach((entry, index) => {
    const admitted = admitProject(entry, request.projectKey);
    if (!admitted) {
      return;
    }
    for (const record of entry.scenarios) {
      if (relevant(record, request, leaf)) {
        if (index < outsideAt) {
          outside = true;
        }
      } else if (request.kind === "row" && leaf && changedCells(record, request, leaf)) {
        changed = true;
      } else if (request.kind === "row" && legacyWithoutRowIdentity(record, request)) {
        legacy = true;
      }
    }
  });
  if (outside) {
    return "retained-outside-window";
  }
  if (changed) {
    return "identity-not-current";
  }
  if (legacy) {
    return "legacy-without-row-identity";
  }
  return "none-in-window";
}

/**
 * Retained observations for one requested object, newest first.
 * A row does not inherit its outline. An outline is not its first row.
 */
export function buildScenarioHistoryView(
  history: RunHistoryEntry[],
  request: ScenarioHistoryRequest,
): ScenarioHistoryView {
  const window = request.window ?? SCENARIO_HISTORY_DEFAULT_WINDOW;
  const leaf = request.kind === "row" && validRowIndex(request.rowIndex)
    ? currentLeaf(request, fingerprintRow(request.headers ?? [], request.values ?? []))
    : undefined;
  const rows = collectVisible(history, request, leaf, window);
  const absence = rows.length === 0 ? classifyAbsence(history, request, leaf, window) : undefined;
  return {
    question: "retained-observations",
    key: leaf?.key ?? scenarioHistoryKey(request.featurePath, request.scenarioLine, request.scenarioName),
    scenarioName: request.scenarioName,
    featurePath: request.featurePath,
    scenarioLine: request.scenarioLine,
    rows,
    ...(absence ? { absence } : {}),
  };
}

export function formatScenarioHistoryPickLabel(row: ScenarioHistoryRow, outcomeText?: string): string {
  const when = new Date(row.timestamp).toISOString().replace("T", " ").slice(0, 16);
  const kind = row.runKind === "run" ? "" : ` · ${row.runKind}`;
  const status = row.status === "canceled" ? " · canceled" : "";
  const outcome = outcomeText ?? row.outcome ?? "";
  const middle = outcome ? ` · ${outcome}` : "";
  return `${when} · ${row.stage}${kind}${middle}${status}`;
}

/** Count of stored outline rows in one run. Reuses the rollup phrases. Not a new metric. */
export function formatOutlineHistoryTally(
  tally: OutlineObservationTally,
  translate: (key: MessageKey, params?: Record<string, string | number>) => string,
): string {
  const count = tally.rows === 1
    ? translate("tree.outlineRowCountOne")
    : translate("tree.outlineRowCount", { count: tally.rows });
  const parts: string[] = [];
  if (tally.failed > 0) {
    parts.push(tally.failed === 1 ? translate("rollup.failedOne") : translate("rollup.failed", { count: tally.failed }));
  }
  if (tally.passed > 0) {
    parts.push(tally.passed === 1 ? translate("rollup.passedOne") : translate("rollup.passed", { count: tally.passed }));
  }
  if (tally.skipped > 0) {
    parts.push(tally.skipped === 1 ? translate("rollup.skippedOne") : translate("rollup.skipped", { count: tally.skipped }));
  }
  if (tally.unknown > 0) {
    parts.push(
      tally.unknown === 1
        ? translate("scenarioHistory.unknownOne")
        : translate("scenarioHistory.unknown", { count: tally.unknown }),
    );
  }
  return parts.length === 0 ? count : `${count} · ${parts.join(", ")}`;
}
