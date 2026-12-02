import * as path from "path";
import { Diagnostic } from "../diagnostics/analyzer";
import { LastRunSnapshot } from "../diagnostics/aiFailureContext";
import { RunTarget } from "../runner/runTarget";
import { isExecutionId } from "../runner/executionIdentity";
import {
  ApproximationReason,
  SelectionPrecision,
  SelectionStrategy,
} from "../runner/selectionResolver";
import { sanitize } from "../../security/sanitizer";
import {
  copyObservedInterval,
  type InvocationTiming,
  type ObservedInterval,
  sealObservedTiming,
} from "./observedTiming";
import type { PersistedReconciliation } from "./reconciliationPersist";
import { ResultAcceptance } from "./resultAcceptance";
import {
  durationFromInvocation,
  historyPublicationFields,
  type PublicationRecord,
  publicationFromFields,
} from "./resultEvidence";
import {
  ExecutionOrigin,
  RunHistoryEntry,
  RunHistoryStatus,
  RunKind,
  ScenarioRunRecord,
} from "./runHistory";
import { SessionEvidence, SessionRunSnapshot } from "./sessionRunSnapshot";

const APPROXIMATION_REASONS: readonly ApproximationReason[] = [
  "unsafe-text",
  "namespace-unknown",
  "class-rule-insufficient",
  "ambiguous-source",
  "mtp-unobserved",
  "composite",
  "generator-unverified",
  "config-identity",
  "config-unknown",
  "config-invalid",
  "config-case-collision",
  "identity-collision",
  "row-unmodified",
];

const PRECISIONS: readonly SelectionPrecision[] = ["specific", "approximate", "unknown", "unfiltered"];

export type TargetKey =
  | { kind: "all" }
  | { kind: "tag"; tag: string }
  | { kind: "domain"; name: string }
  | { kind: "feature"; path: string; name: string }
  | { kind: "scenario"; path: string; name: string; line: number }
  | { kind: "outlineRow"; path: string; name: string; line: number; rowIndex: number };

export interface SentSelection {
  vstestFilter?: string;
  mtp: { mode: "resolved"; args: string[] } | { mode: "legacy" };
  trxPath?: string;
}

export interface PersistedDiagnostic {
  code: string;
  severity: "error" | "warning" | "info";
  title: string;
  detail?: string;
}

export type RejectionReason =
  | "no-summary"
  | "no-evidence"
  | "trx-empty"
  | "trx-unreadable"
  | "stale-cucumber"
  | "cucumber-without-clock"
  | "cucumber-mtime-unavailable"
  | "restore-requires-trx";

export interface OpenExecutionContext {
  executionId: string;
  projectKey?: string;
  projectLabel?: string;
  requested: {
    origin?: ExecutionOrigin;
    runKind: RunKind;
    stage: string;
    mode: string;
    scopeLabels: string[];
    targetKeys: TargetKey[];
    rawFilter?: string;
  };
  resolved: SelectionStrategy;
  priorExecutionId?: string;
  /** Written once, by `attachInvocationClock`, before spawn. */
  startedAt?: number;
  /** Written once, by `attachInvocationClock`, before spawn. */
  sent?: SentSelection;
}

export interface SealedExecutionRecord {
  executionId: string;
  finishedAt: number;
  status: RunHistoryStatus;
  projectKey?: string;
  projectLabel?: string;
  requested: OpenExecutionContext["requested"] & { requestedFilter?: string };
  resolved: SelectionStrategy;
  sent: SentSelection;
  observed: {
    startedAt: number;
    exitCode: number | null;
    durationMs?: number;
    counts: { passed: number; failed: number; skipped: number; total: number };
    acceptance?: {
      decision: "accept" | "reject";
      reason: string;
      authority?: "trx" | "cucumber" | "none";
      source?: "trx" | "merged" | "cucumber";
    };
    intervals?: ObservedInterval[];
    unattributedMs?: number;
  };
  attributed: {
    method: "reconciliation-v1" | "matcher-v1" | "none";
    scenarios: ScenarioRunRecord[];
    reconciliation?: PersistedReconciliation;
  };
  published: PublicationRecord;
  diagnostics: PersistedDiagnostic[];
  priorExecutionId?: string;
}

export type SealResult =
  | { kind: "recorded"; record: SealedExecutionRecord }
  | { kind: "unrecorded"; executionId: string; reason: RejectionReason };

export interface FinishObservation {
  finishedAt: number;
  exitCode: number | null;
  canceled: boolean;
  summary?: { total: number; passed: number; failed: number; skipped: number };
  live?: { completed: number; passed: number; failed: number; skipped: number };
  scenarios: ScenarioRunRecord[];
  reconciliation?: PersistedReconciliation;
  diagnostics: PersistedDiagnostic[];
  timing?: InvocationTiming;
  bracketEnd?: number;
  publication?: PublicationRecord;
  acceptance?: ResultAcceptance;
}

export interface DurableExecutionFacts {
  id: string;
  finishedAt: number;
  startedAt?: number;
  status?: RunHistoryStatus;
  counts: { passed: number; failed: number; skipped: number; total: number };
  scenarios: ScenarioRunRecord[];
  publication?: PublicationRecord;
  precision?: SelectionPrecision;
  reason?: ApproximationReason;
  runner?: "vstest" | "mtp";
  mtpMode?: "legacy" | "resolved";
  mtpArgs?: string[];
  filter?: string;
  requestedFilter?: string;
  attribution?: "reconciliation-v1" | "matcher-v1" | "none";
  reconciliation?: PersistedReconciliation;
  targetKeys?: TargetKey[];
  diagnostics?: PersistedDiagnostic[];
  priorExecutionId?: string;
  projectKey?: string;
  projectLabel?: string;
  intervals?: ObservedInterval[];
  unattributedMs?: number;
}

export function targetKey(target: RunTarget): TargetKey {
  switch (target.kind) {
    case "all":
      return { kind: "all" };
    case "tag":
      return { kind: "tag", tag: target.tag };
    case "domain":
      return { kind: "domain", name: target.group.name };
    case "feature":
      return { kind: "feature", path: target.feature.filePath, name: target.feature.name };
    case "scenario":
      return {
        kind: "scenario",
        path: target.feature.filePath,
        name: target.scenario.name,
        line: target.scenario.line,
      };
    case "outlineRow":
      return {
        kind: "outlineRow",
        path: target.feature.filePath,
        name: target.scenario.name,
        line: target.scenario.line,
        rowIndex: target.example.rowIndex,
      };
  }
}

export function admitExecution(input: {
  executionId: string;
  projectKey?: string;
  projectLabel?: string;
  requested: {
    origin?: ExecutionOrigin;
    runKind: RunKind;
    stage: string;
    mode: string;
    scopeLabels: string[];
    targets: RunTarget[];
    rawFilter?: string;
  };
  resolved: SelectionStrategy;
  priorExecutionId?: string;
}): OpenExecutionContext {
  if (!isExecutionId(input.executionId)) {
    throw new Error("execution id is not an admission id");
  }
  if (input.priorExecutionId !== undefined && !isExecutionId(input.priorExecutionId)) {
    throw new Error("prior execution id is not an admission id");
  }
  const rawFilter = input.requested.rawFilter?.trim();
  return {
    executionId: input.executionId,
    ...(input.projectKey ? { projectKey: input.projectKey } : {}),
    ...(input.projectLabel ? { projectLabel: input.projectLabel } : {}),
    requested: {
      ...(input.requested.origin ? { origin: input.requested.origin } : {}),
      runKind: input.requested.runKind,
      stage: input.requested.stage,
      mode: input.requested.mode,
      scopeLabels: input.requested.scopeLabels.slice(),
      targetKeys: input.requested.targets.map(targetKey),
      ...(rawFilter ? { rawFilter } : {}),
    },
    resolved: copyStrategy(input.resolved),
    ...(input.priorExecutionId ? { priorExecutionId: input.priorExecutionId } : {}),
  };
}

/** The only writer of the invocation clock and of what was sent. */
export function attachInvocationClock(
  context: OpenExecutionContext,
  startedAt: number,
  sent: SentSelection,
): void {
  if (!isWallClock(startedAt)) {
    throw new Error("invocation clock is not a valid timestamp");
  }
  context.startedAt = startedAt;
  context.sent = copySent(sent);
}

export function sealExecution(
  context: OpenExecutionContext,
  observation: FinishObservation,
): SealResult {
  if (!isWallClock(context.startedAt) || !context.sent) {
    throw new Error("seal requires the invocation clock and the sent selection");
  }
  if (!Number.isFinite(observation.finishedAt)) {
    throw new Error("seal requires a finish clock");
  }

  const hasSummary = !!observation.summary && observation.summary.total > 0;
  const liveCompleted = observation.live?.completed ?? 0;
  if (!hasSummary && (!observation.canceled || liveCompleted === 0)) {
    return {
      kind: "unrecorded",
      executionId: context.executionId,
      reason: unrecordedReason(observation),
    };
  }

  const partial = !hasSummary;
  const publication = observation.publication;
  if (!publication) {
    throw new Error("recorded finish is missing a publication");
  }
  if (partial && publication.publication !== "partial-live") {
    throw new Error("partial-live finish requires that publication");
  }
  if (!partial && publication.publication !== "accepted") {
    throw new Error("accepted finish requires that publication");
  }

  const counts = partial
    ? {
        passed: observation.live!.passed,
        failed: observation.live!.failed,
        skipped: observation.live!.skipped,
        total: observation.live!.completed,
      }
    : {
        passed: observation.summary!.passed,
        failed: observation.summary!.failed,
        skipped: observation.summary!.skipped,
        total: observation.summary!.total,
      };
  const scenarios = partial ? [] : observation.scenarios.map(copyScenario);
  const reconciliation = observation.reconciliation ? copyPersisted(observation.reconciliation) : undefined;
  const timing = sealedTiming(observation);
  const requestedFilter = distinctRequestedFilter(context.requested.rawFilter, context.sent.vstestFilter);
  const record: SealedExecutionRecord = {
    executionId: context.executionId,
    finishedAt: observation.finishedAt,
    status: observation.canceled ? "canceled" : "completed",
    ...(context.projectKey ? { projectKey: context.projectKey } : {}),
    ...(context.projectLabel ? { projectLabel: context.projectLabel } : {}),
    requested: {
      ...copyRequested(context.requested),
      ...(requestedFilter ? { requestedFilter } : {}),
    },
    resolved: copyStrategy(context.resolved),
    sent: copySent(context.sent),
    observed: {
      startedAt: context.startedAt,
      exitCode: observation.exitCode,
      ...optionalDuration(observation.finishedAt, context.startedAt),
      counts,
      ...copyAcceptance(observation.acceptance),
      ...(timing.intervals ? { intervals: timing.intervals } : {}),
      ...(timing.unattributedMs !== undefined ? { unattributedMs: timing.unattributedMs } : {}),
    },
    attributed: {
      method: partial ? "none" : reconciliation ? "reconciliation-v1" : "matcher-v1",
      scenarios,
      ...(reconciliation ? { reconciliation } : {}),
    },
    published: copyPublication(publication),
    diagnostics: observation.diagnostics.map(copyDiagnostic),
    ...(context.priorExecutionId ? { priorExecutionId: context.priorExecutionId } : {}),
  };
  return { kind: "recorded", record: freezeRecord(record) };
}

export function toHistoryEntry(record: SealedExecutionRecord): RunHistoryEntry {
  const sentFilter = record.sent.vstestFilter;
  return {
    id: record.executionId,
    timestamp: record.finishedAt,
    stage: record.requested.stage,
    mode: record.requested.mode,
    scopeLabel: record.requested.scopeLabels.join(" | "),
    ...(sentFilter !== undefined ? { filter: sentFilter } : {}),
    passed: record.observed.counts.passed,
    failed: record.observed.counts.failed,
    skipped: record.observed.counts.skipped,
    total: record.observed.counts.total,
    ...optionalDuration(record.finishedAt, record.observed.startedAt),
    scenarios: record.attributed.scenarios.map(copyScenario),
    status: record.status,
    runKind: record.requested.runKind,
    ...(record.projectKey ? { projectKey: record.projectKey } : {}),
    ...(record.projectLabel ? { projectLabel: record.projectLabel } : {}),
    ...(record.requested.origin ? { origin: record.requested.origin } : {}),
    ...(record.sent.trxPath ? { trxPath: record.sent.trxPath } : {}),
    ...historyPublicationFields(record.published, record.observed.startedAt),
    ...(record.observed.intervals ? { intervals: record.observed.intervals.map(copyObservedInterval) } : {}),
    ...(record.observed.unattributedMs !== undefined ? { unattributedMs: record.observed.unattributedMs } : {}),
    targetKeys: record.requested.targetKeys.map(copyTargetKey),
    ...(record.requested.requestedFilter ? { requestedFilter: record.requested.requestedFilter } : {}),
    precision: record.resolved.precision,
    ...(record.resolved.precision === "approximate" && record.resolved.reason
      ? { reason: record.resolved.reason }
      : {}),
    runner: record.resolved.runner,
    mtpMode: record.sent.mtp.mode,
    ...(record.sent.mtp.mode === "resolved" ? { mtpArgs: record.sent.mtp.args.slice() } : {}),
    attribution: record.attributed.method,
    ...(record.attributed.reconciliation ? { reconciliation: copyPersisted(record.attributed.reconciliation) } : {}),
    diagnostics: record.diagnostics.map(copyDiagnostic),
    ...(record.priorExecutionId ? { priorExecutionId: record.priorExecutionId } : {}),
  };
}

/**
 * Read model for a stored entry. Absent facts stay unknown.
 * Does not rewrite the entry and does not invent precision, attribution, or project.
 */
export function fromHistoryEntry(entry: RunHistoryEntry): DurableExecutionFacts | undefined {
  if (typeof entry.id !== "string" || !Number.isFinite(entry.timestamp)) {
    return undefined;
  }
  const scenarios = Array.isArray(entry.scenarios) ? entry.scenarios.flatMap(readScenario) : [];
  const publication = publicationFromFields(entry);
  const precision = readPrecision(entry.precision, entry.reason);
  const attribution = readAttribution(entry.attribution, publication?.publication, scenarios.length);
  const reconciliation = readPersisted(entry.reconciliation);
  const mtp = readMtp(entry.mtpMode, entry.mtpArgs);
  const targetKeys = readTargetKeys(entry.targetKeys);
  const diagnostics = readDiagnostics(entry.diagnostics);
  const prior =
    typeof entry.priorExecutionId === "string" && isExecutionId(entry.priorExecutionId)
      ? entry.priorExecutionId
      : undefined;
  return {
    id: entry.id,
    finishedAt: entry.timestamp,
    ...(isWallClock(entry.startedAt) ? { startedAt: entry.startedAt } : {}),
    ...(entry.status === "completed" || entry.status === "canceled" ? { status: entry.status } : {}),
    counts: {
      passed: finiteCount(entry.passed),
      failed: finiteCount(entry.failed),
      skipped: finiteCount(entry.skipped),
      total: finiteCount(entry.total),
    },
    scenarios,
    ...(publication ? { publication } : {}),
    ...(precision ? { precision: precision.precision, ...(precision.reason ? { reason: precision.reason } : {}) } : {}),
    ...(entry.runner === "vstest" || entry.runner === "mtp" ? { runner: entry.runner } : {}),
    ...(mtp ? { mtpMode: mtp.mode, ...(mtp.args ? { mtpArgs: mtp.args } : {}) } : {}),
    ...(typeof entry.filter === "string" ? { filter: entry.filter } : {}),
    ...(typeof entry.requestedFilter === "string" && entry.requestedFilter.length > 0
      ? { requestedFilter: entry.requestedFilter }
      : {}),
    ...(attribution ? { attribution } : {}),
    ...(reconciliation ? { reconciliation } : {}),
    ...(targetKeys ? { targetKeys } : {}),
    ...(diagnostics ? { diagnostics } : {}),
    ...(prior ? { priorExecutionId: prior } : {}),
    ...(typeof entry.projectKey === "string" && entry.projectKey.length > 0 ? { projectKey: entry.projectKey } : {}),
    ...(typeof entry.projectLabel === "string" && entry.projectLabel.length > 0
      ? { projectLabel: entry.projectLabel }
      : {}),
    ...(entry.intervals ? { intervals: entry.intervals.map(copyObservedInterval) } : {}),
    ...(entry.unattributedMs !== undefined ? { unattributedMs: entry.unattributedMs } : {}),
  };
}

export function projectSession(
  record: SealedExecutionRecord,
  extras: {
    projectDir: string;
    testTarget?: string;
    exitCode: number | null;
    evidence: SessionEvidence[];
    diagnostics: Diagnostic[];
  },
): SessionRunSnapshot {
  const published = record.published;
  return {
    timestamp: record.finishedAt,
    stage: record.requested.stage,
    mode: record.requested.mode,
    ...(record.sent.vstestFilter !== undefined ? { filter: record.sent.vstestFilter } : {}),
    scopeLabels: record.requested.scopeLabels.slice(),
    projectDir: extras.projectDir,
    ...(extras.testTarget ? { testTarget: extras.testTarget } : {}),
    exitCode: extras.exitCode,
    status: record.status,
    summary: {
      passed: record.observed.counts.passed,
      failed: record.observed.counts.failed,
      skipped: record.observed.counts.skipped,
      total: record.observed.counts.total,
      ...(published.publication === "accepted" ? { source: published.source } : {}),
    },
    failedScenarios: failedRows(record),
    diagnostics: extras.diagnostics.map((diagnostic) => ({ ...diagnostic })),
    evidence: extras.evidence.map((item) => ({ kind: item.kind, path: item.path })),
    ...(record.sent.trxPath ? { trxPath: record.sent.trxPath } : {}),
    publication: published.publication,
    executionId: record.executionId,
    ...(record.projectKey ? { projectKey: record.projectKey } : {}),
    ...(record.projectLabel ? { projectLabel: record.projectLabel } : {}),
  };
}

export function projectFailure(
  record: SealedExecutionRecord,
  extras: {
    projectDir: string;
    testTarget?: string;
    exitCode: number | null;
    outputForAnalysis: string;
    evidence: SessionEvidence[];
    trxSummary?: LastRunSnapshot["trxSummary"];
  },
): LastRunSnapshot {
  const published = record.published;
  return {
    timestamp: record.finishedAt,
    stage: record.requested.stage,
    mode: record.requested.mode,
    ...(record.sent.vstestFilter !== undefined ? { filter: record.sent.vstestFilter } : {}),
    scopeLabels: record.requested.scopeLabels.slice(),
    projectDir: extras.projectDir,
    ...(extras.testTarget ? { testTarget: extras.testTarget } : {}),
    exitCode: extras.exitCode,
    ...(record.projectKey ? { projectKey: record.projectKey } : {}),
    summary: {
      passed: record.observed.counts.passed,
      failed: record.observed.counts.failed,
      skipped: record.observed.counts.skipped,
      total: record.observed.counts.total,
      ...(published.publication === "accepted" ? { source: published.source } : {}),
    },
    outputForAnalysis: extras.outputForAnalysis,
    failedScenarios: failedRows(record),
    evidence: extras.evidence.map((item) => ({ kind: item.kind, path: item.path })),
    ...(record.sent.trxPath ? { trxPath: extras.projectDir ? relativeTrx(extras.projectDir, record.sent.trxPath) : record.sent.trxPath } : {}),
    ...(extras.trxSummary ? { trxSummary: extras.trxSummary } : {}),
  };
}

function failedRows(record: SealedExecutionRecord): Array<{ featurePath: string; scenarioName: string; errorMessage?: string }> {
  return record.attributed.scenarios
    .filter((scenario) => scenario.outcome === "failed")
    .map((scenario) => ({
      featurePath: scenario.featurePath,
      scenarioName: scenario.scenarioName,
      ...(scenario.errorMessage !== undefined ? { errorMessage: scenario.errorMessage } : {}),
    }));
}

function relativeTrx(projectDir: string, trxPath: string): string {
  return path.relative(projectDir, trxPath).split(path.sep).join("/");
}

function unrecordedReason(observation: FinishObservation): RejectionReason {
  if (!observation.canceled) {
    return "no-summary";
  }
  if (observation.acceptance?.decision === "reject") {
    return observation.acceptance.reason;
  }
  return "no-evidence";
}

function copyStrategy(strategy: SelectionStrategy): SelectionStrategy {
  if (strategy.precision === "approximate" && strategy.reason === undefined) {
    throw new Error("approximate selection requires a reason");
  }
  return {
    precision: strategy.precision,
    ...(strategy.precision === "approximate" && strategy.reason ? { reason: strategy.reason } : {}),
    scope: strategy.scope,
    runner: strategy.runner,
    ...(strategy.vstestFilter !== undefined ? { vstestFilter: strategy.vstestFilter } : {}),
    mtp:
      strategy.mtp.mode === "resolved"
        ? { mode: "resolved", args: strategy.mtp.args.slice() }
        : { mode: "legacy" },
  };
}

function copySent(sent: SentSelection): SentSelection {
  return {
    ...(sent.vstestFilter !== undefined ? { vstestFilter: sent.vstestFilter } : {}),
    ...(sent.trxPath !== undefined ? { trxPath: sent.trxPath } : {}),
    mtp: sent.mtp.mode === "resolved" ? { mode: "resolved", args: sent.mtp.args.slice() } : { mode: "legacy" },
  };
}

function copyRequested(requested: OpenExecutionContext["requested"]): OpenExecutionContext["requested"] {
  return {
    ...(requested.origin ? { origin: requested.origin } : {}),
    runKind: requested.runKind,
    stage: requested.stage,
    mode: requested.mode,
    scopeLabels: requested.scopeLabels.slice(),
    targetKeys: requested.targetKeys.map(copyTargetKey),
    ...(requested.rawFilter ? { rawFilter: requested.rawFilter } : {}),
  };
}

function copyTargetKey(key: TargetKey): TargetKey {
  return { ...key };
}

function copyScenario(record: ScenarioRunRecord): ScenarioRunRecord {
  return {
    featurePath: record.featurePath,
    scenarioLine: record.scenarioLine,
    scenarioName: record.scenarioName,
    outcome: record.outcome,
    ...(record.durationMs !== undefined ? { durationMs: record.durationMs } : {}),
    ...(record.errorMessage !== undefined ? { errorMessage: sanitize(record.errorMessage) } : {}),
    ...(record.rowIndex !== undefined ? { rowIndex: record.rowIndex } : {}),
    ...(record.rowFingerprint !== undefined ? { rowFingerprint: record.rowFingerprint } : {}),
  };
}

function copyDiagnostic(diagnostic: PersistedDiagnostic): PersistedDiagnostic {
  return {
    code: diagnostic.code,
    severity: diagnostic.severity,
    title: sanitize(diagnostic.title),
    ...(diagnostic.detail !== undefined ? { detail: sanitize(diagnostic.detail) } : {}),
  };
}

function copyPublication(publication: PublicationRecord): PublicationRecord {
  if (publication.publication === "partial-live") {
    return { publication: "partial-live" };
  }
  if (publication.authority === "cucumber") {
    return {
      publication: "accepted",
      authority: "cucumber",
      source: "cucumber",
      reason: "cucumber-during-run",
      ...(publication.authorityPath ? { authorityPath: publication.authorityPath } : {}),
    };
  }
  return {
    publication: "accepted",
    authority: "trx",
    source: publication.source === "merged" ? "merged" : "trx",
    reason: "trx-usable",
    ...(publication.authorityPath ? { authorityPath: publication.authorityPath } : {}),
  };
}

function copyAcceptance(
  acceptance: ResultAcceptance | undefined,
): { acceptance: SealedExecutionRecord["observed"]["acceptance"] } | undefined {
  if (!acceptance) {
    return undefined;
  }
  if (acceptance.decision === "reject") {
    return { acceptance: { decision: "reject", reason: acceptance.reason, authority: "none" } };
  }
  return {
    acceptance: {
      decision: "accept",
      reason: acceptance.reason,
      authority: acceptance.authority,
      source: acceptance.source,
    },
  };
}

function sealedTiming(observation: FinishObservation): { intervals?: ObservedInterval[]; unattributedMs?: number } {
  if (!observation.timing) {
    return {};
  }
  if (observation.bracketEnd === undefined) {
    throw new Error("seal requires a bracket end when a timing bag is present");
  }
  const sealed = sealObservedTiming(observation.timing, observation.bracketEnd);
  return {
    ...(sealed.intervals ? { intervals: sealed.intervals.map(copyObservedInterval) } : {}),
    ...(sealed.unattributedMs !== undefined ? { unattributedMs: sealed.unattributedMs } : {}),
  };
}

function optionalDuration(finishedAt: number, startedAt: number): { durationMs?: number } {
  const durationMs = durationFromInvocation(finishedAt, startedAt);
  return durationMs === undefined ? {} : { durationMs };
}

function distinctRequestedFilter(raw: string | undefined, sent: string | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  if (raw === (sent ?? "")) {
    return undefined;
  }
  return raw;
}

function isWallClock(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function finiteCount(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function readScenario(value: ScenarioRunRecord): ScenarioRunRecord[] {
  if (!value || typeof value.scenarioName !== "string" || typeof value.featurePath !== "string") {
    return [];
  }
  if (value.outcome !== "passed" && value.outcome !== "failed" && value.outcome !== "skipped" && value.outcome !== "unknown") {
    return [];
  }
  const scenario: ScenarioRunRecord = {
    featurePath: value.featurePath,
    scenarioLine: typeof value.scenarioLine === "number" ? value.scenarioLine : 0,
    scenarioName: value.scenarioName,
    outcome: value.outcome,
    ...(typeof value.durationMs === "number" ? { durationMs: value.durationMs } : {}),
    ...(typeof value.errorMessage === "string" ? { errorMessage: value.errorMessage } : {}),
  };
  if (typeof value.rowIndex === "number" && Number.isInteger(value.rowIndex) && value.rowIndex >= 0) {
    scenario.rowIndex = value.rowIndex;
  }
  if (typeof value.rowFingerprint === "string" && /^[0-9a-f]{64}$/.test(value.rowFingerprint)) {
    scenario.rowFingerprint = value.rowFingerprint;
  }
  return [scenario];
}

function readPrecision(
  precision: RunHistoryEntry["precision"],
  reason: RunHistoryEntry["reason"],
): { precision: SelectionPrecision; reason?: ApproximationReason } | undefined {
  if (!precision || !PRECISIONS.includes(precision)) {
    return undefined;
  }
  if (precision === "approximate") {
    if (!reason || !APPROXIMATION_REASONS.includes(reason as ApproximationReason)) {
      return undefined;
    }
    return { precision, reason: reason as ApproximationReason };
  }
  return { precision };
}

function readAttribution(
  attribution: RunHistoryEntry["attribution"],
  publication: PublicationRecord["publication"] | undefined,
  scenarioCount: number,
): "reconciliation-v1" | "matcher-v1" | "none" | undefined {
  if (attribution !== "reconciliation-v1" && attribution !== "matcher-v1" && attribution !== "none") {
    return undefined;
  }
  if (attribution === "none" && scenarioCount > 0) {
    return undefined;
  }
  if (attribution === "matcher-v1" && publication === "partial-live") {
    return undefined;
  }
  return attribution;
}

function copyPersisted(value: PersistedReconciliation): PersistedReconciliation {
  return {
    version: 1,
    evidence: value.evidence,
    integrity: value.integrity,
    scope: value.scope,
    canceled: value.canceled,
    sourceReview: value.sourceReview,
    ...(value.sourceRevision ? { sourceRevision: value.sourceRevision } : {}),
    residueTruncated: value.residueTruncated,
    residueCounts: { ...value.residueCounts },
    residue: value.residue.map((item) => ({ ...item })),
  };
}

function readPersisted(value: PersistedReconciliation | undefined): PersistedReconciliation | undefined {
  if (!value || value.version !== 1) {
    return undefined;
  }
  if (value.evidence !== "accepted-trx" && value.evidence !== "accepted-cucumber" && value.evidence !== "partial-live") {
    return undefined;
  }
  if (value.sourceReview !== "unchanged" && value.sourceReview !== "modified" && value.sourceReview !== "unverified") {
    return undefined;
  }
  if (!value.residueCounts || !Array.isArray(value.residue)) {
    return undefined;
  }
  return copyPersisted(value);
}

function readMtp(
  mode: RunHistoryEntry["mtpMode"],
  args: RunHistoryEntry["mtpArgs"],
): { mode: "legacy" | "resolved"; args?: string[] } | undefined {
  if (mode === "legacy") {
    return { mode: "legacy" };
  }
  if (mode === "resolved" && Array.isArray(args) && args.length > 0 && args.every((arg) => typeof arg === "string" && arg.length > 0)) {
    return { mode: "resolved", args: args.slice() };
  }
  return undefined;
}

function readTargetKeys(value: RunHistoryEntry["targetKeys"]): TargetKey[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const keys = value.flatMap(readTargetKey);
  if (keys.length === 0 && value.length > 0) {
    return undefined;
  }
  return keys;
}

function readTargetKey(value: TargetKey): TargetKey[] {
  if (!value || typeof value !== "object") {
    return [];
  }
  switch (value.kind) {
    case "all":
      return [{ kind: "all" }];
    case "tag":
      return typeof value.tag === "string" ? [{ kind: "tag", tag: value.tag }] : [];
    case "domain":
      return typeof value.name === "string" ? [{ kind: "domain", name: value.name }] : [];
    case "feature":
      return typeof value.path === "string" && typeof value.name === "string"
        ? [{ kind: "feature", path: value.path, name: value.name }]
        : [];
    case "scenario":
      return typeof value.path === "string" && typeof value.name === "string" && typeof value.line === "number"
        ? [{ kind: "scenario", path: value.path, name: value.name, line: value.line }]
        : [];
    case "outlineRow":
      return typeof value.path === "string" &&
        typeof value.name === "string" &&
        typeof value.line === "number" &&
        typeof value.rowIndex === "number"
        ? [{ kind: "outlineRow", path: value.path, name: value.name, line: value.line, rowIndex: value.rowIndex }]
        : [];
    default:
      return [];
  }
}

function readDiagnostics(value: RunHistoryEntry["diagnostics"]): PersistedDiagnostic[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const diagnostics = value.flatMap(readDiagnostic);
  if (diagnostics.length === 0 && value.length > 0) {
    return undefined;
  }
  return diagnostics;
}

function readDiagnostic(value: PersistedDiagnostic): PersistedDiagnostic[] {
  if (!value || typeof value.code !== "string" || typeof value.title !== "string") {
    return [];
  }
  if (value.severity !== "error" && value.severity !== "warning" && value.severity !== "info") {
    return [];
  }
  return [
    {
      code: value.code,
      severity: value.severity,
      title: value.title,
      ...(typeof value.detail === "string" ? { detail: value.detail } : {}),
    },
  ];
}

function freezeRecord(record: SealedExecutionRecord): SealedExecutionRecord {
  for (const key of record.requested.targetKeys) {
    Object.freeze(key);
  }
  Object.freeze(record.requested.targetKeys);
  Object.freeze(record.requested.scopeLabels);
  Object.freeze(record.requested);
  Object.freeze(record.resolved.mtp.mode === "resolved" ? record.resolved.mtp.args : record.resolved.mtp);
  Object.freeze(record.resolved.mtp);
  Object.freeze(record.resolved);
  Object.freeze(record.sent.mtp.mode === "resolved" ? record.sent.mtp.args : record.sent.mtp);
  Object.freeze(record.sent.mtp);
  Object.freeze(record.sent);
  Object.freeze(record.observed.counts);
  if (record.observed.acceptance) {
    Object.freeze(record.observed.acceptance);
  }
  if (record.observed.intervals) {
    for (const interval of record.observed.intervals) {
      Object.freeze(interval);
    }
    Object.freeze(record.observed.intervals);
  }
  Object.freeze(record.observed);
  for (const scenario of record.attributed.scenarios) {
    Object.freeze(scenario);
  }
  Object.freeze(record.attributed.scenarios);
  if (record.attributed.reconciliation) {
    Object.freeze(record.attributed.reconciliation.residueCounts);
    Object.freeze(record.attributed.reconciliation.residue);
    Object.freeze(record.attributed.reconciliation);
  }
  Object.freeze(record.attributed);
  Object.freeze(record.published);
  for (const diagnostic of record.diagnostics) {
    Object.freeze(diagnostic);
  }
  Object.freeze(record.diagnostics);
  return Object.freeze(record);
}
