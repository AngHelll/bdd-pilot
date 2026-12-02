import { sanitize } from "../../security/sanitizer";
import { sanitizeErrorForStore } from "./outcomeFeedback";
import {
  AttributionGrade,
  EvidenceState,
  ReconciliationItem,
  ReconciliationReason,
  ReconciliationReport,
  ScopeRelation,
  SetIntegrity,
} from "./reconciliation";
import { SourceReview } from "./rowIdentity";
import { TestOutcome } from "./trxParser";

/** Measured on the JSON text of `residue`, UTF-8. Counts are not part of this budget. */
export const RESIDUE_UTF8_LIMIT = 32 * 1024;
const DISPLAY_LIMIT = 500;

export interface PersistedResidue {
  attribution: AttributionGrade;
  scope: ScopeRelation;
  reason?: ReconciliationReason;
  outcome?: TestOutcome;
  featurePath?: string;
  scenarioLine?: number;
  scenarioName?: string;
  rowIndex?: number;
  displayName?: string;
  errorMessage?: string;
  runnerTestId?: string;
}

export interface ResidueCounts {
  notObserved: number;
  ambiguous: number;
  probable: number;
  located: number;
  insufficient: number;
  unattributed: number;
  unexpected: number;
  outsideCatalog: number;
}

export interface PersistedReconciliation {
  version: 1;
  evidence: EvidenceState;
  integrity: SetIntegrity;
  scope: "known" | "unknown";
  canceled: boolean;
  sourceReview: SourceReview;
  sourceRevision?: string;
  residueTruncated: boolean;
  residueCounts: ResidueCounts;
  residue: PersistedResidue[];
}

/**
 * Compact verdict. Demonstrated in-scope rows stay on the history scenarios.
 * Everything else is residue, truncated from the lowest-priority category.
 */
export function persistReconciliation(report: ReconciliationReport): PersistedReconciliation {
  const residueItems = report.items.filter((item) => !isPublishedScenario(item));
  const counts = countResidue(residueItems);
  const ordered = residueItems
    .map(toResidue)
    .sort((left, right) => category(left) - category(right) || identityOrder(left, right));
  const { kept, truncated } = fitResidue(ordered);
  return {
    version: 1,
    evidence: report.evidence,
    integrity: report.integrity,
    scope: report.scope,
    canceled: report.canceled,
    sourceReview: report.sourceReview,
    ...(report.sourceRevision ? { sourceRevision: report.sourceRevision } : {}),
    residueTruncated: truncated,
    residueCounts: counts,
    residue: kept,
  };
}

export function residueHasLimits(counts: ResidueCounts): boolean {
  return Object.values(counts).some((count) => count > 0);
}

export function residueDetail(
  counts: ResidueCounts,
  truncated: boolean,
  reasons?: Readonly<Record<string, number>>,
): string {
  const parts = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([name, count]) => `${name}=${count}`);
  for (const [reason, count] of Object.entries(reasons ?? {}).sort(([left], [right]) => left.localeCompare(right))) {
    if (count > 0) {
      parts.push(`${reason}=${count}`);
    }
  }
  if (truncated) {
    parts.push("truncated");
  }
  return parts.join(" ");
}

export function residueReasonCounts(residue: readonly PersistedResidue[]): Record<string, number> {
  const reasons: Record<string, number> = {};
  for (const item of residue) {
    if (!item.reason) {
      continue;
    }
    reasons[item.reason] = (reasons[item.reason] ?? 0) + 1;
  }
  return reasons;
}

export function residueUtf8Bytes(residue: readonly PersistedResidue[]): number {
  return Buffer.byteLength(JSON.stringify(residue), "utf8");
}

function isPublishedScenario(item: ReconciliationItem): boolean {
  return item.attribution === "demonstrated" && item.scope === "in-scope";
}

function toResidue(item: ReconciliationItem): PersistedResidue {
  const display = cleanDisplay(item.displayName);
  const error = item.errorMessage ? sanitizeErrorForStore(item.errorMessage) : undefined;
  return {
    attribution: item.attribution,
    scope: item.scope,
    ...(item.reason ? { reason: item.reason } : {}),
    ...(item.outcome ? { outcome: item.outcome } : {}),
    ...(item.featurePath ? { featurePath: item.featurePath } : {}),
    ...(item.scenarioLine !== undefined ? { scenarioLine: item.scenarioLine } : {}),
    ...(item.scenarioName ? { scenarioName: cleanDisplay(item.scenarioName) } : {}),
    ...(item.rowIndex !== undefined ? { rowIndex: item.rowIndex } : {}),
    ...(display ? { displayName: display } : {}),
    ...(error ? { errorMessage: error } : {}),
    ...(item.runnerTestId ? { runnerTestId: item.runnerTestId } : {}),
  };
}

function cleanDisplay(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const clean = sanitize(value).replace(/\s+/g, " ").trim();
  if (!clean) {
    return undefined;
  }
  return clean.length > DISPLAY_LIMIT ? `${clean.slice(0, DISPLAY_LIMIT - 1)}…` : clean;
}

function countResidue(items: readonly ReconciliationItem[]): ResidueCounts {
  const counts: ResidueCounts = {
    notObserved: 0,
    ambiguous: 0,
    probable: 0,
    located: 0,
    insufficient: 0,
    unattributed: 0,
    unexpected: 0,
    outsideCatalog: 0,
  };
  for (const item of items) {
    if (item.scope === "not-observed") counts.notObserved += 1;
    if (item.attribution === "ambiguous") counts.ambiguous += 1;
    if (item.attribution === "probable") counts.probable += 1;
    if (item.attribution === "located") counts.located += 1;
    if (item.attribution === "insufficient") counts.insufficient += 1;
    if (item.attribution === "unattributed" && item.scope !== "outside-catalog") counts.unattributed += 1;
    if (item.scope === "unexpected") counts.unexpected += 1;
    if (item.scope === "outside-catalog") counts.outsideCatalog += 1;
  }
  return counts;
}

function category(item: PersistedResidue): number {
  if (item.attribution === "ambiguous") return 0;
  if (item.attribution === "demonstrated" && item.scope === "unexpected") return 1;
  if (item.attribution === "located" && item.scope === "unexpected") return 2;
  if (item.outcome === "failed" && item.attribution !== "demonstrated") return 3;
  if (item.attribution === "insufficient") return 4;
  if (item.attribution === "probable") return 5;
  if (item.attribution === "located") return 6;
  if (item.scope === "not-observed") return 7;
  if (item.attribution === "unattributed" && item.scope !== "outside-catalog") return 8;
  if (item.scope === "outside-catalog") return 9;
  return 10;
}

function identityOrder(left: PersistedResidue, right: PersistedResidue): number {
  return (
    compareText(left.featurePath, right.featurePath) ||
    (left.scenarioLine ?? -1) - (right.scenarioLine ?? -1) ||
    (left.rowIndex ?? -1) - (right.rowIndex ?? -1) ||
    compareText(left.displayName, right.displayName)
  );
}

function compareText(left: string | undefined, right: string | undefined): number {
  const a = left ?? "";
  const b = right ?? "";
  return a < b ? -1 : a > b ? 1 : 0;
}

function fitResidue(ordered: PersistedResidue[]): { kept: PersistedResidue[]; truncated: boolean } {
  const kept = ordered.slice();
  if (residueUtf8Bytes(kept) <= RESIDUE_UTF8_LIMIT) {
    return { kept, truncated: false };
  }
  while (kept.length > 0 && residueUtf8Bytes(kept) > RESIDUE_UTF8_LIMIT) {
    kept.pop();
  }
  return { kept, truncated: true };
}
