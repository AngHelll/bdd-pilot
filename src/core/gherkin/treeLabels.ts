import { PilotLocale, t } from "../i18n";
import { formatDurationTooltip } from "../results/durationFormat";
import { escapeTooltipText, limitTooltipMarkdown } from "./theoryKnowledge";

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
  const lines: string[] = [`**${escapeTooltipText(parts.scenarioName)}**`, ""];

  if (parts.isOutline) {
    lines.push("_Scenario Outline_", "");
    if (parts.exampleCount !== undefined && parts.exampleCount > 0) {
      lines.push(`${parts.exampleCount} example row${parts.exampleCount === 1 ? "" : "s"}`, "");
    }
  }

  lines.push(`Feature: ${escapeTooltipText(parts.featureName)}`);
  lines.push(`File: \`${escapeTooltipText(parts.fileName)}\` · line ${parts.line}`);

  if (parts.featureTags.length > 0) {
    lines.push("", `Feature tags: ${formatTagsMarkdown(parts.featureTags)}`);
  }
  if (parts.scenarioTags.length > 0) {
    lines.push("", `Scenario tags: ${formatTagsMarkdown(parts.scenarioTags)}`);
  }
  if (parts.exampleTags && parts.exampleTags.length > 0) {
    lines.push("", `Example tags: ${formatTagsMarkdown(parts.exampleTags)}`);
  }

  if (parts.exampleRowLabel) {
    lines.push("", `Example row: \`${escapeTooltipText(parts.exampleRowLabel)}\``);
  }

  if (parts.historicalMarkdown) {
    lines.push("", parts.historicalMarkdown);
  }

  if (parts.declaredMarkdown) {
    lines.push("", parts.declaredMarkdown);
  }

  if (parts.outcomeLabel || parts.durationMs !== undefined || parts.rollupSummary || parts.errorSnippet) {
    lines.push("");
    if (parts.rollupSummary) {
      lines.push(`Results: ${parts.rollupSummary}`);
    }
    if (parts.outcomeLabel) {
      lines.push(`Last run: **${parts.outcomeLabel}**`);
    }
    if (parts.errorSnippet) {
      lines.push("", t(locale, "tooltip.errorLine", { snippet: parts.errorSnippet }));
    }
    if (parts.skipReasonLabel) {
      lines.push(t(locale, "tooltip.skipReasonLine", { reason: parts.skipReasonLabel }));
    }
    if (parts.durationMs !== undefined) {
      lines.push(formatDurationTooltip(parts.durationMs));
    }
  }

  return limitTooltipMarkdown(lines.join("\n"), t(locale, "tooltip.truncated"));
}

export function buildDomainTooltipMarkdown(
  domainName: string,
  featureCount: number,
  scenarioCount: number,
  rollupSummary?: string,
): string {
  const lines = [
    `**${escapeTooltipText(domainName)}**`,
    "",
    featureCount === 1 ? "1 feature" : `${featureCount} features`,
    scenarioCount === 1 ? "1 scenario" : `${scenarioCount} scenarios`,
  ];
  if (rollupSummary) {
    lines.push("", `Last run: ${rollupSummary}`);
  }
  return lines.join("\n");
}

export function buildFeatureTooltipMarkdown(
  featureName: string,
  fileName: string,
  scenarioCount: number,
  tags: readonly string[],
  rollupSummary?: string,
): string {
  const lines = [
    `**${escapeTooltipText(featureName)}**`,
    "",
    `File: \`${escapeTooltipText(fileName)}\``,
    scenarioCount === 1 ? "1 scenario" : `${scenarioCount} scenarios`,
  ];
  if (rollupSummary) {
    lines.push("", `Last run: ${rollupSummary}`);
  }
  if (tags.length > 0) {
    lines.push("", `Tags: ${formatTagsMarkdown(tags)}`);
  }
  return lines.join("\n");
}
