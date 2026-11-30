import * as path from "path";
import { tagsMatch, groupByTag } from "../gherkin/groupByTag";
import { DomainGroup, FeatureInfo, OutlineExample, ScenarioInfo } from "../gherkin/model";
import { effectiveScenarioTags } from "../gherkin/tags";
import { trace } from "../observability/lifecycleTrace";
import { attributeMatchedLeaves, leavesMatchedByName } from "../results/resultAttribution";
import {
  findOutlineExampleMatchInFeature,
  matchesScenarioInFeature,
} from "../results/scenarioMatch";
import { FilterMappingConfig } from "./filterMapping";
import { appendMtpFilterArgs } from "./mtpFilter";
import { outlineRowKey, scenarioKey } from "./runScope";
import { RunTarget } from "./runTarget";
import { DotnetTestRunner } from "./testRunner";
import { RunHistoryEntry } from "../results/runHistory";
import { UnifiedSummary } from "../results/resultLoader";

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
  return { action: "replace", slot: slotFromAccepted(input, input.summary) };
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

type FailureRecovery =
  | { status: "target"; target: RunTarget }
  | { status: "missing" }
  | { status: "ambiguous" }
  | { status: "outline-unknown" };

/**
 * Recover a failed result inside the invocation that produced it.
 * `kind: "all"` searches the snapshot that ran. A feature, domain, or tag
 * searches only its members. An outline row stays a row. A scenario match
 * that cannot name one Examples row is not promoted to the whole scenario.
 */
function recoverFailureTarget(
  targets: RunTarget[],
  testName: string,
  domains: DomainGroup[],
  mapping: FilterMappingConfig,
): FailureRecovery {
  const searchable = searchDomains(targets, domains);
  const leaves = leavesMatchedByName(searchable, testName, mapping);
  const decision = attributeMatchedLeaves(testName, leaves, mapping);
  if (decision.writeKeys.length === 1 && decision.withheldKeys.length === 0) {
    const target = targetFromKey(searchable, decision.writeKeys[0]!);
    return target ? { status: "target", target } : { status: "missing" };
  }
  if (decision.withheldKeys.length > 0 || decision.writeKeys.length > 1) {
    return { status: "ambiguous" };
  }
  if (outlineMatchedWithoutRow(searchable, testName, mapping)) {
    return { status: "outline-unknown" };
  }
  return { status: "missing" };
}

function searchDomains(targets: RunTarget[], domains: DomainGroup[]): DomainGroup[] {
  if (targets.length === 0 || targets.some((target) => target.kind === "all")) {
    return domains;
  }
  const byFeature = new Map<string, { feature: FeatureInfo; scenarios: Map<string, ScenarioInfo> }>();
  for (const item of scenariosInScope(targets, domains)) {
    const feature = featureInDomains(domains, item.feature);
    const featureId = `${normalizeFeaturePath(feature.filePath)}:${feature.name}`;
    let bucket = byFeature.get(featureId);
    if (!bucket) {
      bucket = { feature: { ...feature, scenarios: [] }, scenarios: new Map() };
      byFeature.set(featureId, bucket);
    }
    const scenario = scenarioOnFeature(feature, item.scenario);
    const narrowed = item.onlyRow ? scenarioWithRow(scenario, item.onlyRow) : scenario;
    if (!narrowed) {
      continue;
    }
    const scenarioId = `${narrowed.line}:${narrowed.name}`;
    const existing = bucket.scenarios.get(scenarioId);
    if (!existing || !item.onlyRow) {
      bucket.scenarios.set(scenarioId, narrowed);
      continue;
    }
    bucket.scenarios.set(scenarioId, mergeExample(existing, narrowed));
  }
  return [
    {
      name: "invocation",
      features: [...byFeature.values()].map((bucket) => ({
        ...bucket.feature,
        scenarios: [...bucket.scenarios.values()],
      })),
    },
  ];
}

interface ScopedScenario {
  feature: FeatureInfo;
  scenario: ScenarioInfo;
  onlyRow?: OutlineExample;
}

function scenariosInScope(targets: RunTarget[], domains: DomainGroup[]): ScopedScenario[] {
  const scoped: ScopedScenario[] = [];
  for (const target of targets) {
    if (target.kind === "domain") {
      for (const feature of target.group.features) {
        const current = featureInDomains(domains, feature);
        for (const scenario of current.scenarios) {
          scoped.push({ feature: current, scenario });
        }
      }
    } else if (target.kind === "feature") {
      const feature = featureInDomains(domains, target.feature);
      for (const scenario of feature.scenarios) {
        scoped.push({ feature, scenario });
      }
    } else if (target.kind === "scenario") {
      const feature = featureInDomains(domains, target.feature);
      scoped.push({ feature, scenario: scenarioOnFeature(feature, target.scenario) });
    } else if (target.kind === "outlineRow") {
      const feature = featureInDomains(domains, target.feature);
      scoped.push({
        feature,
        scenario: scenarioOnFeature(feature, target.scenario),
        onlyRow: target.example,
      });
    } else if (target.kind === "tag") {
      for (const domain of domains) {
        for (const feature of domain.features) {
          for (const scenario of feature.scenarios) {
            if (effectiveScenarioTags(feature, scenario).some((tag) => tagsMatch(tag, target.tag))) {
              scoped.push({ feature, scenario });
            }
          }
        }
      }
    }
  }
  return scoped;
}

function featureInDomains(domains: DomainGroup[], feature: FeatureInfo): FeatureInfo {
  const wanted = normalizeFeaturePath(feature.filePath);
  for (const domain of domains) {
    const found = domain.features.find(
      (item) => normalizeFeaturePath(item.filePath) === wanted && item.name === feature.name,
    );
    if (found) {
      return found;
    }
  }
  return feature;
}

function scenarioOnFeature(feature: FeatureInfo, scenario: ScenarioInfo): ScenarioInfo {
  return (
    feature.scenarios.find((item) => item.line === scenario.line && item.name === scenario.name) ??
    scenario
  );
}

function scenarioWithRow(scenario: ScenarioInfo, row: OutlineExample): ScenarioInfo | undefined {
  const example = (scenario.examples ?? []).find((item) => sameExample(item, row));
  if (!example) {
    return undefined;
  }
  return { ...scenario, isOutline: true, examples: [example] };
}

function mergeExample(existing: ScenarioInfo, incoming: ScenarioInfo): ScenarioInfo {
  const examples = [...(existing.examples ?? [])];
  for (const row of incoming.examples ?? []) {
    if (!examples.some((item) => sameExample(item, row))) {
      examples.push(row);
    }
  }
  return { ...existing, isOutline: true, examples };
}

function targetFromKey(domains: DomainGroup[], key: string): RunTarget | undefined {
  for (const domain of domains) {
    for (const feature of domain.features) {
      for (const scenario of feature.scenarios) {
        if (scenario.examples && scenario.examples.length > 0) {
          for (const example of scenario.examples) {
            if (outlineRowKey(feature, scenario, example.rowIndex) === key) {
              return { kind: "outlineRow", feature, scenario, example };
            }
          }
          continue;
        }
        if (scenarioKey(feature, scenario) === key) {
          return { kind: "scenario", feature, scenario };
        }
      }
    }
  }
  return undefined;
}

function outlineMatchedWithoutRow(
  domains: DomainGroup[],
  testName: string,
  mapping: FilterMappingConfig,
): boolean {
  for (const domain of domains) {
    for (const feature of domain.features) {
      for (const scenario of feature.scenarios) {
        const examples = scenario.examples ?? [];
        if (!scenario.isOutline && examples.length === 0) {
          continue;
        }
        if (!matchesScenarioInFeature(testName, feature, scenario, mapping)) {
          continue;
        }
        if (!findOutlineExampleMatchInFeature(testName, feature, scenario, examples, mapping)) {
          return true;
        }
      }
    }
  }
  return false;
}

function slotFromAccepted(input: RerunFinishInput, summary: UnifiedSummary): RerunSlot {
  if (!resultsAreConsistent(summary)) {
    return { status: "blocked", reason: "incomplete-results" };
  }
  const failedRows = summary.results.filter((row) => row.outcome === "failed");
  if (failedRows.length === 0) {
    return { status: "empty" };
  }
  const projectKey = presentKey(input.projectKey);
  if (!projectKey) {
    return { status: "blocked", reason: "project-missing" };
  }
  const matched: RunTarget[] = [];
  let missed = 0;
  let ambiguous = 0;
  let unpinned = 0;
  for (const row of failedRows) {
    const recovered = recoverFailureTarget(input.targets, row.testName, input.domains, input.mapping);
    if (recovered.status === "target") {
      matched.push(recovered.target);
    } else if (recovered.status === "ambiguous") {
      ambiguous += 1;
    } else if (recovered.status === "outline-unknown") {
      unpinned += 1;
    } else {
      missed += 1;
    }
  }
  if (ambiguous > 0) {
    return { status: "blocked", reason: "target-ambiguous" };
  }
  if (unpinned > 0 && matched.length === 0 && missed === 0) {
    return { status: "blocked", reason: "outline-unknown" };
  }
  if (unpinned > 0 || (missed > 0 && matched.length > 0)) {
    return { status: "blocked", reason: "partial-attribution" };
  }
  if (missed === 0) {
    return {
      status: "ready",
      record: { kind: "intent", projectKey, targets: dedupeTargets(matched) },
    };
  }
  const opaque = opaqueRecord(input, summary, projectKey);
  if (opaque.kind === "ready") {
    return { status: "ready", record: opaque.record };
  }
  return { status: "blocked", reason: opaque.reason };
}

function opaqueRecord(
  input: RerunFinishInput,
  summary: UnifiedSummary,
  projectKey: string,
): { kind: "ready"; record: StoredRerun } | { kind: "blocked"; reason: RerunUnavailableReason } {
  const raw = input.rawFilter?.trim() ?? "";
  const executed = input.executedFilter?.trim() ?? "";
  if (!raw) {
    return {
      kind: "blocked",
      reason: input.rawFilter !== undefined ? "empty-filter" : "no-stored-filter",
    };
  }
  if (!executed || executed !== raw) {
    return { kind: "blocked", reason: "no-stored-filter" };
  }
  if (!everyRecordedResultFailed(summary)) {
    return { kind: "blocked", reason: "incomplete-results" };
  }
  if (input.mtpMode === "resolved" || !opaqueReplayCompatible(executed, input.runner)) {
    return { kind: "blocked", reason: "mtp-incompatible" };
  }
  return {
    kind: "ready",
    record: {
      kind: "opaque",
      projectKey,
      runner: input.runner,
      mapping: copyMapping(input.mapping),
      filter: executed,
    },
  };
}

function everyRecordedResultFailed(summary: UnifiedSummary): boolean {
  if (summary.results.length === 0 || summary.failed < 1) {
    return false;
  }
  if (summary.passed !== 0 || summary.skipped !== 0 || summary.failed !== summary.total) {
    return false;
  }
  return summary.results.every((row) => row.outcome === "failed");
}

function resultsAreConsistent(summary: UnifiedSummary): boolean {
  if (summary.results.length !== summary.total) {
    return false;
  }
  if (summary.passed + summary.failed + summary.skipped !== summary.total) {
    return false;
  }
  const counted = { passed: 0, failed: 0, skipped: 0 };
  for (const row of summary.results) {
    if (row.outcome === "unknown") {
      return false;
    }
    if (row.outcome !== "passed" && row.outcome !== "failed" && row.outcome !== "skipped") {
      return false;
    }
    counted[row.outcome] += 1;
  }
  return (
    counted.passed === summary.passed &&
    counted.failed === summary.failed &&
    counted.skipped === summary.skipped
  );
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

function copyMapping(mapping: FilterMappingConfig): FilterMappingConfig {
  return {
    featureClassSuffix: mapping.featureClassSuffix,
    tagTraitName: mapping.tagTraitName,
    outlineRowFilter: mapping.outlineRowFilter,
  };
}

function dedupeTargets(targets: RunTarget[]): RunTarget[] {
  const seen = new Set<string>();
  const unique: RunTarget[] = [];
  for (const target of targets) {
    const key = targetKey(target);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(target);
  }
  return unique;
}

function targetKey(target: RunTarget): string {
  switch (target.kind) {
    case "all":
      return "all";
    case "domain":
      return `domain:${target.group.name}`;
    case "feature":
      return `feature:${normalizeFeaturePath(target.feature.filePath)}:${target.feature.name}`;
    case "scenario":
      return `scenario:${normalizeFeaturePath(target.feature.filePath)}:${target.feature.name}:${target.scenario.line}:${target.scenario.name}`;
    case "outlineRow":
      return `row:${normalizeFeaturePath(target.feature.filePath)}:${target.feature.name}:${target.scenario.line}:${target.scenario.name}:${target.example.rowIndex}:${target.example.headers.join("\0")}:${target.example.values.join("\0")}`;
    case "tag":
      return `tag:${target.tag.toLowerCase()}`;
  }
}
