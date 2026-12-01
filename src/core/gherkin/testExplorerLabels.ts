import { PilotLocale, t } from "../i18n";
import { formatDuration } from "../results/durationFormat";
import { SkipReason } from "../results/skipReason";
import { formatLeafStoryStrip } from "../results/treeLeafVisual";
import { TestOutcome } from "../results/trxParser";
import { outlineRowKey, scenarioKey } from "../runner/runScope";
import { TagGroup } from "./groupByTag";
import { DomainGroup, FeatureInfo, ScenarioInfo } from "./model";
import { computeRollup } from "./outcomeRollup";
import { effectiveScenarioTags, outlineExampleTags } from "./tags";
import {
  buildContainerDescription,
  buildOutlineParentDescription,
  effectiveLeafTagDisplay,
} from "./treeContainerLabels";
import {
  buildFeatureDescription,
  buildScenarioDescription,
} from "./treeLabels";
import {
  buildDomainStructuralBase,
  buildTagGroupStructuralBase,
  TestExplorerDisplaySettings,
  TreeDisplaySettings,
} from "./treeDisplaySettings";

export type { TestExplorerDisplaySettings, TreeDisplaySettings };

export interface OutcomeReader {
  get(key: string): TestOutcome | undefined;
  getDuration(key: string): number | undefined;
  getSkipReason?(key: string): SkipReason | undefined;
  getErrorMessage?(key: string): string | undefined;
}

export function formatOutcomeLabel(outcome: TestOutcome, locale: PilotLocale): string {
  switch (outcome) {
    case "passed":
      return t(locale, "outcome.passed");
    case "failed":
      return t(locale, "outcome.failed");
    case "skipped":
      return t(locale, "outcome.skipped");
    default:
      return t(locale, "skip.unknown");
  }
}

export function collectScenarioOutcomeValues(
  feature: FeatureInfo,
  scenario: ScenarioInfo,
  store: OutcomeReader,
): Array<TestOutcome | undefined> {
  if (scenario.examples && scenario.examples.length > 0) {
    return scenario.examples.map((ex) => store.get(outlineRowKey(feature, scenario, ex.rowIndex)));
  }
  return [store.get(scenarioKey(feature, scenario))];
}

export function buildTestExplorerLeafDescription(
  outcome: TestOutcome | undefined,
  durationMs: number | undefined,
  display: TestExplorerDisplaySettings,
  locale: PilotLocale,
  contextLabel?: string,
  skipReason?: SkipReason,
  showPendingHint = false,
  errorSnippet?: string,
): string | undefined {
  const durationLabel =
    durationMs !== undefined ? formatDuration(durationMs, display.durationDisplay) : undefined;
  return formatLeafStoryStrip({
    outcome,
    skipReason,
    errorSnippet,
    displayMode: display.displayMode,
    locale,
    tagsPart: contextLabel,
    durationPart: durationLabel,
    showPendingHint,
    includeOutcomeLabel: true,
  });
}

export function buildTestExplorerOutlineRowDescription(
  feature: FeatureInfo,
  scenario: ScenarioInfo,
  store: OutcomeReader,
  display: TestExplorerDisplaySettings,
  locale: PilotLocale,
  rowIndex: number,
): string | undefined {
  const key = outlineRowKey(feature, scenario, rowIndex);
  const outcome = store.get(key);
  const durationMs = store.getDuration(key);
  const example = scenario.examples?.find((row) => row.rowIndex === rowIndex);
  const tags = [...effectiveScenarioTags(feature, scenario)];
  const seen = new Set(tags.map((tag) => tag.toLowerCase()));
  for (const tag of outlineExampleTags(example)) {
    const tagKey = tag.toLowerCase();
    if (!seen.has(tagKey)) {
      seen.add(tagKey);
      tags.push(tag);
    }
  }
  const tagPart = buildScenarioDescription(
    tags,
    effectiveLeafTagDisplay(display.displayMode, display.tagDisplay),
    display.compactTagLimit,
    undefined,
  );
  const skipReason = store.getSkipReason?.(key);
  const showPendingHint = !outcome && !skipReason && featureHasMappedResults(store, feature);
  return buildTestExplorerLeafDescription(
    outcome,
    durationMs,
    display,
    locale,
    tagPart || undefined,
    skipReason,
    showPendingHint,
    store.getErrorMessage?.(key),
  );
}

export function buildTestExplorerScenarioDescription(
  feature: FeatureInfo,
  scenario: ScenarioInfo,
  store: OutcomeReader,
  display: TestExplorerDisplaySettings,
  locale: PilotLocale,
  underTagGroup: boolean,
): string | undefined {
  const hasExamples = scenario.examples && scenario.examples.length > 0;
  const tags = effectiveScenarioTags(feature, scenario);
  // Parity with BDD tree: feature hint under tag groups only in detailed mode.
  const featureHint =
    underTagGroup && display.displayMode === "detailed" ? feature.name : undefined;

  if (hasExamples) {
    const rollup = computeRollup(collectScenarioOutcomeValues(feature, scenario, store));
    const base = buildScenarioDescription(
      tags,
      display.tagDisplay,
      display.compactTagLimit,
      undefined,
      featureHint,
    );
    const desc = buildOutlineParentDescription(
      display.displayMode,
      rollup,
      scenario.examples!.length,
      locale,
      base,
    );
    return desc.length > 0 ? desc : undefined;
  }

  const key = scenarioKey(feature, scenario);
  const outcome = store.get(key);
  const skipReason = store.getSkipReason?.(key);
  const showPendingHint = !outcome && !skipReason && featureHasMappedResults(store, feature);
  return buildTestExplorerLeafDescription(
    outcome,
    store.getDuration(key),
    display,
    locale,
    featureHint,
    skipReason,
    showPendingHint,
    store.getErrorMessage?.(key),
  );
}

function featureHasMappedResults(store: OutcomeReader, feature: FeatureInfo): boolean {
  for (const scenario of feature.scenarios) {
    if (collectScenarioOutcomeValues(feature, scenario, store).some((o) => o !== undefined)) {
      return true;
    }
  }
  return false;
}

export function buildTestExplorerFeatureDescription(
  feature: FeatureInfo,
  store: OutcomeReader,
  display: TestExplorerDisplaySettings,
  locale: PilotLocale,
): string {
  const scenarioCount = feature.scenarios.length;
  const values: Array<TestOutcome | undefined> = [];
  for (const scenario of feature.scenarios) {
    values.push(...collectScenarioOutcomeValues(feature, scenario, store));
  }
  const rollup = computeRollup(values);
  const base = buildFeatureDescription(
    scenarioCount,
    feature.tags,
    display.tagDisplay,
    display.compactTagLimit,
  );
  return buildContainerDescription(display.displayMode, rollup, base, locale);
}

export function buildTestExplorerDomainDescription(
  domain: DomainGroup,
  store: OutcomeReader,
  display: TestExplorerDisplaySettings,
  locale: PilotLocale,
): string {
  const scenarioCount = domain.features.reduce((n, f) => n + f.scenarios.length, 0);
  const values: Array<TestOutcome | undefined> = [];
  for (const feature of domain.features) {
    for (const scenario of feature.scenarios) {
      values.push(...collectScenarioOutcomeValues(feature, scenario, store));
    }
  }
  const rollup = computeRollup(values);
  const base = buildDomainStructuralBase(domain.features.length, scenarioCount);
  return buildContainerDescription(display.displayMode, rollup, base, locale);
}

export function buildTestExplorerTagDescription(
  group: TagGroup,
  store: OutcomeReader,
  display: TestExplorerDisplaySettings,
  locale: PilotLocale,
): string {
  const values = group.scenarios.flatMap((ref) =>
    collectScenarioOutcomeValues(ref.feature, ref.scenario, store),
  );
  const rollup = computeRollup(values);
  const base = buildTagGroupStructuralBase(group.scenarios.length);
  return buildContainerDescription(display.displayMode, rollup, base, locale);
}
