import * as fs from "fs";
import * as path from "path";
import { analyzeDotnetOutput } from "./analyzer";
import {
  FailedScenarioSnapshot,
  LastRunSnapshot,
  RunSummarySnapshot,
} from "./aiFailureContext";
import { discoverDomains } from "../gherkin/discovery";
import { DomainGroup } from "../gherkin/model";
import {
  findOutlineExampleMatchInFeature,
  matchesScenarioInFeature,
} from "../results/scenarioMatch";
import { fromHistoryEntry } from "../results/executionRecord";
import { RunHistoryEntry } from "../results/runHistory";
import { parseTrx, TrxSummary } from "../results/trxParser";
import { sanitize } from "../../security/sanitizer";
import { LAST_FAILURE_LOG_NAME } from "./lastFailureArtifact";

export interface FailureSnapshotInput {
  projectDir: string;
  trxPath?: string;
  logPath?: string;
  trxText?: string;
  logText?: string;
}

export interface RehydratedFailureSnapshotInput {
  projectDir: string;
  trxAbsolutePath: string;
  trxMtimeMs: number;
  logPath?: string;
  history?: { stage?: string; mode?: string; filter?: string };
}

export class NoFailureContextError extends Error {
  constructor(message = "no failure context") {
    super(message);
    this.name = "NoFailureContextError";
  }
}

function readOptionalFile(filePath: string | undefined): string | undefined {
  if (!filePath) {
    return undefined;
  }
  return fs.readFileSync(filePath, "utf8");
}

function parseSummaryFromLog(logText: string): RunSummarySnapshot | undefined {
  const match =
    /Failed:\s+(\d+),\s+Passed:\s+(\d+),\s+Skipped:\s+(\d+),\s+Total:\s+(\d+)/.exec(logText);
  if (!match) {
    return undefined;
  }
  return {
    failed: Number(match[1]),
    passed: Number(match[2]),
    skipped: Number(match[3]),
    total: Number(match[4]),
    source: "log",
  };
}

function summaryFromTrx(trxSummary: TrxSummary): RunSummarySnapshot {
  return {
    passed: trxSummary.passed,
    failed: trxSummary.failed,
    skipped: trxSummary.skipped,
    total: trxSummary.total,
    source: "trx",
  };
}

function buildOutputFromTrx(trxSummary: TrxSummary): string {
  return trxSummary.results
    .filter((result) => result.outcome === "failed")
    .map((result) => {
      const err = result.errorMessage?.trim();
      return err ? `${result.testName}: ${sanitize(err)}` : result.testName;
    })
    .join("\n");
}

function mapFailedScenariosFromTrx(
  trxSummary: TrxSummary,
  domains: DomainGroup[],
  projectDir: string,
): FailedScenarioSnapshot[] {
  const failedResults = trxSummary.results.filter((result) => result.outcome === "failed");
  const mapped: FailedScenarioSnapshot[] = [];
  const seen = new Set<string>();

  for (const result of failedResults) {
    let featurePath = "";
    let scenarioName = result.testName;

    outer: for (const domain of domains) {
      for (const feature of domain.features) {
        for (const scenario of feature.scenarios) {
          if (scenario.examples && scenario.examples.length > 0) {
            const exampleMatch = findOutlineExampleMatchInFeature(
              result.testName,
              feature,
              scenario,
              scenario.examples,
            );
            if (exampleMatch) {
              featurePath = feature.filePath;
              scenarioName = scenario.name;
              break outer;
            }
          } else if (matchesScenarioInFeature(result.testName, feature, scenario)) {
            featurePath = feature.filePath;
            scenarioName = scenario.name;
            break outer;
          }
        }
      }
    }

    const key = `${featurePath}|${scenarioName}|${result.testName}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);

    mapped.push({
      featurePath: featurePath || path.join(projectDir, result.testName),
      scenarioName,
      errorMessage:
        result.errorMessage === undefined ? undefined : sanitize(result.errorMessage),
    });
  }

  return mapped;
}

export function hasFailureContext(trxSummary: TrxSummary | undefined, logText: string): boolean {
  if (trxSummary && trxSummary.failed > 0) {
    return true;
  }
  const trimmed = logText.trim();
  if (!trimmed) {
    return false;
  }
  const diagnostics = analyzeDotnetOutput(trimmed, { trxSummary });
  if (diagnostics.some((entry) => entry.severity === "error")) {
    return true;
  }
  const summary = parseSummaryFromLog(trimmed);
  return !!summary && summary.failed > 0;
}

/** Builds a minimal LastRunSnapshot from TRX/log artifacts for headless failure context. */
export function buildFailureSnapshotFromArtifacts(input: FailureSnapshotInput): LastRunSnapshot {
  const projectDir = path.resolve(input.projectDir);
  const trxText = input.trxText ?? readOptionalFile(input.trxPath);
  const logText = input.logText ?? readOptionalFile(input.logPath) ?? "";

  if (!trxText && !logText.trim()) {
    throw new Error("At least one of trx or log is required");
  }

  const trxSummary = trxText ? parseTrx(trxText) : undefined;
  if (!hasFailureContext(trxSummary, logText)) {
    throw new NoFailureContextError();
  }

  const domains = trxSummary ? discoverDomains(projectDir) : [];
  const summary =
    (trxSummary ? summaryFromTrx(trxSummary) : undefined) ??
    parseSummaryFromLog(logText) ?? {
      passed: 0,
      failed: 0,
      skipped: 0,
      total: 0,
      source: "cli",
    };

  const outputForAnalysis = logText.trim() || (trxSummary ? buildOutputFromTrx(trxSummary) : "");
  const failedScenarios = trxSummary ? mapFailedScenariosFromTrx(trxSummary, domains, projectDir) : [];

  return {
    timestamp: Date.now(),
    stage: "cli",
    mode: "cli",
    scopeLabels: ["cli (headless)"],
    projectDir,
    exitCode: summary.failed > 0 ? 1 : null,
    summary,
    outputForAnalysis,
    failedScenarios,
    evidence: [],
    trxSummary,
    trxPath: input.trxPath
      ? path.isAbsolute(input.trxPath)
        ? path.relative(projectDir, input.trxPath).split(path.sep).join("/")
        : input.trxPath.replace(/\\/g, "/")
      : undefined,
  };
}

/** Resolves optional Pilot failure log next to TestResults. */
export function resolvePilotFailureLogPath(projectDir: string): string | undefined {
  const logPath = path.join(path.resolve(projectDir), "TestResults", LAST_FAILURE_LOG_NAME);
  return fs.existsSync(logPath) ? logPath : undefined;
}

/**
 * Builds a LastRunSnapshot for Copy for AI after reload, using TRX(+log) artifacts
 * and optional run-history metadata (never invents stage=prod).
 */
export function buildRehydratedFailureSnapshot(
  input: RehydratedFailureSnapshotInput,
): LastRunSnapshot {
  const logPath = input.logPath;
  const snapshot = buildFailureSnapshotFromArtifacts({
    projectDir: input.projectDir,
    trxPath: input.trxAbsolutePath,
    logPath,
  });
  return {
    ...snapshot,
    timestamp: input.trxMtimeMs,
    stage: sanitize(input.history?.stage?.trim() || "unknown"),
    mode: sanitize(input.history?.mode?.trim() || "unknown"),
    filter: input.history?.filter ? sanitize(input.history.filter) : undefined,
    scopeLabels: ["rehydrated from TRX"],
    provenance: "rehydrated-trx",
  };
}

/** Same as buildRehydratedFailureSnapshot but returns undefined when no failures. */
export function tryBuildRehydratedFailureSnapshot(
  input: RehydratedFailureSnapshotInput,
): LastRunSnapshot | undefined {
  try {
    return buildRehydratedFailureSnapshot(input);
  } catch (error) {
    if (error instanceof NoFailureContextError) {
      return undefined;
    }
    throw error;
  }
}

/**
 * Reload Copy for AI from a history entry. Counts and diagnostics come from the entry.
 * The designated TRX is read only to fill a scenario message the entry omitted.
 * The side log is not opened.
 */
export function buildFailureSnapshotFromHistoryEntry(input: {
  projectDir: string;
  entry: RunHistoryEntry;
  trxAbsolutePath?: string;
}): LastRunSnapshot | undefined {
  const facts = fromHistoryEntry(input.entry);
  if (!facts || facts.counts.failed <= 0) {
    return undefined;
  }
  const failedScenarios: FailedScenarioSnapshot[] = [];
  const messageTargets: MessageFillTarget[] = [];
  for (const scenario of facts.scenarios) {
    if (scenario.outcome !== "failed") {
      continue;
    }
    const snapshot: FailedScenarioSnapshot = {
      featurePath: scenario.featurePath,
      scenarioName: scenario.scenarioName,
      ...(scenario.errorMessage !== undefined ? { errorMessage: scenario.errorMessage } : {}),
    };
    failedScenarios.push(snapshot);
    messageTargets.push({ snapshot, rowIndex: scenario.rowIndex });
  }
  fillMissingScenarioMessages(messageTargets, input.trxAbsolutePath);
  const projectDir = path.resolve(input.projectDir);
  const published = facts.publication;
  return {
    timestamp: facts.finishedAt,
    stage: input.entry.stage,
    mode: input.entry.mode,
    ...(facts.filter !== undefined ? { filter: facts.filter } : {}),
    scopeLabels: input.entry.scopeLabel ? input.entry.scopeLabel.split(" | ") : [],
    projectDir,
    exitCode: null,
    ...(facts.projectKey ? { projectKey: facts.projectKey } : {}),
    summary: {
      passed: facts.counts.passed,
      failed: facts.counts.failed,
      skipped: facts.counts.skipped,
      total: facts.counts.total,
      ...(published?.publication === "accepted" ? { source: published.source } : {}),
    },
    outputForAnalysis: "",
    failedScenarios,
    evidence: [],
    ...(input.trxAbsolutePath
      ? { trxPath: path.relative(projectDir, input.trxAbsolutePath).split(path.sep).join("/") }
      : {}),
    provenance: "rehydrated-trx",
    ...(facts.diagnostics ? { persistedDiagnostics: facts.diagnostics.map((item) => ({ ...item })) } : {}),
  };
}

interface MessageFillTarget {
  snapshot: FailedScenarioSnapshot;
  /** Present when the sealed row already names an outline row. */
  rowIndex?: number;
}

/**
 * Copies a missing error only when the stored scenario name is exactly one TRX
 * test name and no other pending row has that name. A unique substring is not
 * identity. A known `rowIndex` is not that test name, so the message is omitted.
 */
function fillMissingScenarioMessages(targets: MessageFillTarget[], trxAbsolutePath: string | undefined): void {
  if (!trxAbsolutePath || targets.every((target) => target.snapshot.errorMessage)) {
    return;
  }
  let summary: TrxSummary | undefined;
  try {
    summary = parseTrx(fs.readFileSync(trxAbsolutePath, "utf8"));
  } catch {
    return;
  }
  const failed = summary.results.filter((result) => result.outcome === "failed" && result.errorMessage);
  const pending = targets.filter((target) => !target.snapshot.errorMessage);
  for (const target of pending) {
    if (target.rowIndex !== undefined) {
      continue;
    }
    const sameName = pending.filter((item) => item.snapshot.scenarioName === target.snapshot.scenarioName);
    if (sameName.length !== 1) {
      continue;
    }
    const matches = failed.filter((result) => result.testName === target.snapshot.scenarioName);
    if (matches.length === 1 && matches[0].errorMessage) {
      target.snapshot.errorMessage = sanitize(matches[0].errorMessage);
    }
  }
}
