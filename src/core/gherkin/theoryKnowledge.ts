import { PilotLocale, t } from "../i18n";
import { tagsMatch } from "./groupByTag";
import { fingerprintRow } from "../results/rowIdentity";
import { outlineRowKey } from "../runner/runScope";
import {
  ExampleParseLoss,
  FeatureInfo,
  OutlineExample,
  ScenarioInfo,
} from "./model";

/** Whole tooltip, including the lines the tree already writes. */
export const TOOLTIP_MAX_CHARS = 3500;
export const CENSUS_MAX_HEADERS = 6;
export const CENSUS_MAX_DISTINCT = 4;
export const CENSUS_MAX_DUPLICATE_GROUPS = 3;
export const ROW_MAX_COLUMNS = 12;
export const CENSUS_MAX_LOSSES = 3;
export const CENSUS_MAX_NAMES = 8;

/**
 * Characters that start a link, a command, HTML, emphasis, or a code span.
 * `+` stays literal: outline labels use it, and newlines are flattened first.
 */
const MARKDOWN_SPECIAL = /[\\`*_{}[\]()#<>|]/g;

/** Makes Gherkin text inert in a Markdown tooltip. */
export function escapeTooltipText(value: string): string {
  return value.replace(/\r?\n/g, " ").replace(MARKDOWN_SPECIAL, (ch) => `\\${ch}`);
}

export function limitTooltipMarkdown(
  text: string,
  truncation: string,
  max: number = TOOLTIP_MAX_CHARS,
): string {
  if (text.length <= max) {
    return text;
  }
  const reserve = truncation.length + 2;
  const budget = Math.max(0, max - reserve);
  let cut = text.lastIndexOf("\n", budget);
  if (cut < budget / 2) {
    cut = budget;
  }
  return `${text.slice(0, cut).trimEnd()}\n\n${truncation}`;
}

export type CellPresence = "present" | "padded" | "unknown";

export interface DeclaredCell {
  header: string;
  text: string;
  presence: CellPresence;
  /** True only for a present cell whose text is empty. */
  empty: boolean;
}

export interface DeclaredRow {
  key: string;
  fingerprint: string;
  rowIndex: number;
  line: number;
  blockIndex: number;
  headers: readonly string[];
  cells: readonly DeclaredCell[];
  exampleTags: readonly string[];
  provenance: "declared";
}

export interface DeclaredBlock {
  index: number;
  title?: string;
  tags: readonly string[];
  headers: readonly string[];
  rowCount: number;
}

export type DeclaredLoss =
  | ExampleParseLoss
  | { kind: "rule-tags-unsupported" }
  | { kind: "cell-presence-unknown"; rowIndex: number };

export interface DeclaredOutline {
  scenarioName: string;
  scenarioLine: number;
  isOutline: boolean;
  blocks: readonly DeclaredBlock[];
  rows: readonly DeclaredRow[];
  /** Names from steps. Which step uses each name is not known. */
  parameters: readonly string[];
  parameterOccurrences: "unsupported";
  losses: readonly DeclaredLoss[];
  /** True when a known loss means the census is not the file as written. */
  incomplete: boolean;
}

export interface DistinctValue {
  text: string;
  count: number;
  empty: boolean;
}

export interface HeaderCensus {
  header: string;
  /** Rows in blocks that declare this header. Not a percentage. */
  rowCount: number;
  /** Present cells. A repeated header makes one row contribute more than one. */
  cellCount: number;
  distinct: readonly DistinctValue[];
  declaredEmptyCount: number;
  paddedCount: number;
}

export interface DuplicateGroup {
  fingerprint: string;
  /** 0-based row indexes inside this outline. */
  rowIndexes: readonly number[];
}

export interface TheoryCensus {
  blockCount: number;
  rowCount: number;
  headersDifferAcrossBlocks: boolean;
  headers: readonly HeaderCensus[];
  duplicateGroups: readonly DuplicateGroup[];
  /** Example tags seen on rows, in first-seen order. */
  exampleTags: readonly string[];
}

export type DeclaredRowQuery =
  | { kind: "parameter"; header: string; value: string }
  | { kind: "exampleTag"; tag: string };

export interface DeclaredRowMatch {
  row: DeclaredRow;
}

export interface DeclaredRowQueryResult {
  criterion: DeclaredRowQuery;
  matches: readonly DeclaredRowMatch[];
  /** Copied from the outline. A loss means the file is not fully represented. */
  incomplete: boolean;
}

export interface DeclaredParameterChoice {
  header: string;
}

export interface DeclaredValueChoice {
  value: string;
  count: number;
  empty: boolean;
}

export interface DeclaredTagChoice {
  tag: string;
  count: number;
}

/**
 * Rows whose declared cells or example tags satisfy one criterion.
 * Text is compared exactly. Tags use `tagsMatch`. Nothing is inferred.
 */
export function queryDeclaredRows(
  outline: DeclaredOutline,
  criterion: DeclaredRowQuery,
): DeclaredRowQueryResult {
  const matches = outline.rows
    .filter((row) => declaredRowMatches(row, criterion))
    .map((row) => ({ row }));
  return { criterion, matches, incomplete: outline.incomplete };
}

/** Headers that have at least one present cell, in first-seen order. */
export function declaredParameterChoices(outline: DeclaredOutline): DeclaredParameterChoice[] {
  const seen = new Set<string>();
  const choices: DeclaredParameterChoice[] = [];
  for (const row of outline.rows) {
    for (const cell of row.cells) {
      if (cell.presence !== "present" || seen.has(cell.header)) {
        continue;
      }
      seen.add(cell.header);
      choices.push({ header: cell.header });
    }
  }
  return choices;
}

/** Distinct present texts for one header. Empty text is its own value. */
export function declaredValueChoices(outline: DeclaredOutline, header: string): DeclaredValueChoice[] {
  const counts = new Map<string, number>();
  for (const row of outline.rows) {
    for (const cell of row.cells) {
      if (cell.presence === "present" && cell.header === header) {
        counts.set(cell.text, (counts.get(cell.text) ?? 0) + 1);
      }
    }
  }
  return [...counts.entries()].map(([value, count]) => ({
    value,
    count,
    empty: value === "",
  }));
}

/** Example tags in first-seen spelling. Count is rows, compared with `tagsMatch`. */
export function declaredTagChoices(outline: DeclaredOutline): DeclaredTagChoice[] {
  const choices: DeclaredTagChoice[] = [];
  for (const row of outline.rows) {
    for (const tag of row.exampleTags) {
      const existing = choices.find((choice) => tagsMatch(choice.tag, tag));
      if (existing) {
        continue;
      }
      const count = outline.rows.filter((candidate) =>
        candidate.exampleTags.some((candidateTag) => tagsMatch(candidateTag, tag)),
      ).length;
      choices.push({ tag, count });
    }
  }
  return choices;
}

function declaredRowMatches(row: DeclaredRow, criterion: DeclaredRowQuery): boolean {
  if (criterion.kind === "exampleTag") {
    return row.exampleTags.some((tag) => tagsMatch(tag, criterion.tag));
  }
  return row.cells.some(
    (cell) =>
      cell.presence === "present" && cell.header === criterion.header && cell.text === criterion.value,
  );
}

export function readDeclaredOutline(feature: FeatureInfo, scenario: ScenarioInfo): DeclaredOutline {
  const blocks = declaredBlocks(scenario);
  const losses: DeclaredLoss[] = [];
  if (feature.ruleTagsUnsupported && scenario.isOutline) {
    losses.push({ kind: "rule-tags-unsupported" });
  }
  for (const loss of scenario.parseLosses ?? []) {
    losses.push(loss);
  }
  noteDuplicateHeaders(blocks, losses);
  const rows = (scenario.examples ?? []).map((example) => declaredRow(feature, scenario, example, losses));
  return {
    scenarioName: scenario.name,
    scenarioLine: scenario.line,
    isOutline: scenario.isOutline,
    blocks,
    rows,
    parameters: scenario.stepParams ?? [],
    parameterOccurrences: "unsupported",
    losses,
    incomplete: losses.length > 0,
  };
}

export function censusDeclaredOutline(outline: DeclaredOutline): TheoryCensus {
  const headers = headerNames(outline);
  return {
    blockCount: outline.blocks.length,
    rowCount: outline.rows.length,
    headersDifferAcrossBlocks: headersDiffer(outline.blocks),
    headers: headers.map((header) => censusHeader(outline, header)),
    duplicateGroups: duplicateGroups(outline.rows),
    exampleTags: exampleTags(outline.rows),
  };
}

export interface DeclaredOutlineFormatOptions {
  /** The caller already placed the short incomplete warning in the limitation section. */
  omitIncompleteBanner?: boolean;
}

export function formatDeclaredOutlineMarkdown(
  outline: DeclaredOutline,
  census: TheoryCensus,
  locale: PilotLocale,
  options?: DeclaredOutlineFormatOptions,
): string {
  const lines: string[] = [];
  let capped = false;
  if (outline.blocks.length === 0 && outline.rows.length === 0) {
    lines.push(t(locale, "tooltip.noExamples"));
  } else {
    lines.push(blocksAndRows(census.blockCount, census.rowCount, locale));
  }
  if (outline.incomplete && !options?.omitIncompleteBanner) {
    lines.push(t(locale, "tooltip.incomplete"));
  }
  if (census.headersDifferAcrossBlocks) {
    lines.push(t(locale, "tooltip.headersDiffer"));
  }
  const titled = outline.blocks.filter((block) => block.title);
  for (const block of titled.slice(0, 3)) {
    lines.push(
      t(locale, "tooltip.blockTitle", {
        block: block.index + 1,
        title: escapeTooltipText(block.title ?? ""),
      }),
    );
  }
  if (titled.length > 3) {
    capped = true;
  }
  if (outline.parameters.length > 0) {
    const shown = outline.parameters.slice(0, CENSUS_MAX_NAMES);
    const names = shown.map((name) => escapeTooltipText(name)).join(", ");
    lines.push(t(locale, "tooltip.parameters", { names }));
    if (outline.parameters.length > shown.length) {
      lines.push(t(locale, "tooltip.moreNames", { count: outline.parameters.length - shown.length }));
      capped = true;
    }
  }
  const shownHeaders = census.headers.slice(0, CENSUS_MAX_HEADERS);
  if (census.headers.length > shownHeaders.length) {
    capped = true;
  }
  for (const header of shownHeaders) {
    lines.push(formatHeaderLine(header, locale));
    const values = header.distinct.slice(0, CENSUS_MAX_DISTINCT);
    if (header.distinct.length > values.length) {
      capped = true;
    }
    if (values.length > 0) {
      const rendered = values.map((value) => formatDistinct(value, locale)).join(", ");
      const extra =
        header.distinct.length > values.length
          ? ` ${t(locale, "tooltip.moreValues", { count: header.distinct.length - values.length })}`
          : "";
      lines.push(`${rendered}${extra}`);
    }
  }
  if (census.headers.length > shownHeaders.length) {
    lines.push(t(locale, "tooltip.moreHeaders", { count: census.headers.length - shownHeaders.length }));
  }
  const groups = census.duplicateGroups.slice(0, CENSUS_MAX_DUPLICATE_GROUPS);
  if (census.duplicateGroups.length > groups.length) {
    capped = true;
    lines.push(t(locale, "tooltip.moreGroups", { count: census.duplicateGroups.length - groups.length }));
  }
  for (const group of groups) {
    lines.push(formatDuplicateGroup(group, locale));
  }
  if (census.exampleTags.length > 0) {
    const shown = census.exampleTags.slice(0, CENSUS_MAX_NAMES);
    lines.push(
      t(locale, "tooltip.exampleTags", {
        tags: shown.map((tag) => `\`@${escapeTooltipText(tag)}\``).join(" "),
      }),
    );
    if (census.exampleTags.length > shown.length) {
      capped = true;
      lines.push(t(locale, "tooltip.moreNames", { count: census.exampleTags.length - shown.length }));
    }
  }
  capped = appendLosses(lines, outline.losses, locale) || capped;
  if (capped) {
    lines.push(t(locale, "tooltip.truncated"));
  }
  return lines.join("\n");
}

/** Cells of one Examples row. They are identity, not a census. */
export function formatDeclaredRowCells(row: DeclaredRow, locale: PilotLocale): string {
  const lines: string[] = [];
  const shown = row.cells.slice(0, ROW_MAX_COLUMNS);
  for (const cell of shown) {
    lines.push(`${escapeTooltipText(cell.header)} = ${formatCell(cell, locale)}`);
  }
  if (row.cells.length > shown.length) {
    lines.push(t(locale, "tooltip.moreColumns", { count: row.cells.length - shown.length }));
  }
  return lines.join("\n");
}

/** Duplicate-group and parse notes for one row. Empty when the row has neither. */
export function formatDeclaredRowNotes(
  outline: DeclaredOutline,
  census: TheoryCensus,
  row: DeclaredRow,
  locale: PilotLocale,
): string | undefined {
  const lines: string[] = [];
  const group = census.duplicateGroups.find((item) => item.rowIndexes.includes(row.rowIndex));
  if (group) {
    lines.push(formatDuplicateGroup(group, locale));
  }
  const rowLosses = outline.losses.filter((loss) => lossMentionsRow(loss, row));
  appendLosses(lines, rowLosses, locale);
  return lines.length > 0 ? lines.join("\n") : undefined;
}

export function formatDeclaredRowMarkdown(
  outline: DeclaredOutline,
  census: TheoryCensus,
  row: DeclaredRow,
  locale: PilotLocale,
): string {
  const notes = formatDeclaredRowNotes(outline, census, row, locale);
  const cells = formatDeclaredRowCells(row, locale);
  return notes ? `${cells}\n${notes}` : cells;
}

function declaredBlocks(scenario: ScenarioInfo): DeclaredBlock[] {
  const rows = scenario.examples ?? [];
  if (scenario.exampleBlocks && scenario.exampleBlocks.length > 0) {
    return scenario.exampleBlocks.map((block) => ({
      index: block.index,
      title: block.title,
      tags: block.tags,
      headers: block.headers,
      rowCount: rows.filter((row) => (row.blockIndex ?? 0) === block.index).length,
    }));
  }
  if (rows.length === 0) {
    return [];
  }
  const groups = new Map<number, OutlineExample[]>();
  for (const row of rows) {
    const index = row.blockIndex ?? 0;
    const list = groups.get(index) ?? [];
    list.push(row);
    groups.set(index, list);
  }
  return [...groups.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([index, list]) => ({
      index,
      tags: list[0]?.tags ?? [],
      headers: list[0]?.headers ?? [],
      rowCount: list.length,
    }));
}

function declaredRow(
  feature: FeatureInfo,
  scenario: ScenarioInfo,
  example: OutlineExample,
  losses: DeclaredLoss[],
): DeclaredRow {
  if (example.declaredCellCount === undefined) {
    losses.push({ kind: "cell-presence-unknown", rowIndex: example.rowIndex });
  }
  const headers = example.headers;
  const cells = headers.map((header, index) => {
    const text = example.values[index] ?? "";
    const presence = cellPresence(example, index);
    return { header, text, presence, empty: presence === "present" && text === "" };
  });
  return {
    key: outlineRowKey(feature, scenario, example.rowIndex),
    fingerprint: fingerprintRow(example.headers, example.values),
    rowIndex: example.rowIndex,
    line: example.line,
    blockIndex: example.blockIndex ?? 0,
    headers,
    cells,
    exampleTags: example.tags ?? [],
    provenance: "declared",
  };
}

function cellPresence(example: OutlineExample, index: number): CellPresence {
  if (example.declaredCellCount === undefined) {
    return "unknown";
  }
  return index >= example.declaredCellCount ? "padded" : "present";
}

function noteDuplicateHeaders(blocks: readonly DeclaredBlock[], losses: DeclaredLoss[]): void {
  for (const block of blocks) {
    const seen = new Set<string>();
    const duplicated = new Set<string>();
    for (const header of block.headers) {
      if (seen.has(header)) {
        duplicated.add(header);
      }
      seen.add(header);
    }
    for (const header of duplicated) {
      const already = losses.some(
        (loss) => loss.kind === "duplicate-header" && loss.blockIndex === block.index && loss.header === header,
      );
      if (!already) {
        losses.push({ kind: "duplicate-header", blockIndex: block.index, header });
      }
    }
  }
}

function headerNames(outline: DeclaredOutline): string[] {
  const names: string[] = [];
  for (const block of outline.blocks) {
    for (const header of block.headers) {
      if (!names.includes(header)) {
        names.push(header);
      }
    }
  }
  return names;
}

function headersDiffer(blocks: readonly DeclaredBlock[]): boolean {
  if (blocks.length < 2) {
    return false;
  }
  const signature = (headers: readonly string[]): string => [...headers].sort().join("\0");
  const first = signature(blocks[0]?.headers ?? []);
  return blocks.some((block) => signature(block.headers) !== first);
}

function censusHeader(outline: DeclaredOutline, header: string): HeaderCensus {
  const counts = new Map<string, number>();
  let rowCount = 0;
  let cellCount = 0;
  let declaredEmptyCount = 0;
  let paddedCount = 0;
  for (const block of outline.blocks) {
    const indexes = block.headers.flatMap((name, index) => (name === header ? [index] : []));
    if (indexes.length === 0) {
      continue;
    }
    const rows = outline.rows.filter((row) => row.blockIndex === block.index);
    rowCount += rows.length;
    for (const row of rows) {
      for (const index of indexes) {
        const cell = row.cells[index];
        if (!cell || cell.presence === "padded") {
          paddedCount += 1;
          continue;
        }
        if (cell.presence !== "present") {
          continue;
        }
        cellCount += 1;
        if (cell.empty) {
          declaredEmptyCount += 1;
        }
        counts.set(cell.text, (counts.get(cell.text) ?? 0) + 1);
      }
    }
  }
  const distinct = [...counts.entries()]
    .map(([text, count]) => ({ text, count, empty: text === "" }))
    .sort((left, right) => right.count - left.count || compareText(left.text, right.text));
  return { header, rowCount, cellCount, distinct, declaredEmptyCount, paddedCount };
}

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function duplicateGroups(rows: readonly DeclaredRow[]): DuplicateGroup[] {
  const groups = new Map<string, number[]>();
  for (const row of rows) {
    const list = groups.get(row.fingerprint) ?? [];
    list.push(row.rowIndex);
    groups.set(row.fingerprint, list);
  }
  return [...groups.entries()]
    .filter((entry) => entry[1].length > 1)
    .map(([fingerprint, rowIndexes]) => ({ fingerprint, rowIndexes }))
    .sort((left, right) => (left.rowIndexes[0] ?? 0) - (right.rowIndexes[0] ?? 0));
}

function exampleTags(rows: readonly DeclaredRow[]): string[] {
  const tags: string[] = [];
  for (const row of rows) {
    for (const tag of row.exampleTags) {
      if (!tags.includes(tag)) {
        tags.push(tag);
      }
    }
  }
  return tags;
}

function formatHeaderLine(header: HeaderCensus, locale: PilotLocale): string {
  const name = escapeTooltipText(header.header);
  if (header.cellCount !== header.rowCount) {
    return t(locale, "tooltip.headerCells", {
      header: name,
      distinct: header.distinct.length,
      cells: header.cellCount,
      rows: header.rowCount,
    });
  }
  return t(locale, "tooltip.headerDistinct", {
    header: name,
    distinct: header.distinct.length,
    rows: header.rowCount,
  });
}

function formatDistinct(value: DistinctValue, locale: PilotLocale): string {
  const label = value.empty ? t(locale, "tooltip.emptyValue") : escapeTooltipText(value.text);
  const key = value.count === 1 ? "tooltip.valueCountOne" : "tooltip.valueCount";
  return t(locale, key, { value: label, count: value.count });
}

function blocksAndRows(blocks: number, rows: number, locale: PilotLocale): string {
  const blockText = blocks === 1 ? t(locale, "tooltip.blockOne") : t(locale, "tooltip.blocks", { count: blocks });
  const rowText = rows === 1 ? t(locale, "tooltip.censusRowOne") : t(locale, "tooltip.censusRows", { count: rows });
  return t(locale, "tooltip.blocksRowsJoin", { blocks: blockText, rows: rowText });
}

function formatCell(cell: DeclaredCell, locale: PilotLocale): string {
  if (cell.presence === "padded") {
    return t(locale, "tooltip.paddedValue");
  }
  if (cell.presence === "unknown") {
    return cell.text.length > 0 ? escapeTooltipText(cell.text) : t(locale, "tooltip.unknownValue");
  }
  return cell.empty ? t(locale, "tooltip.emptyValue") : escapeTooltipText(cell.text);
}

function formatDuplicateGroup(group: DuplicateGroup, locale: PilotLocale): string {
  const shown = group.rowIndexes.slice(0, 4).map((index) => String(index + 1));
  const extra = group.rowIndexes.length - shown.length;
  const rows = extra > 0
    ? `${shown.join(", ")} ${t(locale, "tooltip.moreDuplicateRows", { count: extra })}`
    : shown.join(", ");
  return t(locale, "tooltip.duplicateGroup", { rows });
}

function appendLosses(lines: string[], losses: readonly DeclaredLoss[], locale: PilotLocale): boolean {
  const shown = losses.slice(0, CENSUS_MAX_LOSSES);
  for (const loss of shown) {
    lines.push(formatLoss(loss, locale));
  }
  if (losses.length > shown.length) {
    lines.push(t(locale, "tooltip.moreLosses", { count: losses.length - shown.length }));
    return true;
  }
  return false;
}

function formatLoss(loss: DeclaredLoss, locale: PilotLocale): string {
  switch (loss.kind) {
    case "extra-cells-dropped":
      return t(locale, "tooltip.loss.extraCells", { row: where(loss.rowIndex, locale), count: loss.count });
    case "cells-padded":
      return t(locale, "tooltip.loss.padded", { row: where(loss.rowIndex, locale), count: loss.count });
    case "escape-not-decoded":
      return t(locale, "tooltip.loss.escape", { row: where(loss.rowIndex, locale) });
    case "duplicate-header":
      return t(locale, "tooltip.loss.duplicateHeader", {
        block: loss.blockIndex + 1,
        header: escapeTooltipText(loss.header),
      });
    case "rule-tags-unsupported":
      return t(locale, "tooltip.loss.ruleTags");
    case "cell-presence-unknown":
      return t(locale, "tooltip.loss.presenceUnknown", { row: where(loss.rowIndex, locale) });
    default: {
      const unreachable: never = loss;
      return unreachable;
    }
  }
}

function where(rowIndex: number, locale: PilotLocale): string {
  return rowIndex < 0 ? t(locale, "tooltip.loss.whereHeader") : String(rowIndex + 1);
}

function lossMentionsRow(loss: DeclaredLoss, row: DeclaredRow): boolean {
  switch (loss.kind) {
    case "extra-cells-dropped":
    case "cells-padded":
    case "escape-not-decoded":
    case "cell-presence-unknown":
      return loss.rowIndex === row.rowIndex;
    case "duplicate-header":
      return loss.blockIndex === row.blockIndex;
    case "rule-tags-unsupported":
      return false;
    default: {
      const unreachable: never = loss;
      return unreachable;
    }
  }
}
