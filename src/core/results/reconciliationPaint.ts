import { ReconciliationItem, ReconciliationReport, verifiedItems } from "./reconciliation";
import { TestOutcome } from "./trxParser";

export interface VerdictStore {
  set(key: string, outcome: TestOutcome, durationMs?: number, errorMessage?: string): void;
  setAttributionNote?(key: string, note: string): void;
}

export interface VerdictProjection {
  verified: Map<string, ReconciliationItem>;
  notes: Map<string, string>;
}

/** The only projection of a report onto a store. Tree and Test Explorer both use it. */
export function verdictProjection(report: ReconciliationReport): VerdictProjection {
  const verified = new Map<string, ReconciliationItem>();
  for (const item of verifiedItems(report)) {
    if (item.key && item.outcome) {
      verified.set(item.key, item);
    }
  }
  const notes = new Map<string, string>();
  for (const item of report.items) {
    if (!item.key || verified.has(item.key) || item.scope === "outside-catalog") {
      continue;
    }
    notes.set(item.key, `${item.attribution}:${item.reason ?? item.scope}`);
  }
  return { verified, notes };
}

export interface UnobservedLeaf {
  outcomeKey: string;
  featureName: string;
  featurePath: string;
  scenarioName: string;
  line: number;
  outlineLabel?: string;
  label: string;
}

/** Expected leaves the accepted evidence did not observe. This is the verdict, not a second match. */
export function unobservedLeaves(report: ReconciliationReport): UnobservedLeaf[] {
  const leaves: UnobservedLeaf[] = [];
  for (const item of report.items) {
    if (
      item.scope !== "not-observed" ||
      !item.key ||
      !item.featurePath ||
      !item.scenarioName ||
      typeof item.scenarioLine !== "number"
    ) {
      continue;
    }
    const featureName = item.featurePath.split(/[/\\]/).pop()?.replace(/\.feature$/i, "") ?? item.scenarioName;
    leaves.push({
      outcomeKey: item.key,
      featureName,
      featurePath: item.featurePath,
      scenarioName: item.scenarioName,
      line: item.scenarioLine,
      ...(item.rowIndex !== undefined ? { outlineLabel: `row ${item.rowIndex}` } : {}),
      label: item.rowIndex !== undefined ? `${item.scenarioName} · row ${item.rowIndex}` : item.scenarioName,
    });
  }
  return leaves;
}

export function applyVerdictToStore(store: VerdictStore, report: ReconciliationReport): VerdictProjection {
  const projection = verdictProjection(report);
  for (const [key, item] of projection.verified) {
    store.set(key, item.outcome!, item.durationMs, item.errorMessage);
  }
  for (const [key, note] of projection.notes) {
    store.set(key, "unknown");
    store.setAttributionNote?.(key, note);
  }
  return projection;
}
