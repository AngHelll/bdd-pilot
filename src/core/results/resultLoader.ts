import * as fs from "fs";
import * as path from "path";
import { currentResultContext, isTraceEnabled, trace } from "../observability/lifecycleTrace";
import {
  acceptResultArtifacts,
  CucumberInterpretation,
  ResultAcceptance,
  ResultAcceptanceContext,
  TrxInterpretation,
} from "./resultAcceptance";
import { parseCucumberJson, CucumberSummary } from "./cucumberParser";
import { TrxSummary, parseTrx } from "./trxParser";

export interface UnifiedSummary {
  source: "trx" | "cucumber" | "merged";
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  results: TrxSummary["results"];
}

export interface LoadRunResultsContext {
  /** Defaults to `run`. Omitted context is a run without a clock. */
  mode?: ResultAcceptanceContext["mode"];
  startedAt?: number;
  /** Evaluated TargetPath. Omitted when this preparation did not acquire one. */
  targetPath?: string;
}

const CUCUMBER_CANDIDATES = [
  "CucumberResults.json",
  "cucumber.json",
  "TestResults/cucumber.json",
  "TestResults/TestResults/cucumber.json",
  "reports/cucumber/cucumber.json",
];

/**
 * Reads TRX and Cucumber artifacts, then asks the acceptance policy what may be published.
 * The first Cucumber file that parses wins, including a report whose total is 0.
 * A later candidate is not consulted. A total of 0 is not itself a usable summary.
 */
export function loadRunResults(
  projectDir: string,
  trxPath?: string,
  context?: LoadRunResultsContext,
): ResultAcceptance {
  const trx = interpretTrx(trxPath, projectDir, context?.targetPath);
  const cucumber = findAndParseCucumber(projectDir);
  const decision = acceptResultArtifacts({
    context: {
      mode: context?.mode ?? "run",
      startedAt: context?.startedAt,
    },
    trx,
    cucumber: toCucumberInterpretation(cucumber),
  });
  if (isTraceEnabled()) {
    traceLoadedResults({
      trx,
      trxPath,
      cucumber,
      decision,
      startedAt: context?.startedAt,
    });
  }
  return decision;
}

/** The summary carried by an acceptance. Reject has none, so the two cannot disagree. */
export function acceptedSummary(decision: ResultAcceptance): UnifiedSummary | undefined {
  return decision.decision === "accept" ? decision.summary : undefined;
}

function interpretTrx(trxPath: string | undefined, projectDir: string, targetPath?: string): TrxInterpretation {
  if (!trxPath) {
    return { state: "absent" };
  }
  if (!fs.existsSync(trxPath)) {
    return { state: "missing" };
  }
  const mtimeMs = fileStamp(trxPath);
  try {
    const summary = parseTrx(fs.readFileSync(trxPath, "utf8"), { projectDir, targetPath });
    if (summary.total > 0) {
      return { state: "ok", path: trxPath, mtimeMs, summary };
    }
    return { state: "empty", path: trxPath, mtimeMs };
  } catch {
    return { state: "parse-error", path: trxPath, mtimeMs };
  }
}

function toCucumberInterpretation(
  cucumber: ParsedCucumber | undefined,
): CucumberInterpretation | undefined {
  if (!cucumber) {
    return undefined;
  }
  return {
    relativePath: cucumber.relativePath,
    mtimeMs: cucumber.mtimeMs,
    summary: cucumber.summary,
  };
}

function traceLoadedResults(info: {
  trx: TrxInterpretation;
  trxPath?: string;
  cucumber: ParsedCucumber | undefined;
  decision: ResultAcceptance;
  startedAt?: number;
}): void {
  const ambient = currentResultContext();
  const startedAt = isFiniteTimestamp(info.startedAt) ? info.startedAt : undefined;
  const mtimeMs = stampMtime(info.decision, info.trx, info.cucumber);
  const priorToRun =
    mtimeMs !== undefined && startedAt !== undefined ? mtimeMs < startedAt : undefined;
  const accepted = info.decision.decision === "accept" ? info.decision : undefined;
  trace("results.loaded", {
    operationId: ambient?.operationId,
    artifact:
      accepted?.authority === "cucumber"
        ? info.cucumber?.relativePath
        : info.trxPath
          ? path.basename(info.trxPath)
          : undefined,
    cucumber: info.cucumber?.relativePath,
    acceptance: info.decision.decision,
    acceptanceReason: info.decision.reason,
    authority: info.decision.authority,
    source: accepted?.source,
    trxState: info.trx.state,
    fallback: accepted?.authority === "cucumber" ? info.trx.state : undefined,
    total: accepted?.summary.total ?? 0,
    passed: accepted?.summary.passed ?? 0,
    failed: accepted?.summary.failed ?? 0,
    skipped: accepted?.summary.skipped ?? 0,
    empty: (accepted?.summary.total ?? 0) === 0,
    mtimeMs,
    runStartedAt: startedAt,
    priorToRun,
  });
}

function stampMtime(
  decision: ResultAcceptance,
  trx: TrxInterpretation,
  cucumber: ParsedCucumber | undefined,
): number | undefined {
  if (decision.decision === "accept" && decision.authority === "cucumber") {
    return cucumber?.mtimeMs;
  }
  if (trx.state === "ok" || trx.state === "empty" || trx.state === "parse-error") {
    return trx.mtimeMs;
  }
  return undefined;
}

function isFiniteTimestamp(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function fileStamp(filePath: string): number | undefined {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return undefined;
  }
}

interface ParsedCucumber {
  summary: CucumberSummary;
  relativePath: string;
  absolutePath: string;
  mtimeMs?: number;
}

function findAndParseCucumber(projectDir: string): ParsedCucumber | undefined {
  for (const rel of CUCUMBER_CANDIDATES) {
    const absolutePath = path.join(projectDir, rel);
    if (!fs.existsSync(absolutePath)) {
      continue;
    }
    try {
      return {
        summary: parseCucumberJson(fs.readFileSync(absolutePath, "utf8")),
        relativePath: rel,
        absolutePath,
        mtimeMs: fileStamp(absolutePath),
      };
    } catch {
      // The next candidate is only reached when this file does not parse.
    }
  }
  return undefined;
}
