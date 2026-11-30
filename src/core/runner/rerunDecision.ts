import * as path from "path";
import { tagsMatch, groupByTag } from "../gherkin/groupByTag";
import { DomainGroup, FeatureInfo, OutlineExample, ScenarioInfo } from "../gherkin/model";
import { trace } from "../observability/lifecycleTrace";
import { FilterMappingConfig } from "./filterMapping";
import { appendMtpFilterArgs } from "./mtpFilter";
import { RunTarget } from "./runTarget";
import { DotnetTestRunner } from "./testRunner";
import { RunHistoryEntry } from "../results/runHistory";
import { UnifiedSummary } from "../results/resultLoader";
import { demonstratedScenarios, ReconciliationReport } from "../results/reconciliation";
import { fingerprintRow } from "../results/rowIdentity";
import { ScenarioRunRecord } from "../results/runHistory";

/**
 * Why a rerun cannot start. `no-failure` is the only reason that means the
 * owning invocation had no failed results. Every other reason means a reliable
 * selection could not be recovered.
 */
export type RerunUnavailableReason =
  | "no-failure"
  | "project-missing"
  | "project-mismatch"
  | "runner-mismatch"
  | "mapping-mismatch"
  | "target-missing"
  | "target-ambiguous"
  | "partial-attribution"
  | "outline-unknown"
  | "no-stored-filter"
  | "not-accepted"
  | "canceled"
  | "incomplete-results"
  | "empty-filter"
  | "mtp-incompatible";

export type RerunDecision =
  | { kind: "resolved-intent"; targets: RunTarget[] }
  | { kind: "opaque-filter"; filter: string }
  | {
      kind: "unavailable";
      reason: RerunUnavailableReason;
      /** Set only for `target-ambiguous`: where the two candidates appeared. */
      ambiguity?: "attribution" | "revalidation";
    };

export type RerunSlot =
  | { status: "empty" }
  | { status: "blocked"; reason: RerunUnavailableReason }
  | { status: "ready"; record: StoredRerun };

/** Session memory for one invocation. Not history and not API v1. */
export type StoredRerun =
  | { kind: "intent"; projectKey: string; targets: RunTarget[]; sourceExecutionId?: string }
  | {
      kind: "opaque";
      projectKey: string;
      runner: DotnetTestRunner;
      mapping: FilterMappingConfig;
      filter: string;
      sourceExecutionId?: string;
    };

export type RerunInstall =
  | { action: "keep" }
  | { action: "replace"; slot: RerunSlot };

export interface RerunFinishInput {
  canceled: boolean;
  /** Accepted publication only. `partial-live` and a missing value are not evidence. */
  publication?: "accepted" | "partial-live";
  summary?: UnifiedSummary;
  /** Failed count when no accepted summary exists, for example live progress. */
  observedFailed?: number;
  projectKey?: string;
  runner: DotnetTestRunner;
  mapping: FilterMappingConfig;
  /** Raw filter the caller asked for. Absent when the run had source targets. */
  rawFilter?: string;
  /** VSTest clause the strategy actually carried. Not an MTP argv. */
  executedFilter?: string;
  /** `resolved` means the process received measured MTP args, not this clause. */
  mtpMode: "legacy" | "resolved";
  targets: RunTarget[];
  domains: DomainGroup[];
  /** When present, the slot comes from this verdict and not from a name match. */
  report?: ReconciliationReport;
}

/**
 * What the invocation that owns the current epoch may do to the rerun slot.
 * A canceled run with no evidence keeps the previous slot. Any accepted
 * completion replaces it, including clearing targets from the previous run.
 */
export function assessRerunFinish(input: RerunFinishInput): RerunInstall {
  const failed = input.summary?.failed ?? input.observedFailed ?? 0;
  if (input.canceled && !input.summary && input.publication !== "partial-live" && input.publication !== "accepted") {
    return { action: "keep" };
  }
  if (input.canceled) {
    if (failed > 0) {
      return {
        action: "replace",
        slot: {
          status: "blocked",
          reason: input.publication === "accepted" ? "canceled" : "not-accepted",
        },
      };
    }
    return { action: "replace", slot: { status: "empty" } };
  }
  if (input.publication !== "accepted" || !input.summary) {
    return { action: "replace", slot: { status: "blocked", reason: "not-accepted" } };
  }
  if (input.summary.failed === 0) {
    return { action: "replace", slot: { status: "empty" } };
  }
  if (input.report) {
    return { action: "replace", slot: slotFromReport(input) };
  }
  return { action: "replace", slot: { status: "blocked", reason: "partial-attribution" } };
}

export function decideSessionRerun(input: {
  slot: RerunSlot;
  activeProjectKey?: string;
  domains: DomainGroup[];
  runner: DotnetTestRunner;
  mapping: FilterMappingConfig;
}): RerunDecision {
  if (input.slot.status === "empty") {
    return { kind: "unavailable", reason: "no-failure" };
  }
  if (input.slot.status === "blocked") {
    return input.slot.reason === "target-ambiguous"
      ? { kind: "unavailable", reason: input.slot.reason, ambiguity: "attribution" }
      : { kind: "unavailable", reason: input.slot.reason };
  }
  const record = input.slot.record;
  const project = projectRelation(record.projectKey, input.activeProjectKey);
  if (project !== "match") {
    return { kind: "unavailable", reason: project };
  }
  if (record.kind === "intent") {
    const fresh: RunTarget[] = [];
    for (const target of record.targets) {
      const checked = revalidateTarget(target, input.domains);
      if (!checked.ok) {
        return checked.reason === "target-ambiguous"
          ? { kind: "unavailable", reason: checked.reason, ambiguity: "revalidation" }
          : { kind: "unavailable", reason: checked.reason };
      }
      fresh.push(checked.target);
    }
    if (fresh.length === 0 || fresh.some((target) => target.kind === "all")) {
      return { kind: "unavailable", reason: "no-stored-filter" };
    }
    return { kind: "resolved-intent", targets: fresh };
  }
  if (record.runner !== input.runner) {
    return { kind: "unavailable", reason: "runner-mismatch" };
  }
  if (!sameMapping(record.mapping, input.mapping)) {
    return { kind: "unavailable", reason: "mapping-mismatch" };
  }
  const filter = record.filter.trim();
  if (!filter) {
    return { kind: "unavailable", reason: "empty-filter" };
  }
  if (!opaqueReplayCompatible(filter, input.runner)) {
    return { kind: "unavailable", reason: "mtp-incompatible" };
  }
  return { kind: "opaque-filter", filter };
}

export function decideHistoryRerun(input: {
  entry: RunHistoryEntry;
  activeProjectKey?: string;
  domains: DomainGroup[];
}): RerunDecision {
  const failed = input.entry.scenarios.filter((scenario) => scenario.outcome === "failed");
  if (failed.length === 0 && input.entry.failed === 0) {
    return { kind: "unavailable", reason: "no-failure" };
  }
  if (input.entry.status === "canceled") {
    return { kind: "unavailable", reason: "canceled" };
  }
  const project = projectRelation(input.entry.projectKey, input.activeProjectKey);
  if (project !== "match") {
    return { kind: "unavailable", reason: project };
  }
  if (failed.length === 0) {
    return { kind: "unavailable", reason: "no-stored-filter" };
  }
  if (input.entry.attribution === "reconciliation-v1") {
    return decideReconciledHistory(input.entry, failed, input.domains);
  }
  const targets: RunTarget[] = [];
  for (const record of failed) {
    if (!record.featurePath.trim() || record.scenarioLine <= 0 || !record.scenarioName.trim()) {
      return { kind: "unavailable", reason: "target-missing" };
    }
    const hits = distinctScenarios(
      findScenarios(input.domains, record.featurePath, record.scenarioLine, record.scenarioName),
    );
    if (hits.length === 0) {
      return { kind: "unavailable", reason: "target-missing" };
    }
    if (hits.length > 1) {
      return { kind: "unavailable", reason: "target-ambiguous", ambiguity: "revalidation" };
    }
    const hit = hits[0]!;
    if (hit.scenario.isOutline || (hit.scenario.examples?.length ?? 0) > 0) {
      return { kind: "unavailable", reason: "outline-unknown" };
    }
    targets.push({ kind: "scenario", feature: hit.feature, scenario: hit.scenario });
  }
  return { kind: "resolved-intent", targets };
}

export type RerunSurface = "command" | "dashboard" | "post-run";

export type RerunToast = "toast.noFailedRerun" | "toast.rerunUnavailable";

/** Opt-in lifecycle event. Counts and kinds only: no names, filters, or scenario text. */
export function traceRerunRequest(surface: RerunSurface, decision: RerunDecision): void {
  const kinds: Record<string, number> = {};
  if (decision.kind === "resolved-intent") {
    for (const target of decision.targets) {
      kinds[target.kind] = (kinds[target.kind] ?? 0) + 1;
    }
  }
  const targetKinds = Object.entries(kinds)
    .map(([kind, count]) => `${kind}:${count}`)
    .join(",");
  trace("rerun.requested", {
    surface,
    decision: decision.kind,
    ...(decision.kind === "unavailable" ? { reason: decision.reason } : {}),
    ...(decision.kind === "unavailable" && decision.ambiguity ? { ambiguity: decision.ambiguity } : {}),
    targetCount: decision.kind === "resolved-intent" ? decision.targets.length : 0,
    ...(targetKinds ? { targetKinds } : {}),
  });
}

/**
 * The host effect of a decision. `unavailable` never asks for a run.
 * An empty opaque filter never becomes Run All.
 */
export async function performRerunDecision(
  decision: RerunDecision,
  effects: {
    executeTargets: (targets: RunTarget[]) => Promise<void> | void;
    executeOpaque: (filter: string) => Promise<void> | void;
    notify: (toast: RerunToast) => void;
  },
): Promise<void> {
  if (decision.kind === "unavailable") {
    effects.notify(decision.reason === "no-failure" ? "toast.noFailedRerun" : "toast.rerunUnavailable");
    return;
  }
  if (decision.kind === "resolved-intent") {
    if (decision.targets.length === 0 || decision.targets.some((target) => target.kind === "all")) {
      effects.notify("toast.rerunUnavailable");
      return;
    }
    await effects.executeTargets(decision.targets);
    return;
  }
  const filter = decision.filter.trim();
  if (!filter) {
    effects.notify("toast.rerunUnavailable");
    return;
  }
  await effects.executeOpaque(filter);
}

/**
 * The legacy MTP translator is a pure function of the VSTest clause.
 * Replaying that same clause is the same argv. A translation that emits no
 * arguments would start an unfiltered process, so that case is not replayed.
 * Resolved MTP argv is never stored and never reconstructed here.
 */
export function opaqueReplayCompatible(filter: string, runner: DotnetTestRunner): boolean {
  if (!filter.trim()) {
    return false;
  }
  if (runner !== "mtp") {
    return true;
  }
  const args: string[] = [];
  appendMtpFilterArgs(args, filter);
  return args.length > 0;
}

function slotFromReport(input: RerunFinishInput): RerunSlot {
  const report = input.report;
  if (!report || (report.evidence !== "accepted-trx" && report.evidence !== "accepted-cucumber")) {
    return { status: "blocked", reason: "partial-attribution" };
  }
  const failed = demonstratedScenarios(report).filter((scenario) => scenario.outcome === "failed");
  if (report.counts.failed > failed.length || report.items.some((item) => item.outcome === "failed" && !isPublishedFailure(item))) {
    return { status: "blocked", reason: "partial-attribution" };
  }
  if (failed.length === 0) {
    return { status: "empty" };
  }
  const projectKey = presentKey(input.projectKey);
  if (!projectKey) {
    return { status: "blocked", reason: "project-missing" };
  }
  const targets = targetsFromDemonstrated(failed, input.domains);
  if (!targets) {
    return { status: "blocked", reason: "target-missing" };
  }
  return { status: "ready", record: { kind: "intent", projectKey, targets } };
}

function isPublishedFailure(item: { attribution: string; scope: string; outcome?: string }): boolean {
  return item.attribution === "demonstrated" && item.scope === "in-scope" && item.outcome === "failed";
}

function decideReconciledHistory(
  entry: RunHistoryEntry,
  failed: ScenarioRunRecord[],
  domains: DomainGroup[],
): RerunDecision {
  if (entry.failed > failed.length || entry.reconciliation?.residue.some((item) => item.outcome === "failed")) {
    return { kind: "unavailable", reason: "partial-attribution" };
  }
  const targets = targetsFromDemonstrated(failed, domains);
  if (!targets) {
    return { kind: "unavailable", reason: "target-missing" };
  }
  return { kind: "resolved-intent", targets };
}

function targetsFromDemonstrated(failed: readonly ScenarioRunRecord[], domains: DomainGroup[]): RunTarget[] | undefined {
  const targets: RunTarget[] = [];
  for (const record of failed) {
    const hits = distinctScenarios(findScenarios(domains, record.featurePath, record.scenarioLine, record.scenarioName));
    if (hits.length !== 1) {
      return undefined;
    }
    const hit = hits[0]!;
    if (record.rowIndex !== undefined || hit.scenario.isOutline || (hit.scenario.examples?.length ?? 0) > 0) {
      const example = hit.scenario.examples?.find((candidate) => candidate.rowIndex === record.rowIndex);
      if (!example || !record.rowFingerprint || fingerprintRow(example.headers, example.values) !== record.rowFingerprint) {
        return undefined;
      }
      targets.push({ kind: "outlineRow", feature: hit.feature, scenario: hit.scenario, example });
      continue;
    }
    targets.push({ kind: "scenario", feature: hit.feature, scenario: hit.scenario });
  }
  return targets;
}

function projectRelation(
  stored: string | undefined,
  active: string | undefined,
): "match" | "project-missing" | "project-mismatch" {
  const storedKey = presentKey(stored);
  const activeKey = presentKey(active);
  if (!storedKey || !activeKey) {
    return "project-missing";
  }
  return storedKey === activeKey ? "match" : "project-mismatch";
}

function presentKey(key: string | undefined): string | undefined {
  const trimmed = key?.trim();
  return trimmed ? trimmed : undefined;
}

function revalidateTarget(
  target: RunTarget,
  domains: DomainGroup[],
): { ok: true; target: RunTarget } | { ok: false; reason: RerunUnavailableReason } {
  switch (target.kind) {
    case "all":
      return { ok: false, reason: "no-stored-filter" };
    case "scenario": {
      const hits = distinctScenarios(
        findScenarios(
          domains,
          target.feature.filePath,
          target.scenario.line,
          target.scenario.name,
          target.feature.name,
        ),
      );
      if (hits.length === 0) {
        return { ok: false, reason: "target-missing" };
      }
      if (hits.length > 1) {
        return { ok: false, reason: "target-ambiguous" };
      }
      return { ok: true, target: { kind: "scenario", feature: hits[0]!.feature, scenario: hits[0]!.scenario } };
    }
    case "outlineRow": {
      const found = findScenarios(
        domains,
        target.feature.filePath,
        target.scenario.line,
        target.scenario.name,
        target.feature.name,
      );
      const hits = distinctScenarios(found);
      if (hits.length !== 1) {
        return { ok: false, reason: hits.length === 0 ? "target-missing" : "target-ambiguous" };
      }
      const equivalents = found.filter((hit) => identicalScenario(hit, hits[0]!));
      const example = equivalents
        .map((hit) => (hit.scenario.examples ?? []).find((row) => sameExample(row, target.example)))
        .find((row) => row !== undefined);
      if (!example) {
        return { ok: false, reason: "target-missing" };
      }
      const owner = equivalents.find((hit) =>
        (hit.scenario.examples ?? []).some((row) => sameExample(row, target.example)),
      )!;
      return {
        ok: true,
        target: { kind: "outlineRow", feature: owner.feature, scenario: owner.scenario, example },
      };
    }
    case "feature": {
      const hits = distinctFeatures(findFeatures(domains, target.feature.filePath, target.feature.name));
      if (hits.length === 0) {
        return { ok: false, reason: "target-missing" };
      }
      if (hits.length > 1) {
        return { ok: false, reason: "target-ambiguous" };
      }
      return { ok: true, target: { kind: "feature", feature: hits[0]! } };
    }
    case "domain": {
      const hits = domains.filter((group) => group.name === target.group.name);
      if (hits.length === 0) {
        return { ok: false, reason: "target-missing" };
      }
      if (hits.length > 1) {
        return { ok: false, reason: "target-ambiguous" };
      }
      return { ok: true, target: { kind: "domain", group: hits[0]! } };
    }
    case "tag": {
      const hits = groupByTag(domains).filter((group) => tagsMatch(group.tag, target.tag));
      if (hits.length === 0) {
        return { ok: false, reason: "target-missing" };
      }
      if (hits.length > 1) {
        return { ok: false, reason: "target-ambiguous" };
      }
      return { ok: true, target: { kind: "tag", tag: target.tag } };
    }
  }
}

function distinctScenarios(
  hits: Array<{ feature: FeatureInfo; scenario: ScenarioInfo }>,
): Array<{ feature: FeatureInfo; scenario: ScenarioInfo }> {
  const distinct: Array<{ feature: FeatureInfo; scenario: ScenarioInfo }> = [];
  for (const hit of hits) {
    if (!distinct.some((item) => identicalScenario(item, hit))) {
      distinct.push(hit);
    }
  }
  return distinct;
}

function identicalScenario(
  left: { feature: FeatureInfo; scenario: ScenarioInfo },
  right: { feature: FeatureInfo; scenario: ScenarioInfo },
): boolean {
  return (
    left.feature.name === right.feature.name &&
    normalizeFeaturePath(left.feature.filePath) === normalizeFeaturePath(right.feature.filePath) &&
    left.scenario.line === right.scenario.line &&
    left.scenario.name === right.scenario.name
  );
}

function distinctFeatures(hits: FeatureInfo[]): FeatureInfo[] {
  const distinct: FeatureInfo[] = [];
  for (const feature of hits) {
    const pathKey = normalizeFeaturePath(feature.filePath);
    if (!distinct.some((item) => item.name === feature.name && normalizeFeaturePath(item.filePath) === pathKey)) {
      distinct.push(feature);
    }
  }
  return distinct;
}

function findScenarios(
  domains: DomainGroup[],
  filePath: string,
  line: number,
  name: string,
  featureName?: string,
): Array<{ feature: FeatureInfo; scenario: ScenarioInfo }> {
  const want = normalizeFeaturePath(filePath);
  const hits: Array<{ feature: FeatureInfo; scenario: ScenarioInfo }> = [];
  for (const domain of domains) {
    for (const feature of domain.features) {
      if (featureName !== undefined && feature.name !== featureName) {
        continue;
      }
      if (normalizeFeaturePath(feature.filePath) !== want) {
        continue;
      }
      for (const scenario of feature.scenarios) {
        if (scenario.line === line && scenario.name === name) {
          hits.push({ feature, scenario });
        }
      }
    }
  }
  return hits;
}

function findFeatures(domains: DomainGroup[], filePath: string, name: string): FeatureInfo[] {
  const want = normalizeFeaturePath(filePath);
  const hits: FeatureInfo[] = [];
  for (const domain of domains) {
    for (const feature of domain.features) {
      if (feature.name === name && normalizeFeaturePath(feature.filePath) === want) {
        hits.push(feature);
      }
    }
  }
  return hits;
}

function sameExample(row: OutlineExample, stored: OutlineExample): boolean {
  return row.rowIndex === stored.rowIndex && sameList(row.headers, stored.headers) && sameList(row.values, stored.values);
}

function sameList(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function normalizeFeaturePath(filePath: string): string {
  return path.normalize(filePath.replace(/\\/g, path.sep));
}

function sameMapping(left: FilterMappingConfig, right: FilterMappingConfig): boolean {
  return (
    left.featureClassSuffix === right.featureClassSuffix &&
    left.tagTraitName === right.tagTraitName &&
    left.outlineRowFilter === right.outlineRowFilter
  );
}

