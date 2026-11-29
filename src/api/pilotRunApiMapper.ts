import * as path from "path";
import { DomainGroup } from "../core/gherkin/model";
import { OutcomeRollup } from "../core/gherkin/outcomeRollup";
import { collectScenarioOutcomeValues } from "../core/gherkin/testExplorerLabels";
import { isEmitableProjectKey, isEmitableProjectLabel } from "../core/config/projectKey";
import { publicationFromFields } from "../core/results/resultEvidence";
import { isExecutionOrigin, RunHistoryEntry } from "../core/results/runHistory";
import { SessionRunSnapshot } from "../core/results/sessionRunSnapshot";
import { sanitize } from "../security/sanitizer";
import { Diagnostic } from "../core/diagnostics/analyzer";
import {
  PilotDiagnosticDto,
  PilotLastRunDto,
  PilotOutcomeRollupDto,
  PilotRunHistoryEntryDto,
} from "./types";

export function countOutcomeStoreLeaves(domains: DomainGroup[]): number {
  let total = 0;
  for (const domain of domains) {
    for (const feature of domain.features) {
      for (const scenario of feature.scenarios) {
        total += collectScenarioOutcomeValues(feature, scenario, {
          get: () => undefined,
          getDuration: () => undefined,
        }).length;
      }
    }
  }
  return total;
}

export function toAbsolutePath(value: string | undefined, projectDir?: string): string | undefined {
  if (!value) {
    return undefined;
  }
  return path.isAbsolute(value) ? value : path.resolve(projectDir ?? process.cwd(), value);
}

export function mapHistoryEntry(entry: RunHistoryEntry): PilotRunHistoryEntryDto {
  const dto: PilotRunHistoryEntryDto = {
    id: entry.id,
    timestamp: entry.timestamp,
    stage: entry.stage,
    mode: entry.mode,
    scopeLabel: entry.scopeLabel,
    filter: entry.filter,
    passed: entry.passed,
    failed: entry.failed,
    skipped: entry.skipped,
    total: entry.total,
    durationMs: entry.durationMs,
    status: entry.status,
    trxPath: entry.trxPath,
    scenarios: entry.scenarios.map((s) => ({
      featurePath: s.featurePath,
      scenarioLine: s.scenarioLine,
      scenarioName: s.scenarioName,
      outcome: s.outcome,
      durationMs: s.durationMs,
      errorMessage: s.errorMessage ? sanitize(s.errorMessage) : undefined,
    })),
  };
  if (entry.runKind) {
    dto.runKind = entry.runKind;
  }
  if (entry.projectKey && isEmitableProjectKey(entry.projectKey)) {
    dto.projectKey = entry.projectKey;
  }
  if (entry.projectLabel && isEmitableProjectLabel(entry.projectLabel)) {
    dto.projectLabel = entry.projectLabel;
  }
  if (isExecutionOrigin(entry.origin)) {
    dto.origin = entry.origin;
  }
  const published = publicationFromFields(entry);
  if (published?.publication === "accepted") {
    dto.publication = "accepted";
    dto.source = published.source;
  } else if (published?.publication === "partial-live") {
    dto.publication = "partial-live";
  }
  return dto;
}

export function mapRunHistory(entries: RunHistoryEntry[]): PilotRunHistoryEntryDto[] {
  return entries.map(mapHistoryEntry);
}

export function mapLastRun(snapshot: SessionRunSnapshot): PilotLastRunDto {
  const dto: PilotLastRunDto = {
    timestamp: snapshot.timestamp,
    stage: snapshot.stage,
    mode: snapshot.mode,
    filter: snapshot.filter,
    scopeLabels: [...snapshot.scopeLabels],
    projectDir: snapshot.projectDir,
    testTarget: snapshot.testTarget,
    exitCode: snapshot.exitCode,
    status: snapshot.status,
    summary: { ...snapshot.summary },
    failedScenarios: snapshot.failedScenarios.map((s) => ({
      featurePath: s.featurePath,
      scenarioName: s.scenarioName,
      errorMessage: s.errorMessage ? sanitize(s.errorMessage) : undefined,
    })),
    diagnostics: snapshot.diagnostics.map(mapDiagnostic),
    evidence: snapshot.evidence.map((e) => ({
      kind: e.kind,
      path: toAbsolutePath(e.path, snapshot.projectDir) ?? e.path,
    })),
    trxPath: toAbsolutePath(snapshot.trxPath, snapshot.projectDir),
  };
  if (snapshot.publication === "accepted" || snapshot.publication === "partial-live") {
    dto.publication = snapshot.publication;
  }
  if (snapshot.projectKey && isEmitableProjectKey(snapshot.projectKey)) {
    dto.projectKey = snapshot.projectKey;
  }
  if (snapshot.projectLabel && isEmitableProjectLabel(snapshot.projectLabel)) {
    dto.projectLabel = snapshot.projectLabel;
  }
  return dto;
}

export function mapRollup(
  rollup: OutcomeRollup,
  totalLeaves: number,
): PilotOutcomeRollupDto {
  return {
    passed: rollup.passed,
    failed: rollup.failed,
    skipped: rollup.skipped,
    withResults: rollup.withResults,
    pending: Math.max(0, totalLeaves - rollup.withResults),
  };
}

function mapDiagnostic(d: Diagnostic): PilotDiagnosticDto {
  return {
    code: d.code,
    severity: d.severity,
    title: d.title,
    detail: d.detail ? sanitize(d.detail) : undefined,
    hint: d.hint,
  };
}
