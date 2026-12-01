import { PilotLocale, t } from "../i18n";
import { formatDurationTooltip } from "../results/durationFormat";
import { escapeTooltipText } from "./theoryKnowledge";
import { composeTooltip, TooltipSection } from "./tooltipComposition";

/** How tags appear in the tree view description (muted text to the right of the label). */
export type TagDisplayMode = "hidden" | "count" | "compact" | "full";

export const DEFAULT_TAG_DISPLAY: TagDisplayMode = "count";
export const DEFAULT_COMPACT_TAG_LIMIT = 2;

/**
 * Formats tags for the tree `description` field. VS Code renders description on
 * the same line as the label — long tag lists truncate and hurt scanability.
 */
export function formatTagDescription(
  tags: readonly string[],
  mode: TagDisplayMode,
  compactLimit = DEFAULT_COMPACT_TAG_LIMIT,
): string {
  if (tags.length === 0 || mode === "hidden") {
    return "";
  }
  if (mode === "count") {
    return tags.length === 1 ? `@${tags[0]}` : `${tags.length} tags`;
  }
  if (mode === "full") {
    return tags.map((t) => `@${t}`).join(" ");
  }
  const shown = tags.slice(0, compactLimit).map((t) => `@${t}`).join(" ");
  const rest = tags.length - compactLimit;
  return rest > 0 ? `${shown} +${rest}` : shown;
}

/** Gherkin vocabulary on Pilot tree labels. Test Explorer labels stay unchanged. */
export function formatScenarioIdentityLabel(name: string, locale: PilotLocale): string {
  return t(locale, "tree.labelScenario", { name });
}

export function formatOutlineIdentityLabel(name: string, locale: PilotLocale): string {
  return t(locale, "tree.labelOutline", { name });
}

export function formatExampleIdentityLabel(cells: string, locale: PilotLocale): string {
  return t(locale, "tree.labelExample", { name: cells });
}

/** Joins optional description parts with a middle dot. */
export function joinDescriptionParts(...parts: Array<string | undefined>): string {
  return parts.filter((p) => p !== undefined && p.length > 0).join(" · ");
}

export function buildFeatureDescription(
  scenarioCount: number,
  tags: readonly string[],
  tagMode: TagDisplayMode,
  compactLimit: number,
): string {
  const scenarioPart =
    scenarioCount === 1 ? "1 scenario" : `${scenarioCount} scenarios`;
  const tagPart = formatTagDescription(tags, tagMode, compactLimit);
  return joinDescriptionParts(scenarioPart, tagPart || undefined);
}

export function buildScenarioDescription(
  tags: readonly string[],
  tagMode: TagDisplayMode,
  compactLimit: number,
  durationLabel?: string,
  contextLabel?: string,
): string {
  const tagPart = contextLabel ?? (formatTagDescription(tags, tagMode, compactLimit) || undefined);
  return joinDescriptionParts(durationLabel, tagPart);
}

export function formatTagsMarkdown(tags: readonly string[]): string {
  if (tags.length === 0) {
    return "_none_";
  }
  return tags.map((tag) => `\`@${escapeTooltipText(tag)}\``).join(" ");
}

export interface ScenarioTooltipParts {
  scenarioName: string;
  featureName: string;
  fileName: string;
  line: number;
  featureTags: readonly string[];
  scenarioTags: readonly string[];
  isOutline: boolean;
  /** Localized outcome label (e.g. passed / fallido). */
  outcomeLabel?: string;
  durationMs?: number;
  exampleCount?: number;
  rollupSummary?: string;
  /** Sanitized, truncated error for failed runs. */
  errorSnippet?: string;
  /** Localized skip reason (runner / unknown) for tree tooltip. */
  skipReasonLabel?: string;
  exampleRowLabel?: string;
  /** Tags on this Examples row. They are not scenario tags. */
  exampleTags?: readonly string[];
  /** Preformatted historical-theory section. Already localized. No cell values. */
  historicalMarkdown?: string;
  /** Preformatted declared-theory section. Already escaped. */
  declaredMarkdown?: string;
  /** Cells of this Examples row. They belong to the identity, ahead of the census. */
  rowCellsMarkdown?: string;
  /** Structured unverified diagnostic. Shown inert, in the limitation section. */
  attributionNote?: string;
  /** Executable leaf with no painted outcome. Structural containers leave this unset. */
  showNotRun?: boolean;
  /** Short incomplete-table warning. Loss details stay in the census. */
  incompleteTable?: boolean;
  /** Localized restored-evidence line. Only when a painted result is shown. */
  restoredLabel?: string;
  /** Native Precision level line. Counted inside the tooltip budget. */
  levelLine?: string;
}

/**
 * 1-based line a tree leaf opens and shows in its tooltip.
 * An Examples row passes its data line. A scenario or outline header omits it.
 * Callers subtract 1 for `vscode.Range`, the same conversion scenario rows already use.
 */
export function treeLeafNavigationLine(scenarioLine: number, exampleLine?: number): number {
  return exampleLine ?? scenarioLine;
}

/** Multi-line tooltip content (Markdown). Full tag lists live here, not in the label. */
export function buildScenarioTooltipMarkdown(parts: ScenarioTooltipParts, locale: PilotLocale): string {
  const identity: string[] = [];
  if (parts.levelLine) {
    identity.push(parts.levelLine);
  }
  identity.push(`**${escapeTooltipText(parts.scenarioName)}**`);
  if (parts.isOutline) {
    identity.push(t(locale, "tooltip.scenarioOutline"));
    if (!parts.exampleRowLabel && parts.exampleCount !== undefined && parts.exampleCount > 0) {
      identity.push(countLine(locale, parts.exampleCount, "tooltip.exampleRowOne", "tooltip.exampleRows"));
    }
  }
  identity.push(t(locale, "tooltip.featureLine", { name: escapeTooltipText(parts.featureName) }));
  identity.push(t(locale, "tooltip.fileLine", {
    file: escapeTooltipText(parts.fileName),
    line: parts.line,
  }));
  if (parts.featureTags.length > 0) {
    identity.push(t(locale, "tooltip.featureTags", { tags: formatTagsMarkdown(parts.featureTags) }));
  }
  if (parts.scenarioTags.length > 0) {
    identity.push(t(locale, "tooltip.scenarioTags", { tags: formatTagsMarkdown(parts.scenarioTags) }));
  }
  if (parts.exampleTags && parts.exampleTags.length > 0) {
    identity.push(t(locale, "tooltip.exampleTags", { tags: formatTagsMarkdown(parts.exampleTags) }));
  }
  if (parts.exampleRowLabel) {
    identity.push(t(locale, "tooltip.exampleRow", { label: escapeTooltipText(parts.exampleRowLabel) }));
  }
  identity.push(...tooltipLines(parts.rowCellsMarkdown));

  const painted: string[] = [];
  if (parts.rollupSummary) {
    painted.push(t(locale, "tooltip.paintedResults", { summary: parts.rollupSummary }));
  }
  if (parts.outcomeLabel) {
    painted.push(t(locale, "tooltip.paintedResult", { outcome: parts.outcomeLabel }));
  } else if (parts.showNotRun && !parts.rollupSummary) {
    painted.push(t(locale, "tree.leafPending"));
  }
  const hasPaintedState = painted.length > 0;
  if (parts.durationMs !== undefined && hasPaintedState) {
    painted.push(formatDurationTooltip(parts.durationMs, locale));
  }

  const limitation: string[] = [];
  if (parts.incompleteTable) {
    limitation.push(t(locale, "tooltip.incomplete"));
  }
  if (parts.attributionNote) {
    limitation.push(t(locale, "tree.notVerified"));
    limitation.push(`\`${escapeTooltipText(parts.attributionNote)}\``);
  }
  if (parts.restoredLabel && hasPaintedState && !parts.showNotRun) {
    limitation.push(parts.restoredLabel);
  }
  if (parts.skipReasonLabel) {
    limitation.push(t(locale, "tooltip.skipReasonLine", { reason: parts.skipReasonLabel }));
  }
  if (parts.errorSnippet) {
    limitation.push(t(locale, "tooltip.errorLine", { snippet: escapeTooltipText(parts.errorSnippet) }));
  }

  return composeTooltip(
    [
      { id: "identity", lines: identity, protectedLines: parts.levelLine ? 2 : 1 },
      { id: "painted", lines: painted, protectedLines: hasPaintedState ? 1 : 0 },
      {
        id: "limitation",
        lines: limitation,
        protectedLines: (parts.incompleteTable ? 1 : 0) + (parts.attributionNote ? 2 : 0),
      },
      { id: "history", lines: tooltipLines(parts.historicalMarkdown) },
      { id: "declared", lines: tooltipLines(parts.declaredMarkdown) },
    ],
    t(locale, "tooltip.budgetTruncated"),
  );
}

export function buildDomainTooltipMarkdown(
  domainName: string,
  featureCount: number,
  scenarioCount: number,
  rollupSummary?: string,
  locale: PilotLocale = "en",
  restoredLabel?: string,
): string {
  return composeStructuralTooltip(
    `**${escapeTooltipText(domainName)}**`,
    [
      countLine(locale, featureCount, "tooltip.featureOne", "tooltip.features"),
      countLine(locale, scenarioCount, "tooltip.scenarioOne", "tooltip.scenarios"),
    ],
    rollupSummary,
    restoredLabel,
    locale,
  );
}

export function buildFeatureTooltipMarkdown(
  featureName: string,
  fileName: string,
  scenarioCount: number,
  tags: readonly string[],
  rollupSummary?: string,
  locale: PilotLocale = "en",
  restoredLabel?: string,
): string {
  const identity = [
    `**${escapeTooltipText(featureName)}**`,
    t(locale, "tooltip.fileOnly", { file: escapeTooltipText(fileName) }),
    countLine(locale, scenarioCount, "tooltip.scenarioOne", "tooltip.scenarios"),
  ];
  if (tags.length > 0) {
    identity.push(t(locale, "tooltip.tags", { tags: formatTagsMarkdown(tags) }));
  }
  return composeStructuralTooltip(identity[0], identity.slice(1), rollupSummary, restoredLabel, locale);
}

export function buildTagTooltipMarkdown(
  tag: string,
  scenarioCount: number,
  rollupSummary: string | undefined,
  locale: PilotLocale,
  restoredLabel?: string,
): string {
  return composeStructuralTooltip(
    `**@${escapeTooltipText(tag)}**`,
    [countLine(locale, scenarioCount, "tooltip.scenarioOne", "tooltip.scenarios")],
    rollupSummary,
    restoredLabel,
    locale,
  );
}

function composeStructuralTooltip(
  title: string,
  context: readonly string[],
  rollupSummary: string | undefined,
  restoredLabel: string | undefined,
  locale: PilotLocale,
): string {
  const painted = rollupSummary
    ? [t(locale, "tooltip.paintedResults", { summary: rollupSummary })]
    : [];
  const limitation = restoredLabel && rollupSummary ? [restoredLabel] : [];
  const sections: TooltipSection[] = [
    { id: "identity", lines: [title, ...context], protectedLines: 1 },
    { id: "painted", lines: painted, protectedLines: painted.length > 0 ? 1 : 0 },
    { id: "limitation", lines: limitation },
  ];
  return composeTooltip(sections, t(locale, "tooltip.budgetTruncated"));
}

function countLine(
  locale: PilotLocale,
  count: number,
  one: "tooltip.exampleRowOne" | "tooltip.featureOne" | "tooltip.scenarioOne",
  many: "tooltip.exampleRows" | "tooltip.features" | "tooltip.scenarios",
): string {
  return count === 1 ? t(locale, one) : t(locale, many, { count });
}

function tooltipLines(markdown: string | undefined): string[] {
  if (!markdown) {
    return [];
  }
  return markdown.split("\n").filter((line) => line.trim().length > 0);
}
