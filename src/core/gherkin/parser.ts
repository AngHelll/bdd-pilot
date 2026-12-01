import { ExampleBlock, ExampleParseLoss, FeatureInfo, OutlineExample, ScenarioInfo } from "./model";
import { extractStepParams } from "./stepParams";

const FEATURE_RE = /^\s*(?:Feature|Característica|Funcionalidad)\s*:\s*(.*)$/i;
const SCENARIO_RE = /^\s*(?:Scenario|Escenario)\s*:\s*(.*)$/i;
const OUTLINE_RE =
  /^\s*(?:Scenario Outline|Scenario Template|Esquema del escenario)\s*:\s*(.*)$/i;
const EXAMPLES_RE =
  /^\s*(?:Examples|Scenarios|Ejemplos|Escenarios)\s*:\s*(.*)?$/i;
const RULE_RE = /^\s*(?:Rule|Regla)\s*:/i;
const TAG_RE = /(^|\s)@[^\s@]+/g;

interface OutlineParseState {
  scenario: ScenarioInfo;
  /** Set only while the current Examples table is being read. DataTables stay outside it. */
  readingExamples: boolean;
  headers: string[] | null;
  /** Tags consumed from the line immediately above the current Examples block. */
  blockTags: string[];
  /** Index of the Examples block currently being read. */
  blockIndex: number;
  stepLines: string[];
}

/**
 * Lightweight, dependency-free Gherkin parser.
 *
 * Extracts feature name + tags, scenarios / outlines (with Examples rows), and
 * line numbers. Tags on a Feature block are *not* merged into scenarios here —
 * use {@link effectiveScenarioTags} when inheritance is needed.
 */
export function parseFeature(filePath: string, content: string): FeatureInfo {
  const lines = content.split(/\r?\n/);

  const feature: FeatureInfo = {
    name: "",
    filePath,
    tags: [],
    scenarios: [],
  };

  let pendingTags: string[] = [];
  let featureSeen = false;
  let outlineState: OutlineParseState | undefined;
  let activeScenario: ScenarioInfo | undefined;
  let activeStepLines: string[] = [];
  let docFence: string | undefined;

  const finalizeScenario = (scenario: ScenarioInfo | undefined, stepLines: string[]): void => {
    if (!scenario) {
      return;
    }
    const params = extractStepParams(scenario.name, ...stepLines);
    if (params.length > 0) {
      scenario.stepParams = params;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();

    if (docFence) {
      if (line.startsWith(docFence)) {
        docFence = undefined;
      }
      continue;
    }

    if (line.length === 0 || line.startsWith("#")) {
      continue;
    }

    const openedFence = docStringFence(line);
    if (openedFence) {
      docFence = openedFence;
      continue;
    }

    if (isTagLine(line)) {
      pendingTags.push(...extractTags(line));
      continue;
    }

    if (RULE_RE.test(raw)) {
      feature.ruleTagsUnsupported = true;
    }

    const featureMatch = FEATURE_RE.exec(raw);
    if (featureMatch && !featureSeen) {
      feature.name = featureMatch[1].trim();
      feature.tags = pendingTags;
      pendingTags = [];
      featureSeen = true;
      outlineState = undefined;
      continue;
    }

    const outlineMatch = OUTLINE_RE.exec(raw);
    if (outlineMatch) {
      finalizeScenario(activeScenario, activeStepLines);
      activeStepLines = [];
      outlineState = undefined;
      feature.scenarios.push(makeScenario(outlineMatch[1], pendingTags, i + 1, true));
      activeScenario = feature.scenarios[feature.scenarios.length - 1];
      pendingTags = [];
      outlineState = {
        scenario: activeScenario,
        readingExamples: false,
        headers: null,
        blockTags: [],
        blockIndex: -1,
        stepLines: activeStepLines,
      };
      continue;
    }

    const scenarioMatch = SCENARIO_RE.exec(raw);
    if (scenarioMatch) {
      finalizeScenario(activeScenario, activeStepLines);
      activeStepLines = [];
      outlineState = undefined;
      feature.scenarios.push(makeScenario(scenarioMatch[1], pendingTags, i + 1, false));
      activeScenario = feature.scenarios[feature.scenarios.length - 1];
      pendingTags = [];
      continue;
    }

    if (outlineState) {
      outlineState.stepLines = activeStepLines;
    }
    if (isStepLine(raw)) {
      activeStepLines.push(line);
    }

    if (outlineState && EXAMPLES_RE.test(line)) {
      outlineState.blockTags = pendingTags;
      pendingTags = [];
      const inline = EXAMPLES_RE.exec(line)?.[1]?.trim();
      const inlineTable = inline && inline.includes("|") ? inline : undefined;
      const title = inline && !inline.includes("|") ? inline : undefined;
      openExamplesBlock(outlineState, title, i + 1, inlineTable);
      continue;
    }

    if (outlineState?.readingExamples && line.includes("|")) {
      parseExampleRow(outlineState, line, i + 1);
      continue;
    }

    // A step or other line ends the current Examples table and leaves the outline open.
    if (outlineState?.readingExamples) {
      outlineState.readingExamples = false;
      outlineState.headers = null;
      outlineState.blockTags = [];
    }

    pendingTags = [];
  }

  finalizeScenario(activeScenario, activeStepLines);

  if (feature.name.length === 0) {
    feature.name = fileBaseName(filePath);
  }

  return feature;
}

function openExamplesBlock(
  state: OutlineParseState,
  title: string | undefined,
  lineNumber: number,
  inlineTable: string | undefined,
): void {
  const index = state.scenario.exampleBlocks?.length ?? 0;
  const block: ExampleBlock = {
    index,
    tags: [...state.blockTags],
    headers: [],
  };
  if (title) {
    block.title = title;
  }
  if (!state.scenario.exampleBlocks) {
    state.scenario.exampleBlocks = [];
  }
  state.scenario.exampleBlocks.push(block);
  state.blockIndex = index;
  state.readingExamples = true;
  state.headers = null;
  if (inlineTable) {
    parseExampleRow(state, inlineTable, lineNumber);
  }
}

function parseExampleRow(state: OutlineParseState, line: string, lineNumber: number): void {
  const cells = parseTableRow(line);
  if (cells.length === 0) {
    return;
  }

  const block = state.scenario.exampleBlocks?.[state.blockIndex];
  if (!state.headers) {
    state.headers = cells;
    if (block) {
      block.headers = [...cells];
    }
    noteDuplicateHeaders(state.scenario, state.blockIndex, cells);
    noteEscapedPipe(state.scenario, -1, line);
    return;
  }

  const headers = state.headers;
  const declaredCellCount = cells.length;
  const values = headers.map((_, idx) => cells[idx] ?? "");
  const rowIndex = state.scenario.examples?.length ?? 0;
  if (declaredCellCount < headers.length) {
    pushLoss(state.scenario, {
      kind: "cells-padded",
      rowIndex,
      count: headers.length - declaredCellCount,
    });
  } else if (declaredCellCount > headers.length) {
    pushLoss(state.scenario, {
      kind: "extra-cells-dropped",
      rowIndex,
      count: declaredCellCount - headers.length,
    });
  }
  noteEscapedPipe(state.scenario, rowIndex, line);
  const example: OutlineExample = {
    rowIndex,
    line: lineNumber,
    headers: [...headers],
    values,
    label: buildExampleLabel(headers, values),
    tags: [...state.blockTags],
    blockIndex: state.blockIndex,
    declaredCellCount,
  };

  if (!state.scenario.examples) {
    state.scenario.examples = [];
  }
  state.scenario.examples.push(example);
}

function noteDuplicateHeaders(scenario: ScenarioInfo, blockIndex: number, headers: readonly string[]): void {
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const header of headers) {
    if (seen.has(header)) {
      duplicated.add(header);
    }
    seen.add(header);
  }
  for (const header of duplicated) {
    pushLoss(scenario, { kind: "duplicate-header", blockIndex, header });
  }
}

function noteEscapedPipe(scenario: ScenarioInfo, rowIndex: number, rawLine: string): void {
  if (rawLine.includes("\\|")) {
    pushLoss(scenario, { kind: "escape-not-decoded", rowIndex });
  }
}

function pushLoss(scenario: ScenarioInfo, loss: ExampleParseLoss): void {
  if (!scenario.parseLosses) {
    scenario.parseLosses = [];
  }
  scenario.parseLosses.push(loss);
}

export function parseTableRow(line: string): string[] {
  if (!line.includes("|")) {
    return [];
  }
  const parts = line.split("|").map((cell) => cell.trim());
  if (parts.length >= 2 && parts[0] === "" && parts[parts.length - 1] === "") {
    return parts.slice(1, -1);
  }
  return parts.filter((cell) => cell.length > 0);
}

export function buildExampleLabel(headers: string[], values: string[]): string {
  const pairs = headers
    .map((header, idx) => ({ header, value: (values[idx] ?? "").trim() }))
    .filter((pair) => pair.header.length > 0 && pair.value.length > 0);

  if (pairs.length === 0) {
    return "row";
  }
  if (pairs.length === 1) {
    return `${pairs[0].header}=${pairs[0].value}`;
  }
  if (pairs.length === 2) {
    return `${pairs[0].header}=${pairs[0].value}, ${pairs[1].header}=${pairs[1].value}`;
  }
  return `${pairs[0].header}=${pairs[0].value}, ${pairs[1].header}=${pairs[1].value} +${pairs.length - 2}`;
}

function docStringFence(line: string): string | undefined {
  if (line.startsWith('"""')) {
    return '"""';
  }
  if (line.startsWith("```")) {
    return "```";
  }
  return undefined;
}

function isStepLine(raw: string): boolean {
  return /^\s*(?:Given|When|Then|And|But|\*|Dado|Cuando|Entonces|Y|Pero)\s+/i.test(raw);
}

function makeScenario(
  name: string,
  tags: string[],
  line: number,
  isOutline: boolean,
): ScenarioInfo {
  return { name: name.trim(), tags: [...tags], line, isOutline };
}

function isTagLine(line: string): boolean {
  return line.startsWith("@") && line.replace(TAG_RE, "").trim().length === 0;
}

export function extractTags(line: string): string[] {
  const matches = line.match(TAG_RE) || [];
  return matches.map((t) => t.trim().replace(/^@/, "")).filter((t) => t.length > 0);
}

function fileBaseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  const last = parts[parts.length - 1] || filePath;
  return last.replace(/\.feature$/i, "");
}
