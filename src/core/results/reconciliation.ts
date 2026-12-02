import { businessTheoryParams, parseTheoryDisplayName, theoryCandidateFromTestName } from "../runner/theoryDisplayName";
import { blockedFeaturePaths, correlateGenerated, type GeneratedEvidence } from "./generatedIdentity";
import { toReqnrollParamName } from "../runner/filterMapping";
import { ProjectSelectionFacts } from "../runner/selectionFacts";
import { ScenarioRunRecord } from "./runHistory";
import { FrozenLeaf } from "./frozenCatalog";
import { SourceReview } from "./rowIdentity";
import { TestOutcome, TestResult } from "./trxParser";

export type AttributionGrade =
  | "demonstrated"
  | "located"
  | "probable"
  | "ambiguous"
  | "insufficient"
  | "unattributed"
  | "none";

/** `unresolved` is evidence whose relation to the requested set cannot be decided. */
export type ScopeRelation = "in-scope" | "not-observed" | "unexpected" | "outside-catalog" | "scope-unknown" | "unresolved";

export type SetIntegrity = "complete" | "incomplete" | "not-verifiable";

export type EvidenceState = "accepted-trx" | "accepted-cucumber" | "partial-live" | "rejected";

export type ReconciliationReason =
  | "join-contradictory"
  | "assembly-outside-project"
  | "assembly-contradictory"
  | "join-missing"
  | "custom-generator-config"
  | "config-identity"
  | "config-unknown"
  | "config-invalid"
  | "config-case-collision"
  | "generator-unverified"
  | "namespace-unknown"
  | "framework-indeterminate"
  | "row-unseparated"
  | "generated-contradictory"
  | "generated-uninterpretable"
  | "display-only"
  | "multiplicity"
  | "cucumber-without-row"
  | "relation-unknown";

export interface ReconciliationItem {
  attribution: AttributionGrade;
  scope: ScopeRelation;
  reason?: ReconciliationReason;
  key?: string;
  featurePath?: string;
  scenarioLine?: number;
  scenarioName?: string;
  rowIndex?: number;
  rowFingerprint?: string;
  outcome?: TestOutcome;
  durationMs?: number;
  errorMessage?: string;
  displayName?: string;
  /** Runner test id from the TRX. Never the runner execution id. */
  runnerTestId?: string;
}

export interface ReconciliationCounts {
  passed: number;
  failed: number;
  skipped: number;
  total: number;
}

export interface ReconciliationReport {
  version: 1;
  evidence: EvidenceState;
  integrity: SetIntegrity;
  scope: "known" | "unknown";
  canceled: boolean;
  sourceReview: SourceReview;
  sourceRevision?: string;
  counts: ReconciliationCounts;
  items: ReconciliationItem[];
}

export interface ReconcileInput {
  evidence: EvidenceState;
  canceled: boolean;
  scope: "known" | "unknown";
  /** Ignored when scope is unknown. `"all"` means every frozen leaf. */
  expectedKeys: ReadonlySet<string> | "all";
  catalog: readonly FrozenLeaf[];
  results: readonly TestResult[];
  facts: ProjectSelectionFacts;
  sourceReview: SourceReview;
  sourceRevision?: string;
  counts: ReconciliationCounts;
  /** Sibling generated files read for this accepted run. Omitted means they were not consulted. */
  generated?: GeneratedEvidence;
}

interface CatalogIndex {
  byMethod: Map<string, FrozenLeaf[]>;
  byClass: Map<string, FrozenLeaf[]>;
  byTitle: Map<string, FrozenLeaf[]>;
  hasFullClass: boolean;
}

/**
 * One pure reconciliation of an accepted observation against a frozen catalog.
 * Pickle indexes are not read. Display names do not demonstrate a row.
 */
export function reconcile(input: ReconcileInput): ReconciliationReport {
  if (input.evidence === "partial-live" || input.evidence === "rejected") {
    return finish(input, []);
  }
  const index = buildIndex(input.catalog);
  const items: ReconciliationItem[] = [];
  const claimed = new Map<string, ReconciliationItem[]>();
  for (const result of input.results) {
    const bound = bindResult(result, input, index);
    items.push(bound.item);
    for (const key of bound.covers) {
      const group = claimed.get(key) ?? [];
      group.push(bound.item);
      claimed.set(key, group);
    }
  }
  collapseSharedLeaves(claimed);
  if (input.scope === "known") {
    for (const key of expectedKeys(input)) {
      const holders = claimed.get(key) ?? [];
      const published = holders.some((item) => item.attribution === "demonstrated" && item.scope === "in-scope");
      if (published || holders.length > 0) {
        continue;
      }
      items.push(notObserved(input.catalog.find((leaf) => leaf.key === key), key));
    }
  }
  return finish(input, items);
}

export function demonstratedScenarios(report: ReconciliationReport): ScenarioRunRecord[] {
  return report.items
    .filter(
      (item): item is ReconciliationItem & { featurePath: string; scenarioName: string; scenarioLine: number; outcome: TestOutcome } =>
        item.attribution === "demonstrated" &&
        item.scope === "in-scope" &&
        typeof item.featurePath === "string" &&
        typeof item.scenarioName === "string" &&
        typeof item.scenarioLine === "number" &&
        item.outcome !== undefined,
    )
    .map((item) => ({
      featurePath: item.featurePath,
      scenarioLine: item.scenarioLine,
      scenarioName: item.scenarioName,
      outcome: item.outcome,
      ...(item.durationMs !== undefined ? { durationMs: item.durationMs } : {}),
      ...(item.errorMessage ? { errorMessage: item.errorMessage } : {}),
      ...(item.rowIndex !== undefined ? { rowIndex: item.rowIndex } : {}),
      ...(item.rowFingerprint ? { rowFingerprint: item.rowFingerprint } : {}),
    }));
}

/**
 * Verified projection requires a demonstrated in-scope row and an unchanged source review.
 * A later caller still has to check the current catalog before painting a stored row.
 */
export function verifiedItems(report: ReconciliationReport): ReconciliationItem[] {
  if (report.sourceReview !== "unchanged") {
    return [];
  }
  return report.items.filter(
    (item) => item.attribution === "demonstrated" && item.scope === "in-scope" && item.key && item.outcome,
  );
}

export function leafCompatible(item: Pick<ReconciliationItem, "key" | "rowIndex" | "rowFingerprint">, catalog: readonly FrozenLeaf[]): boolean {
  if (!item.key) {
    return false;
  }
  const leaf = catalog.find((candidate) => candidate.key === item.key);
  if (!leaf) {
    return false;
  }
  if (item.rowIndex !== undefined || leaf.rowIndex !== undefined) {
    return Boolean(item.rowFingerprint) && item.rowFingerprint === leaf.rowFingerprint;
  }
  return true;
}

export function sourceStillCompatible(storedRevision: string | undefined, currentRevision: string | undefined): boolean {
  if (!storedRevision || !currentRevision) {
    return false;
  }
  return storedRevision === currentRevision;
}

function finish(input: ReconcileInput, items: ReconciliationItem[]): ReconciliationReport {
  return {
    version: 1,
    evidence: input.evidence,
    integrity: integrityOf(input, items),
    scope: input.scope,
    canceled: input.canceled,
    sourceReview: input.sourceReview,
    ...(input.sourceRevision ? { sourceRevision: input.sourceRevision } : {}),
    counts: { ...input.counts },
    items,
  };
}

function integrityOf(input: ReconcileInput, items: readonly ReconciliationItem[]): SetIntegrity {
  if (input.evidence === "partial-live" || input.evidence === "rejected" || input.scope === "unknown") {
    return "not-verifiable";
  }
  if (input.sourceReview !== "unchanged") {
    return "not-verifiable";
  }
  const blocks = items.some((item) => !isQuiet(item));
  if (blocks) {
    return "incomplete";
  }
  const expected = expectedKeys(input);
  for (const key of expected) {
    const demonstrated = items.filter(
      (item) => item.key === key && item.attribution === "demonstrated" && item.scope === "in-scope",
    );
    if (demonstrated.length !== 1) {
      return "incomplete";
    }
  }
  return "complete";
}

/** Outside-catalog evidence does not contradict a selected leaf. Everything else does. */
function isQuiet(item: ReconciliationItem): boolean {
  if (item.scope === "outside-catalog") {
    return true;
  }
  return item.attribution === "demonstrated" && item.scope === "in-scope";
}

function expectedKeys(input: ReconcileInput): string[] {
  if (input.expectedKeys === "all") {
    return input.catalog.map((leaf) => leaf.key);
  }
  return [...input.expectedKeys];
}

function buildIndex(catalog: readonly FrozenLeaf[]): CatalogIndex {
  const byMethod = new Map<string, FrozenLeaf[]>();
  const byClass = new Map<string, FrozenLeaf[]>();
  const byTitle = new Map<string, FrozenLeaf[]>();
  let hasFullClass = false;
  for (const leaf of catalog) {
    push(byTitle, leaf.scenarioName, leaf);
    push(byTitle, `${leaf.featureName}.${leaf.scenarioName}`, leaf);
    if (!leaf.expectedFullClass) {
      continue;
    }
    hasFullClass = true;
    push(byClass, leaf.expectedFullClass, leaf);
    push(byMethod, methodKey(leaf.expectedFullClass, leaf.expectedMethod), leaf);
  }
  return { byMethod, byClass, byTitle, hasFullClass };
}

interface BoundResult {
  item: ReconciliationItem;
  covers: string[];
}

function bindResult(result: TestResult, input: ReconcileInput, index: CatalogIndex): BoundResult {
  const located = locateCucumber(result, input.catalog);
  if (located) {
    return located.kind === "leaf"
      ? coverLeaf(itemFromLeaf(result, located.leaf, "located", scopeForLeaf(located.leaf, input), located.reason))
      : cover(baseItem(result, "insufficient", scopeWithoutLeaf(input), located.reason));
  }
  if (result.joinIssue === "join-contradictory") {
    return cover(baseItem(result, "insufficient", scopeWithoutLeaf(input), "join-contradictory"));
  }
  const ownership = ownershipReason(result);
  if (ownership) {
    return cover(baseItem(result, "insufficient", scopeWithoutLeaf(input), ownership));
  }
  if (result.compiled && !result.joinIssue) {
    return bindCompiled(result, input, index);
  }
  return bindDisplay(result, input, index);
}

function bindCompiled(result: TestResult, input: ReconcileInput, index: CatalogIndex): BoundResult {
  const compiled = result.compiled!;
  const decision = correlateGenerated(result, input.catalog, input.generated);
  if (decision.kind === "leaf") {
    return coverLeaf(itemFromLeaf(result, decision.leaf, "demonstrated", scopeForLeaf(decision.leaf, input)));
  }
  if (decision.kind === "ambiguous") {
    return cover(baseItem(result, "ambiguous", scopeWithoutLeaf(input), decision.reason), decision.leaves);
  }
  if (decision.kind === "block") {
    return cover(baseItem(result, "insufficient", scopeWithoutLeaf(input), decision.reason));
  }
  if (decision.kind === "withhold") {
    return cover(baseItem(result, "unattributed", scopeWithoutLeaf(input), "relation-unknown"));
  }
  const fact = factReason(input.facts);
  const rawBucket = index.byMethod.get(methodKey(compiled.className, compiled.method)) ?? [];
  const blocked = blockedFeaturePaths(input.generated);
  const bucket = rawBucket.filter((leaf) => !blocked.has(leaf.featurePath));
  if (rawBucket.length > 0 && bucket.length === 0) {
    const reason = blocked.get(rawBucket[0]!.featurePath) ?? "generated-uninterpretable";
    return cover(baseItem(result, "insufficient", scopeWithoutLeaf(input), reason));
  }
  if (fact) {
    const separated = separateRows(result, bucket);
    if (separated.length === 1) {
      return coverLeaf(itemFromLeaf(result, separated[0], "insufficient", scopeForLeaf(separated[0], input), fact));
    }
    return cover(baseItem(result, "insufficient", scopeWithoutLeaf(input), fact), bucket);
  }
  if (bucket.length === 0) {
    if (index.hasFullClass && !index.byClass.has(compiled.className)) {
      return cover(baseItem(result, "unattributed", "outside-catalog"));
    }
    return cover(baseItem(result, "unattributed", scopeWithoutLeaf(input), "relation-unknown"));
  }
  const separated = separateRows(result, bucket);
  if (separated.length === 1) {
    return coverLeaf(itemFromLeaf(result, separated[0], "demonstrated", scopeForLeaf(separated[0], input)));
  }
  const reason = bucket.some((leaf) => leaf.rowIndex !== undefined) ? "row-unseparated" : "multiplicity";
  return cover(baseItem(result, "ambiguous", scopeWithoutLeaf(input), reason), bucket);
}

function bindDisplay(result: TestResult, input: ReconcileInput, index: CatalogIndex): BoundResult {
  const matches = titleMatches(result, index);
  if (input.evidence === "accepted-cucumber" && matches.some((leaf) => leaf.rowIndex !== undefined)) {
    if (matches.length === 1) {
      return coverLeaf(itemFromLeaf(result, matches[0], "insufficient", scopeForLeaf(matches[0], input), "cucumber-without-row"));
    }
    return cover(baseItem(result, "insufficient", scopeWithoutLeaf(input), "cucumber-without-row"), matches);
  }
  const separated = separateRows(result, matches);
  const reason = factReason(input.facts) ?? "display-only";
  if (separated.length === 1 && (separated[0].rowIndex === undefined || exactCells(result, separated[0]))) {
    return coverLeaf(itemFromLeaf(result, separated[0], "probable", scopeForLeaf(separated[0], input), reason));
  }
  if (matches.some((leaf) => leaf.rowIndex !== undefined)) {
    return cover(baseItem(result, "ambiguous", scopeWithoutLeaf(input), "row-unseparated"), matches);
  }
  if (matches.length > 1) {
    return cover(baseItem(result, "ambiguous", scopeWithoutLeaf(input), "display-only"), matches);
  }
  return cover(baseItem(result, "unattributed", scopeWithoutLeaf(input), "relation-unknown"));
}

function locateCucumber(
  result: TestResult,
  catalog: readonly FrozenLeaf[],
): { kind: "leaf"; leaf: FrozenLeaf; reason?: ReconciliationReason } | { kind: "insufficient"; reason: ReconciliationReason } | undefined {
  const hint = result.sourceHint;
  if (!hint) {
    return undefined;
  }
  const files = [...new Set(catalog.map((leaf) => leaf.featurePath))].filter((filePath) => uriMatches(filePath, hint.uri));
  if (files.length !== 1) {
    return undefined;
  }
  const filePath = files[0];
  const row = catalog.find((leaf) => leaf.featurePath === filePath && leaf.exampleLine === hint.line);
  if (row) {
    return { kind: "leaf", leaf: row };
  }
  const atScenario = catalog.filter((leaf) => leaf.featurePath === filePath && leaf.scenarioLine === hint.line);
  if (atScenario.some((leaf) => leaf.rowIndex !== undefined)) {
    return { kind: "insufficient", reason: "cucumber-without-row" };
  }
  if (atScenario.length === 1) {
    return { kind: "leaf", leaf: atScenario[0] };
  }
  return undefined;
}

function uriMatches(filePath: string, uri: string): boolean {
  const file = filePath.replace(/\\/g, "/");
  const hint = uri.replace(/\\/g, "/");
  return file === hint || file.endsWith(`/${hint}`);
}

function separateRows(result: TestResult, bucket: readonly FrozenLeaf[]): FrozenLeaf[] {
  if (bucket.length === 0) {
    return [];
  }
  if (bucket.every((leaf) => leaf.rowIndex === undefined)) {
    return [...bucket];
  }
  const parsed = parseTheoryDisplayName(theoryCandidateFromTestName(result.testName));
  const params = parsed ? businessTheoryParams(parsed.params) : [];
  return bucket.filter((leaf) => leaf.rowIndex !== undefined && rowMatchesParams(leaf, params));
}

function exactCells(result: TestResult, leaf: FrozenLeaf): boolean {
  const parsed = parseTheoryDisplayName(theoryCandidateFromTestName(result.testName));
  const params = parsed ? businessTheoryParams(parsed.params) : [];
  return rowMatchesParams(leaf, params);
}

function rowMatchesParams(leaf: FrozenLeaf, params: readonly { name: string; value: string }[]): boolean {
  const headers = leaf.headers ?? [];
  const values = leaf.values ?? [];
  const used = new Set<number>();
  for (let index = 0; index < headers.length; index++) {
    const value = (values[index] ?? "").trim();
    if (!value) {
      continue;
    }
    const found = params.findIndex(
      (param, paramIndex) => !used.has(paramIndex) && namesEquivalent(headers[index], param.name) && param.value === value,
    );
    if (found < 0) {
      return false;
    }
    used.add(found);
  }
  return used.size === params.length;
}

function namesEquivalent(header: string, param: string): boolean {
  const expected = [header, toReqnrollParamName(header)].map((name) => name.toLowerCase());
  return expected.includes(param.toLowerCase());
}

function titleMatches(result: TestResult, index: CatalogIndex): FrozenLeaf[] {
  const candidate = theoryCandidateFromTestName(result.testName);
  const parsed = parseTheoryDisplayName(candidate);
  const title = (parsed?.title ?? candidate).trim();
  const direct = index.byTitle.get(title) ?? index.byTitle.get(result.testName) ?? [];
  return direct;
}

function collapseSharedLeaves(claimed: Map<string, ReconciliationItem[]>): void {
  for (const group of claimed.values()) {
    if (group.length < 2) {
      continue;
    }
    for (const item of group) {
      if (item.attribution === "demonstrated" || item.attribution === "probable" || item.attribution === "located") {
        item.attribution = "ambiguous";
        item.reason = "multiplicity";
      }
    }
  }
}

function ownershipReason(result: TestResult): ReconciliationReason | undefined {
  const compiled = result.compiled;
  if (!compiled) {
    return undefined;
  }
  if (compiled.assemblyRelation === "contradictory") {
    return "assembly-contradictory";
  }
  if (compiled.assemblyInProject === false) {
    return "assembly-outside-project";
  }
  if (compiled.assemblyInProject !== true) {
    return "relation-unknown";
  }
  return undefined;
}

function factReason(facts: ProjectSelectionFacts): ReconciliationReason | undefined {
  if (facts.config.causes.includes("case-collision")) {
    return "config-case-collision";
  }
  if (facts.config.causes.includes("invalid") || facts.config.admission === "invalid") {
    return "config-invalid";
  }
  if (facts.config.causes.includes("identity") || facts.config.admission === "restricted") {
    return "config-identity";
  }
  if (facts.config.causes.includes("unknown") || facts.config.admission === "unknown") {
    return "config-unknown";
  }
  if (facts.generatorHint !== "reqnroll") {
    return "generator-unverified";
  }
  if (facts.frameworkIndeterminate && !facts.rootNamespace) {
    return "framework-indeterminate";
  }
  if (!facts.rootNamespace) {
    return "namespace-unknown";
  }
  return undefined;
}

function scopeForLeaf(leaf: FrozenLeaf, input: ReconcileInput): ScopeRelation {
  if (input.scope === "unknown") {
    return "scope-unknown";
  }
  if (input.expectedKeys === "all" || input.expectedKeys.has(leaf.key)) {
    return "in-scope";
  }
  return "unexpected";
}

function scopeWithoutLeaf(input: ReconcileInput): ScopeRelation {
  return input.scope === "unknown" ? "scope-unknown" : "unresolved";
}

function notObserved(leaf: FrozenLeaf | undefined, key: string): ReconciliationItem {
  return {
    attribution: "none",
    scope: "not-observed",
    key,
    ...(leaf
      ? {
          featurePath: leaf.featurePath,
          scenarioLine: leaf.scenarioLine,
          scenarioName: leaf.scenarioName,
          ...(leaf.rowIndex !== undefined ? { rowIndex: leaf.rowIndex, rowFingerprint: leaf.rowFingerprint } : {}),
        }
      : {}),
  };
}

function itemFromLeaf(
  result: TestResult,
  leaf: FrozenLeaf,
  attribution: AttributionGrade,
  scope: ScopeRelation,
  reason?: ReconciliationReason,
): ReconciliationItem {
  return {
    ...baseItem(result, attribution, scope, reason),
    key: leaf.key,
    featurePath: leaf.featurePath,
    scenarioLine: leaf.scenarioLine,
    scenarioName: leaf.scenarioName,
    ...(leaf.rowIndex !== undefined ? { rowIndex: leaf.rowIndex, rowFingerprint: leaf.rowFingerprint } : {}),
  };
}

function baseItem(
  result: TestResult,
  attribution: AttributionGrade,
  scope: ScopeRelation,
  reason?: ReconciliationReason,
): ReconciliationItem {
  return {
    attribution,
    scope,
    ...(reason ? { reason } : {}),
    outcome: result.outcome,
    ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
    ...(result.errorMessage ? { errorMessage: result.errorMessage } : {}),
    displayName: result.testName,
    ...(result.testId ? { runnerTestId: result.testId } : {}),
  };
}

function cover(item: ReconciliationItem, leaves?: readonly FrozenLeaf[]): BoundResult {
  const covers = item.key ? [item.key] : (leaves ?? []).map((leaf) => leaf.key);
  return { item, covers };
}

function coverLeaf(item: ReconciliationItem): BoundResult {
  return cover(item);
}

function methodKey(className: string, method: string): string {
  return `${className}\0${method}`;
}

function push(map: Map<string, FrozenLeaf[]>, key: string, leaf: FrozenLeaf): void {
  const bucket = map.get(key) ?? [];
  bucket.push(leaf);
  map.set(key, bucket);
}
