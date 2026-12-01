import type { ObservedInterval } from "./observedTiming";
import type { PersistedReconciliation } from "./reconciliationPersist";
import { TestOutcome } from "./trxParser";

export interface ScenarioRunRecord {
  featurePath: string;
  scenarioLine: number;
  scenarioName: string;
  outcome: TestOutcome;
  durationMs?: number;
  errorMessage?: string;
  /** Present only when the matcher returned an outline row. Absence is not row zero. */
  rowIndex?: number;
  /**
   * Cell identity for a demonstrated outline row.
   * Path, line, name and rowIndex do not prove the cells are unchanged.
   */
  rowFingerprint?: string;
}

export type RunHistoryStatus = "completed" | "canceled";

/** Session kind — independent of xUnit parallelism `mode`. */
export type RunKind = "run" | "debug" | "profile";

/** Entry point that still knew where the run was requested. Not a run kind. */
export type ExecutionOrigin = "tree" | "codeLens" | "command" | "testExplorer" | "dashboard";

const EXECUTION_ORIGINS: readonly ExecutionOrigin[] = [
  "tree",
  "codeLens",
  "command",
  "testExplorer",
  "dashboard",
];

export function isExecutionOrigin(value: unknown): value is ExecutionOrigin {
  return typeof value === "string" && (EXECUTION_ORIGINS as readonly string[]).includes(value);
}

export interface RunHistoryEntry {
  id: string;
  timestamp: number;
  stage: string;
  mode: string;
  /** Human-readable run scope (e.g. all tests, @smoke). Omitted on legacy entries. */
  scopeLabel?: string;
  filter?: string;
  passed: number;
  failed: number;
  skipped: number;
  total: number;
  durationMs?: number;
  scenarios: ScenarioRunRecord[];
  /** Omitted on legacy entries — treated as completed. */
  status?: RunHistoryStatus;
  /**
   * How the session was launched. Omitted on legacy entries — treated as `"run"`.
   * Distinct from `mode` (xUnit parallelism: debug/parallel/ci).
   */
  runKind?: RunKind;
  /**
   * Portable identity of the executed target. Omitted on legacy entries.
   * Absence is unknown context, not the project that happens to be open.
   */
  projectKey?: string;
  /** Basename of the executed target. Not an absolute path. */
  projectLabel?: string;
  /** Invocation that still knew the entry point. Omitted when it was not passed. */
  origin?: ExecutionOrigin;
  /** Absolute path to the designated TRX, even when another artifact was accepted. */
  trxPath?: string;
  /** Omitted on legacy entries. `accepted` carries source; `partial-live` does not. */
  publication?: "accepted" | "partial-live";
  source?: "trx" | "merged" | "cucumber";
  acceptanceReason?: "trx-usable" | "cucumber-during-run";
  authority?: "trx" | "cucumber";
  /** Locator of the accepted artifact. Not shown in the UI. */
  authorityPath?: string;
  /** Wall clock of this invocation. Duration is derived from it. */
  startedAt?: number;
  /**
   * Observed intervals copied from the invocation that wrote this entry.
   * Omitted on legacy entries. Absence is not a measured zero.
   */
  intervals?: ObservedInterval[];
  /**
   * Monotonic-bracket residue for this invocation.
   * Present only when the producer could place the process and the result read
   * inside the bracket without overlap. Not a subtraction from `durationMs`.
   */
  unattributedMs?: number;
  /** Structured request. Absent on legacy entries: the intent is unknown, not empty. */
  targetKeys?: Array<
    | { kind: "all" }
    | { kind: "tag"; tag: string }
    | { kind: "domain"; name: string }
    | { kind: "feature"; path: string; name: string }
    | { kind: "scenario"; path: string; name: string; line: number }
    | { kind: "outlineRow"; path: string; name: string; line: number; rowIndex: number }
  >;
  /** Raw filter when it differed from the sent VSTest clause. */
  requestedFilter?: string;
  precision?: "specific" | "approximate" | "unknown" | "unfiltered";
  /** Present only together with `precision: "approximate"`. */
  reason?: string;
  runner?: "vstest" | "mtp";
  mtpMode?: "legacy" | "resolved";
  mtpArgs?: string[];
  /** Absent on legacy entries. That is unknown, not `none` and not `matcher-v1`. */
  attribution?: "reconciliation-v1" | "matcher-v1" | "none";
  /**
   * Compact verdict for reconciliation-v1. Absent on older entries.
   * It is not a second match and it does not promote matcher-v1.
   */
  reconciliation?: PersistedReconciliation;
  diagnostics?: Array<{
    code: string;
    severity: "error" | "warning" | "info";
    title: string;
    detail?: string;
  }>;
  /** Prior admission id copied from the slot or the chosen history entry. */
  priorExecutionId?: string;
}

/** Legacy entries without `runKind` behave as a normal run. */
export function effectiveRunKind(entry: Pick<RunHistoryEntry, "runKind">): RunKind {
  return entry.runKind ?? "run";
}

/**
 * Resolves session kind from launch signals.
 * `debug` wins; `profile` only when explicitly requested (never inferred from rawFilter).
 */
export function resolveRunKind(input: { debug?: boolean; runKind?: RunKind }): RunKind {
  if (input.debug) {
    return "debug";
  }
  if (input.runKind === "profile") {
    return "profile";
  }
  if (input.runKind === "debug") {
    return "debug";
  }
  return "run";
}

/** Non-run kinds shown as dashboard badges; normal runs stay quiet. */
export function runKindBadgeKind(entry: Pick<RunHistoryEntry, "runKind">): "debug" | "profile" | undefined {
  const kind = effectiveRunKind(entry);
  return kind === "run" ? undefined : kind;
}

export function scenarioHistoryKey(featurePath: string, scenarioLine: number, scenarioName: string): string {
  return `${featurePath}::${scenarioLine}::${scenarioName}`;
}

/** Retained runs. `trimHistory` is the only cut, and it stays at this limit. */
export const RUN_HISTORY_LIMIT = 50;

/** Keeps the most recent `max` entries. */
export function trimHistory(entries: RunHistoryEntry[], max: number): RunHistoryEntry[] {
  if (entries.length <= max) {
    return entries;
  }
  return entries.slice(entries.length - max);
}

/**
 * Flaky rate for a scenario: fraction of recent runs that failed (0–1).
 * Requires at least two runs touching the scenario.
 */
export function flakyRate(history: RunHistoryEntry[], key: string, window = 10): number {
  const recent = history.slice(-window);
  let runs = 0;
  let failures = 0;
  for (const entry of recent) {
    const rec = entry.scenarios.find(
      (s) => scenarioHistoryKey(s.featurePath, s.scenarioLine, s.scenarioName) === key,
    );
    if (rec) {
      runs++;
      if (rec.outcome === "failed") {
        failures++;
      }
    }
  }
  if (runs < 2) {
    return 0;
  }
  return failures / runs;
}

/** Average duration for a scenario across recent runs (ms). */
export function averageDuration(history: RunHistoryEntry[], key: string, window = 10): number | undefined {
  const recent = history.slice(-window);
  const durations: number[] = [];
  for (const entry of recent) {
    const rec = entry.scenarios.find(
      (s) => scenarioHistoryKey(s.featurePath, s.scenarioLine, s.scenarioName) === key,
    );
    if (rec?.durationMs !== undefined) {
      durations.push(rec.durationMs);
    }
  }
  if (durations.length === 0) {
    return undefined;
  }
  return Math.round(durations.reduce((a, b) => a + b, 0) / durations.length);
}
