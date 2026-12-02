import * as path from "path";
import { DomainGroup, FeatureInfo, ScenarioInfo } from "../gherkin/model";
import { buildFilter, featureClassName } from "./filterBuilder";
import { RunTarget } from "./runTarget";
import { DEFAULT_FILTER_MAPPING, FilterMappingConfig } from "./filterMapping";
import { toReqnrollIdentifier, toReqnrollIdentifierPart } from "./reqnrollIdentifier";
import { ProjectSelectionFacts } from "./selectionFacts";

export type SelectionPrecision = "specific" | "approximate" | "unknown" | "unfiltered";

export type ApproximationReason =
  | "unsafe-text"
  | "namespace-unknown"
  | "class-rule-insufficient"
  | "ambiguous-source"
  | "mtp-unobserved"
  | "composite"
  | "generator-unverified"
  | "config-identity"
  | "config-unknown"
  | "config-invalid"
  | "config-case-collision"
  | "identity-collision"
  | "row-unmodified";

export interface SelectionStrategy {
  precision: SelectionPrecision;
  /** Present only when `precision` is `approximate`. */
  reason?: ApproximationReason;
  scope: "known" | "all" | "unknown";
  runner: "vstest" | "mtp";
  /** Clause stored for VSTest `--filter` and for history. Absent when nothing is filtered. */
  vstestFilter?: string;
  /**
   * `resolved` arguments bypass the legacy MTP translator.
   * `legacy` lets that translator read `vstestFilter`.
   */
  mtp: { mode: "resolved"; args: string[] } | { mode: "legacy" };
}

export interface ResolveSelectionInput {
  rawFilter?: string;
  targets: RunTarget[];
  domains: DomainGroup[];
  mapping?: FilterMappingConfig;
  runner: "vstest" | "mtp";
  facts: ProjectSelectionFacts;
  /** Directory that contains the csproj. Namespace segments are relative to it. */
  projectDir: string;
}

interface Clause {
  precision: "specific" | "approximate";
  reason?: ApproximationReason;
  specific?: string;
  legacy: string;
  mtpArgs?: string[];
}

const SEGMENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * One pure strategy for this invocation. It does not start a process, list
 * tests, or remember the choice.
 */
export function resolveInvocationSelection(input: ResolveSelectionInput): SelectionStrategy {
  const runner = input.runner;
  const raw = input.rawFilter?.trim();
  if (raw) {
    return { precision: "unknown", scope: "unknown", runner, vstestFilter: raw, mtp: { mode: "legacy" } };
  }
  if (input.targets.length === 0 || input.targets.some((target) => target.kind === "all")) {
    return { precision: "unfiltered", scope: "all", runner, mtp: { mode: "legacy" } };
  }
  const mapping = input.mapping ?? DEFAULT_FILTER_MAPPING;
  const features = featuresInModel(input.domains, input.targets);
  const clauses: Clause[] = [];
  for (const target of input.targets) {
    const clause = clauseForTarget(target, {
      mapping,
      runner,
      facts: input.facts,
      projectDir: input.projectDir,
      features,
    });
    if (clause) {
      clauses.push(clause);
    }
  }
  if (clauses.length === 0) {
    return { precision: "unfiltered", scope: "all", runner, mtp: { mode: "legacy" } };
  }
  return combineClauses(clauses, runner);
}

/** The new warning applies to an approximate choice. An unchanged outline row does not raise it by itself. */
export function shouldWarnApproximateSelection(strategy: SelectionStrategy): boolean {
  return strategy.precision === "approximate" && strategy.reason !== "row-unmodified";
}

interface ClauseContext {
  mapping: FilterMappingConfig;
  runner: "vstest" | "mtp";
  facts: ProjectSelectionFacts;
  projectDir: string;
  features: FeatureInfo[];
}

function clauseForTarget(target: RunTarget, ctx: ClauseContext): Clause | undefined {
  if (target.kind === "all") {
    return undefined;
  }
  if (target.kind === "domain") {
    const parts = target.group.features
      .map((feature) => featureClause(feature, ctx, false))
      .filter((part): part is Clause => part !== undefined);
    return parts.length > 0 ? flatten(parts, ctx.runner) : undefined;
  }
  const legacy = buildFilter(target, ctx.mapping);
  if (!legacy) {
    return undefined;
  }
  if (target.kind === "outlineRow") {
    return { precision: "approximate", reason: "row-unmodified", legacy };
  }
  if (target.kind === "tag") {
    return tagClause(target.tag, legacy, ctx);
  }
  if (target.kind === "feature") {
    return featureClause(target.feature, ctx, !!target.ambiguousSource) ?? { precision: "approximate", reason: "generator-unverified", legacy };
  }
  return (
    scenarioClause(target.feature, target.scenario, legacy, ctx, !!target.ambiguousSource) ?? {
      precision: "approximate",
      reason: "generator-unverified",
      legacy,
    }
  );
}

function tagClause(tag: string, legacy: string, ctx: ClauseContext): Clause {
  if (!traitSafe(tag, ctx.runner) || !specificPreconditions(ctx.facts)) {
    return { precision: "approximate", reason: specificPreconditions(ctx.facts) ? "unsafe-text" : preconditionBlock(ctx.facts), legacy };
  }
  if (ctx.runner === "mtp" && ctx.mapping.tagTraitName !== "Category") {
    return { precision: "approximate", reason: "mtp-unobserved", legacy };
  }
  return {
    precision: "specific",
    specific: legacy,
    legacy,
    mtpArgs: ["--filter-trait", `${ctx.mapping.tagTraitName}=${tag}`],
  };
}

function featureClause(feature: FeatureInfo, ctx: ClauseContext, ambiguousSource: boolean): Clause | undefined {
  const legacy = `FullyQualifiedName~${featureClassName(feature.name, ctx.mapping)}`;
  if (ambiguousSource) {
    return { precision: "approximate", reason: "ambiguous-source", legacy };
  }
  if (!specificPreconditions(ctx.facts)) {
    return { precision: "approximate", reason: preconditionBlock(ctx.facts), legacy };
  }
  if (titleIsUnique(feature, ctx.features) && !foldCollides(feature, ctx.features)) {
    if (!traitSafe(feature.name, ctx.runner)) {
      return { precision: "approximate", reason: "unsafe-text", legacy };
    }
    const specific = `FeatureTitle=${escapeTrait(feature.name)}`;
    return {
      precision: "specific",
      specific,
      legacy,
      mtpArgs: ["--filter-trait", `FeatureTitle=${feature.name}`],
    };
  }
  return classBackedClause(feature, undefined, legacy, ctx);
}

function scenarioClause(
  feature: FeatureInfo,
  scenario: ScenarioInfo,
  legacy: string,
  ctx: ClauseContext,
  ambiguousSource: boolean,
): Clause | undefined {
  if (ambiguousSource) {
    return { precision: "approximate", reason: "ambiguous-source", legacy };
  }
  if (!specificPreconditions(ctx.facts)) {
    return { precision: "approximate", reason: preconditionBlock(ctx.facts), legacy };
  }
  if (scenarioTitleCollides(feature, scenario)) {
    return { precision: "approximate", reason: "identity-collision", legacy };
  }
  const featureUnique = titleIsUnique(feature, ctx.features) && !foldCollides(feature, ctx.features);
  if (featureUnique || ctx.runner === "mtp") {
    if (ctx.runner === "mtp") {
      return { precision: "approximate", reason: "mtp-unobserved", legacy };
    }
    if (traitSafe(feature.name, "vstest") && traitSafe(scenario.name, "vstest")) {
      return {
        precision: "specific",
        specific: `(FeatureTitle=${escapeTrait(feature.name)}&Description=${escapeTrait(scenario.name)})`,
        legacy,
      };
    }
    return { precision: "approximate", reason: "unsafe-text", legacy };
  }
  return classBackedClause(feature, scenario, legacy, ctx);
}

function classBackedClause(
  feature: FeatureInfo,
  scenario: ScenarioInfo | undefined,
  legacy: string,
  ctx: ClauseContext,
): Clause {
  if (!traitSafe(feature.name, "vstest") || (scenario && !traitSafe(scenario.name, "vstest"))) {
    return { precision: "approximate", reason: "unsafe-text", legacy };
  }
  const className = specificFeatureClass(feature.name, ctx.mapping.featureClassSuffix);
  const namespace = featureNamespace(feature, ctx);
  if (!className) {
    return { precision: "approximate", reason: "class-rule-insufficient", legacy };
  }
  if (!namespace) {
    return { precision: "approximate", reason: "namespace-unknown", legacy };
  }
  if (classCollides(feature, className, namespace, ctx)) {
    return { precision: "approximate", reason: "identity-collision", legacy };
  }
  if (!scenario) {
    const specific = `FullyQualifiedName~${namespace}.${className}.`;
    return {
      precision: "specific",
      specific,
      legacy,
      mtpArgs: ["--filter-class", `${namespace}.${className}`],
    };
  }
  const method = specificMethod(scenario.name);
  if (!method) {
    return { precision: "approximate", reason: "class-rule-insufficient", legacy };
  }
  if (methodCollides(feature, scenario, className, namespace, method, ctx)) {
    return { precision: "approximate", reason: "identity-collision", legacy };
  }
  return {
    precision: "specific",
    specific: `FullyQualifiedName=${namespace}.${className}.${method}`,
    legacy,
  };
}

function combineClauses(clauses: Clause[], runner: "vstest" | "mtp"): SelectionStrategy {
  const flat = clauses;
  const allSpecific = flat.every((clause) => clause.precision === "specific");
  if (runner === "mtp") {
    if (flat.length === 1 && flat[0].precision === "specific" && flat[0].mtpArgs) {
      return {
        precision: "specific",
        scope: "known",
        runner,
        vstestFilter: flat[0].specific,
        mtp: { mode: "resolved", args: flat[0].mtpArgs },
      };
    }
    const reason = allSpecific ? "composite" : approximateReason(flat);
    return {
      precision: "approximate",
      reason,
      scope: "known",
      runner,
      vstestFilter: joinClauses(flat.map((clause) => clause.legacy)),
      mtp: { mode: "legacy" },
    };
  }
  const rendered = flat.map((clause) =>
    parenthesize(clause.precision === "specific" && clause.specific ? clause.specific : clause.legacy),
  );
  if (allSpecific) {
    return {
      precision: "specific",
      scope: "known",
      runner,
      vstestFilter: joinClauses(rendered),
      mtp: { mode: "legacy" },
    };
  }
  return {
    precision: "approximate",
    reason: approximateReason(flat),
    scope: "known",
    runner,
    vstestFilter: joinClauses(rendered),
    mtp: { mode: "legacy" },
  };
}

/** OR the parts. Used when a domain target is itself one part of a larger selection. */
function flatten(parts: Clause[], runner: "vstest" | "mtp"): Clause {
  const strategy = combineClauses(parts, runner);
  const rendered = strategy.vstestFilter ?? "";
  return {
    precision: strategy.precision === "specific" ? "specific" : "approximate",
    reason: strategy.reason,
    specific: strategy.precision === "specific" ? rendered : undefined,
    legacy: rendered,
    mtpArgs: strategy.mtp.mode === "resolved" ? strategy.mtp.args : undefined,
  };
}

function approximateReason(clauses: Clause[]): ApproximationReason {
  const reasons = [...new Set(clauses.filter((clause) => clause.precision === "approximate").map((clause) => clause.reason ?? "composite"))];
  return reasons.length === 1 ? reasons[0] : "composite";
}

function joinClauses(clauses: string[]): string | undefined {
  const unique: string[] = [];
  for (const clause of clauses) {
    if (clause && !unique.includes(clause)) {
      unique.push(clause);
    }
  }
  return unique.length > 0 ? unique.join("|") : undefined;
}

function parenthesize(clause: string): string {
  if (clause.startsWith("(") && clause.endsWith(")") && !/[|]/.test(clause.slice(1, -1))) {
    return clause;
  }
  if (/[|&]/.test(clause)) {
    return `(${clause})`;
  }
  return clause;
}

function specificPreconditions(facts: ProjectSelectionFacts): boolean {
  return facts.generatorHint === "reqnroll" && facts.config.admission === "admitted";
}

function preconditionBlock(facts: ProjectSelectionFacts): ApproximationReason {
  if (facts.generatorHint !== "reqnroll") {
    return "generator-unverified";
  }
  if (facts.config.causes.includes("case-collision")) {
    return "config-case-collision";
  }
  if (facts.config.causes.includes("invalid") || facts.config.admission === "invalid") {
    return "config-invalid";
  }
  if (facts.config.causes.includes("identity") || facts.config.admission === "restricted") {
    return "config-identity";
  }
  return "config-unknown";
}

function featuresInModel(domains: DomainGroup[], targets: RunTarget[]): FeatureInfo[] {
  const fromDomains = domains.flatMap((domain) => domain.features);
  if (fromDomains.length > 0) {
    return fromDomains;
  }
  const fromTargets: FeatureInfo[] = [];
  for (const target of targets) {
    if (target.kind === "feature" || target.kind === "scenario" || target.kind === "outlineRow") {
      fromTargets.push(target.feature);
    } else if (target.kind === "domain") {
      fromTargets.push(...target.group.features);
    }
  }
  return fromTargets;
}

function titleKey(title: string): string {
  return title.trim().normalize("NFC").toLocaleLowerCase("en-US");
}

function foldTitle(title: string): string {
  return title
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("en-US")
    .replace(/[^a-z0-9]+/gi, "");
}

function titleIsUnique(feature: FeatureInfo, features: readonly FeatureInfo[]): boolean {
  const key = titleKey(feature.name);
  return features.filter((item) => titleKey(item.name) === key).length === 1;
}

function foldCollides(feature: FeatureInfo, features: readonly FeatureInfo[]): boolean {
  const fold = foldTitle(feature.name);
  return features.some((item) => item.filePath !== feature.filePath && foldTitle(item.name) === fold);
}

function scenarioTitleCollides(feature: FeatureInfo, scenario: ScenarioInfo): boolean {
  const key = titleKey(scenario.name);
  return feature.scenarios.filter((item) => titleKey(item.name) === key).length > 1;
}

export function specificFeatureClass(title: string, suffix: string): string | undefined {
  if (suffix !== "Feature" || !identifierSafe(title)) {
    return undefined;
  }
  const stem = toReqnrollIdentifierPart(title);
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(stem) || toReqnrollIdentifier(title) !== stem) {
    return undefined;
  }
  return `${stem}${suffix}`;
}

function specificMethod(title: string): string | undefined {
  if (!identifierSafe(title)) {
    return undefined;
  }
  const stem = toReqnrollIdentifierPart(title);
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(stem) || toReqnrollIdentifier(title) !== stem) {
    return undefined;
  }
  return stem;
}

function identifierSafe(title: string): boolean {
  for (let i = 0; i < title.length; i++) {
    if (title.charCodeAt(i) > 0x7f) {
      return false;
    }
  }
  return !/[&|()"'\\]/.test(title);
}

function traitSafe(value: string, runner: "vstest" | "mtp"): boolean {
  if (!value.trim() || value.startsWith("-") || /[&|()]/.test(value)) {
    return false;
  }
  if (runner === "mtp") {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
  }
  return true;
}

function escapeTrait(value: string): string {
  return value.replace(/%/g, "%25").replace(/"/g, "%22");
}

export function featureNamespace(
  feature: FeatureInfo,
  ctx: Pick<ClauseContext, "facts" | "projectDir">,
): string | undefined {
  const root = ctx.facts.rootNamespace;
  if (!root) {
    return undefined;
  }
  const relative = path.relative(ctx.projectDir, path.dirname(feature.filePath));
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    return undefined;
  }
  const segments = relative.split(/[/\\]/).filter(Boolean);
  if (segments.some((segment) => !SEGMENT.test(segment))) {
    return undefined;
  }
  return [root, ...segments].join(".");
}

function classCollides(
  feature: FeatureInfo,
  className: string,
  namespace: string,
  ctx: ClauseContext,
): boolean {
  return ctx.features.some((other) => {
    if (other.filePath === feature.filePath) {
      return false;
    }
    const otherClass = specificFeatureClass(other.name, ctx.mapping.featureClassSuffix);
    const otherNamespace = featureNamespace(other, ctx);
    return otherClass === className && otherNamespace === namespace;
  });
}

function methodCollides(
  feature: FeatureInfo,
  scenario: ScenarioInfo,
  className: string,
  namespace: string,
  method: string,
  ctx: ClauseContext,
): boolean {
  for (const otherFeature of ctx.features) {
    const otherClass = specificFeatureClass(otherFeature.name, ctx.mapping.featureClassSuffix);
    const otherNamespace = featureNamespace(otherFeature, ctx);
    if (otherClass !== className || otherNamespace !== namespace) {
      continue;
    }
    for (const other of otherFeature.scenarios) {
      if (otherFeature.filePath === feature.filePath && other.line === scenario.line && other.name === scenario.name) {
        continue;
      }
      if (specificMethod(other.name) === method) {
        return true;
      }
    }
  }
  return false;
}
