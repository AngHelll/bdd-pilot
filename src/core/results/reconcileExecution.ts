import { DomainGroup } from "../gherkin/model";
import { FilterMappingConfig } from "../runner/filterMapping";
import { collectOutcomeKeysForTargets } from "../runner/runScope";
import { ProjectSelectionFacts, readProjectSelectionFacts } from "../runner/selectionFacts";
import { RunTarget } from "../runner/runTarget";
import { catalogFeaturePaths, freezeCatalog, FrozenLeaf } from "./frozenCatalog";
import { ResultAcceptance } from "./resultAcceptance";
import { UnifiedSummary } from "./resultLoader";
import { loadGeneratedIdentity } from "./generatedIdentity";
import { demonstratedScenarios, reconcile, ReconciliationReport } from "./reconciliation";
import { ScenarioRunRecord } from "./runHistory";
import { readSourceRevision, reviewSource, SourceRead } from "./rowIdentity";

export function captureSourceRevision(domains: readonly DomainGroup[]): SourceRead {
  return readSourceRevision(catalogFeaturePaths(domains));
}

/**
 * The one reconciliation for an accepted load. Callers paint and seal this object.
 * They do not match the summary again.
 */
export function reconcileLoadedRun(input: {
  targets: RunTarget[];
  domains: DomainGroup[];
  summary: UnifiedSummary;
  acceptance: ResultAcceptance;
  projectDir: string;
  testTarget?: string;
  mapping: FilterMappingConfig;
  canceled: boolean;
  sourceAtStart: SourceRead;
  /** Catalog and facts admitted before spawn. When set, this function does not read the project again. */
  admitted?: { facts: ProjectSelectionFacts; catalog: readonly FrozenLeaf[] };
}): { scenarios: ScenarioRunRecord[]; report: ReconciliationReport } {
  const facts = input.admitted?.facts ?? readProjectSelectionFacts(input.testTarget, input.projectDir);
  const catalog = input.admitted?.catalog ?? freezeCatalog(input.domains, facts, input.projectDir, input.mapping);
  const keys = collectOutcomeKeysForTargets(input.targets, input.domains);
  const scope = keys === "all" || keys.size > 0 ? "known" : "unknown";
  const sourceReview = reviewSource(input.sourceAtStart.revision, readSourceRevision(catalogFeaturePaths(input.domains)));
  const evidence =
    input.acceptance.decision === "accept" && input.acceptance.authority === "cucumber"
      ? "accepted-cucumber"
      : "accepted-trx";
  const generated = input.acceptance.decision === "accept" && evidence === "accepted-trx"
    ? loadGeneratedIdentity({
        projectDir: input.projectDir,
        features: input.domains.flatMap((domain) => domain.features.map((feature) => ({
          filePath: feature.filePath,
          name: feature.name,
          scenarioNames: feature.scenarios.map((scenario) => scenario.name),
        }))),
      }).evidence
    : undefined;
  const report = reconcile({
    evidence,
    canceled: input.canceled,
    scope,
    expectedKeys: keys === "all" ? "all" : keys,
    catalog,
    results: input.summary.results,
    facts,
    sourceReview,
    ...(generated ? { generated } : {}),
    ...(input.sourceAtStart.revision ? { sourceRevision: input.sourceAtStart.revision } : {}),
    counts: {
      passed: input.summary.passed,
      failed: input.summary.failed,
      skipped: input.summary.skipped,
      total: input.summary.total,
    },
  });
  return { scenarios: demonstratedScenarios(report), report };
}

/** A finish with no accepted artifact. No leaf is reconciled and none is invented. */
export function partialReconciliation(input: {
  canceled: boolean;
  counts: { passed: number; failed: number; skipped: number; total: number };
}): ReconciliationReport {
  return reconcile({
    evidence: "partial-live",
    canceled: input.canceled,
    scope: "unknown",
    expectedKeys: new Set(),
    catalog: [],
    results: [],
    facts: { generatorHint: "unverified", config: { admission: "admitted", causes: [] } },
    sourceReview: "unverified",
    counts: input.counts,
  });
}
