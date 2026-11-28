import { TestResult } from "./trxParser";

/**
 * Counts already parsed by the loader. This module does not read files or clocks.
 * A Cucumber total of 0 is not a usable summary. The loader still passes it so a
 * usable TRX can keep the historical `merged` label.
 */
export interface InterpretedSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  results: TestResult[];
}

export type ResultAcceptanceMode = "run" | "restore";

export interface ResultAcceptanceContext {
  mode: ResultAcceptanceMode;
  /** Epoch ms captured for this execution. Absent, or invalid, rejects a Cucumber fallback. */
  startedAt?: number;
}

export type TrxInterpretation =
  | { state: "absent" | "missing" }
  | { state: "parse-error" | "empty"; path?: string; mtimeMs?: number }
  | { state: "ok"; path?: string; mtimeMs?: number; summary: InterpretedSummary };

/** The one Cucumber the loader selected. Selection order stays in the loader. */
export interface CucumberInterpretation {
  relativePath: string;
  mtimeMs?: number;
  summary: InterpretedSummary;
}

export type ResultAcceptance =
  | {
      decision: "accept";
      reason: "trx-usable";
      authority: "trx";
      authorityPath?: string;
      source: "trx" | "merged";
      summary: InterpretedSummary & { source: "trx" | "merged" };
    }
  | {
      decision: "accept";
      reason: "cucumber-during-run";
      authority: "cucumber";
      authorityPath?: string;
      source: "cucumber";
      summary: InterpretedSummary & { source: "cucumber" };
    }
  | {
      decision: "reject";
      reason:
        | "no-evidence"
        | "trx-empty"
        | "trx-unreadable"
        | "stale-cucumber"
        | "cucumber-without-clock"
        | "cucumber-mtime-unavailable"
        | "restore-requires-trx";
      authority: "none";
    };

export function acceptResultArtifacts(input: {
  context: ResultAcceptanceContext;
  trx: TrxInterpretation;
  cucumber?: CucumberInterpretation;
}): ResultAcceptance {
  if (input.trx.state === "ok") {
    const cucumberPresent = input.cucumber !== undefined;
    return {
      decision: "accept",
      reason: "trx-usable",
      authority: "trx",
      authorityPath: input.trx.path,
      source: cucumberPresent ? "merged" : "trx",
      summary: {
        source: cucumberPresent ? "merged" : "trx",
        total: input.trx.summary.total,
        passed: input.trx.summary.passed,
        failed: input.trx.summary.failed,
        skipped: input.trx.summary.skipped,
        results: input.trx.summary.results,
      },
    };
  }

  if (input.context.mode === "restore") {
    return { decision: "reject", reason: "restore-requires-trx", authority: "none" };
  }

  const cucumber = input.cucumber;
  if (cucumber && cucumber.summary.total > 0) {
    const startedAt = input.context.startedAt;
    if (!isValidTimestamp(startedAt)) {
      return { decision: "reject", reason: "cucumber-without-clock", authority: "none" };
    }
    const mtimeMs = cucumber.mtimeMs;
    if (!isValidTimestamp(mtimeMs)) {
      return { decision: "reject", reason: "cucumber-mtime-unavailable", authority: "none" };
    }
    if (mtimeMs < startedAt) {
      return { decision: "reject", reason: "stale-cucumber", authority: "none" };
    }
    return {
      decision: "accept",
      reason: "cucumber-during-run",
      authority: "cucumber",
      authorityPath: cucumber.relativePath,
      source: "cucumber",
      summary: {
        source: "cucumber",
        total: cucumber.summary.total,
        passed: cucumber.summary.passed,
        failed: cucumber.summary.failed,
        skipped: cucumber.summary.skipped,
        results: cucumber.summary.results,
      },
    };
  }

  if (input.trx.state === "parse-error") {
    return { decision: "reject", reason: "trx-unreadable", authority: "none" };
  }
  if (input.trx.state === "empty") {
    return { decision: "reject", reason: "trx-empty", authority: "none" };
  }
  return { decision: "reject", reason: "no-evidence", authority: "none" };
}

/** Finite epoch milliseconds. NaN, Infinity, and negatives are not a clock or an mtime. */
function isValidTimestamp(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
