import * as fs from "fs";
import * as path from "path";
import { canonicalize } from "../project/pathOwnership";
import { FrozenLeaf } from "./frozenCatalog";
import type { ReconciliationReason } from "./reconciliation";
import { TestResult } from "./trxParser";

/**
 * How a sibling `.feature.cs` relates to the feature discovered now.
 * `admitted` is title-and-path correspondence only. It is not source review,
 * not artifact freshness, and not proof that this file produced the assembly.
 */
export type GeneratedAdmission = "absent" | "admitted" | "contradictory" | "uninterpretable";

export interface GeneratedMethod {
  name: string;
  displayName: string;
  parameters: readonly string[];
  rows: readonly GeneratedRow[];
}

export interface GeneratedRow {
  cells: readonly (string | null)[];
}

export interface GeneratedFeature {
  featurePath: string;
  admission: GeneratedAdmission;
  fullClass?: string;
  methods: readonly GeneratedMethod[];
}

export interface GeneratedEvidence {
  features: readonly GeneratedFeature[];
}

export interface GeneratedLoadTiming {
  filesConsidered: number;
  filesRead: number;
  bytesRead: number;
  locateMs: number;
  readMs: number;
  parseMs: number;
  totalMs: number;
}

export interface GeneratedFeatureInput {
  filePath: string;
  name: string;
  scenarioNames: readonly string[];
}

export const GENERATED_LIMITS = {
  maxFiles: 2000,
  maxBytes: 1_048_576,
} as const;

interface LoadInput {
  projectDir: string;
  features: readonly GeneratedFeatureInput[];
  signal?: AbortSignal;
  limits?: { maxFiles: number; maxBytes: number };
}

type Token =
  | { kind: "pos"; value: string | null }
  | { kind: "name"; name: string; value: string | null };

export type ObservedArguments =
  | { kind: "none" }
  | { kind: "malformed" }
  | { kind: "conflict" }
  | { kind: "positional"; values: readonly (string | null)[] }
  | { kind: "named"; values: readonly { name: string; value: string | null }[] };

export type GeneratedDecision =
  | { kind: "skip" }
  | { kind: "block"; reason: Extract<ReconciliationReason, "generated-contradictory" | "generated-uninterpretable"> }
  | { kind: "leaf"; leaf: FrozenLeaf }
  | { kind: "ambiguous"; leaves: readonly FrozenLeaf[]; reason: "row-unseparated" | "multiplicity" }
  | { kind: "withhold" };

interface ParsedSource {
  folder?: string;
  title?: string;
  featureFile?: string;
  fullClass?: string;
  methods: GeneratedMethod[];
  uninterpretable: boolean;
}

export function loadGeneratedIdentity(input: LoadInput): { evidence: GeneratedEvidence; timing: GeneratedLoadTiming } {
  const started = performance.now();
  const limits = input.limits ?? GENERATED_LIMITS;
  const root = canonicalize(path.resolve(input.projectDir));
  const ordered = [...input.features].sort((left, right) => (left.filePath < right.filePath ? -1 : left.filePath > right.filePath ? 1 : 0));
  const timing: GeneratedLoadTiming = {
    filesConsidered: ordered.length,
    filesRead: 0,
    bytesRead: 0,
    locateMs: 0,
    readMs: 0,
    parseMs: 0,
    totalMs: 0,
  };
  const features: GeneratedFeature[] = [];
  ordered.forEach((feature, index) => {
    if (input.signal?.aborted || !root || index >= limits.maxFiles) {
      features.push(record(feature.filePath, "uninterpretable"));
      return;
    }
    const located = performance.now();
    const sibling = `${feature.filePath}.cs`;
    let real: string | undefined;
    try {
      const stat = fs.lstatSync(sibling);
      if (!stat.isFile() && !stat.isSymbolicLink()) {
        timing.locateMs += performance.now() - located;
        features.push(record(feature.filePath, "uninterpretable"));
        return;
      }
      real = canonicalize(sibling);
    } catch {
      timing.locateMs += performance.now() - located;
      features.push(record(feature.filePath, "absent"));
      return;
    }
    timing.locateMs += performance.now() - located;
    if (!real || !isInside(root, real)) {
      features.push(record(feature.filePath, "uninterpretable"));
      return;
    }
    let size = 0;
    try {
      size = fs.statSync(real).size;
    } catch {
      features.push(record(feature.filePath, "uninterpretable"));
      return;
    }
    if (size <= 0 || size > limits.maxBytes) {
      features.push(record(feature.filePath, "uninterpretable"));
      return;
    }
    const readAt = performance.now();
    let text: string;
    try {
      text = fs.readFileSync(real, "utf8");
    } catch {
      timing.readMs += performance.now() - readAt;
      features.push(record(feature.filePath, "uninterpretable"));
      return;
    }
    timing.readMs += performance.now() - readAt;
    timing.filesRead += 1;
    timing.bytesRead += Buffer.byteLength(text);
    const parseAt = performance.now();
    const parsed = parseGeneratedSource(text);
    timing.parseMs += performance.now() - parseAt;
    features.push(admit(feature, parsed));
  });
  collapseDuplicateClasses(features);
  timing.totalMs = performance.now() - started;
  return { evidence: { features }, timing };
}

export function correlateGenerated(
  result: TestResult,
  catalog: readonly FrozenLeaf[],
  evidence: GeneratedEvidence | undefined,
): GeneratedDecision {
  if (!evidence || !result.compiled) {
    return { kind: "skip" };
  }
  const className = result.compiled.className;
  const owners = evidence.features.filter((feature) => feature.fullClass === className);
  const blocked = owners.filter((feature) => feature.admission === "contradictory" || feature.admission === "uninterpretable");
  if (blocked.length > 0) {
    return {
      kind: "block",
      reason: blocked.some((feature) => feature.admission === "contradictory") ? "generated-contradictory" : "generated-uninterpretable",
    };
  }
  const admitted = owners.filter((feature) => feature.admission === "admitted");
  if (admitted.length === 0) {
    return { kind: "skip" };
  }
  if (admitted.length > 1) {
    return { kind: "block", reason: "generated-uninterpretable" };
  }
  const owner = admitted[0]!;
  const methodName = bareMethodName(result.compiled.method);
  const method = methodName ? owner.methods.filter((item) => item.name === methodName) : [];
  if (!methodName || method.length !== 1) {
    return { kind: "withhold" };
  }
  const generated = method[0]!;
  const leaves = catalog.filter((leaf) => leaf.featurePath === owner.featurePath && leaf.scenarioName === generated.displayName);
  const scenarioLeaves = leaves.filter((leaf) => leaf.rowIndex === undefined);
  const rowLeaves = leaves.filter((leaf) => leaf.rowIndex !== undefined);
  if (rowLeaves.length === 0) {
    return scenarioLeaves.length === 1 ? { kind: "leaf", leaf: scenarioLeaves[0]! } : { kind: "withhold" };
  }
  const observed = observedArguments(result.testName, result.compiled.method);
  if (observed.kind === "malformed" || observed.kind === "conflict" || observed.kind === "none") {
    return { kind: "ambiguous", leaves: rowLeaves, reason: "row-unseparated" };
  }
  const business = businessCells(generated.parameters, observed);
  if (!business) {
    return { kind: "ambiguous", leaves: rowLeaves, reason: "row-unseparated" };
  }
  const generatedHits = generated.rows.filter((row) => sameCells(businessCellsFromRow(generated.parameters, row.cells), business));
  if (generatedHits.length !== 1) {
    return { kind: "ambiguous", leaves: rowLeaves, reason: "row-unseparated" };
  }
  const exampleHits = rowLeaves.filter((leaf) => sameCells(leaf.values, business));
  if (exampleHits.length !== 1) {
    return { kind: "ambiguous", leaves: exampleHits.length > 0 ? exampleHits : rowLeaves, reason: "row-unseparated" };
  }
  return { kind: "leaf", leaf: exampleHits[0]! };
}

export function blockedFeaturePaths(evidence: GeneratedEvidence | undefined): ReadonlyMap<string, "generated-contradictory" | "generated-uninterpretable"> {
  const blocked = new Map<string, "generated-contradictory" | "generated-uninterpretable">();
  for (const feature of evidence?.features ?? []) {
    if (feature.admission === "contradictory" || feature.admission === "uninterpretable") {
      blocked.set(feature.featurePath, feature.admission === "contradictory" ? "generated-contradictory" : "generated-uninterpretable");
    }
  }
  return blocked;
}

export function parseGeneratedSource(text: string): ParsedSource {
  const info = text.match(/FeatureInfo\(\s*new global::System\.Globalization\.CultureInfo\("[^"]*"\)\s*,\s*"((?:\\.|[^"\\])*)"\s*,\s*"((?:\\.|[^"\\])*)"/);
  const featureFile = (text.match(/#line\s+\d+\s+"([^"]+\.feature)"/) ?? [])[1];
  const namespace = text.match(/^\s*namespace\s+([A-Za-z_][A-Za-z0-9_.]*)\s*(?:;|\{)/m)?.[1];
  const classes = [...text.matchAll(/partial\s+class\s+([A-Za-z_][A-Za-z0-9_]*)/g)].map((match) => match[1]!);
  const uniqueClasses = [...new Set(classes)];
  const methods: GeneratedMethod[] = [];
  let displayName: string | undefined;
  let rows: GeneratedRow[] = [];
  let sawTest = false;
  let broken = false;
  for (const line of text.split("\n")) {
    if (/(?:Fact|Theory|Test|TestMethod)Attribute\(/.test(line) && !/TestClass|TestCleanup|TestInitialize|ClassInitialize|ClassCleanup/.test(line)) {
      sawTest = true;
      const positional = line.match(/TestMethodAttribute\("((?:\\.|[^"\\])*)"\)/);
      const named = line.match(/(?:DisplayName|Description|TestName)="((?:\\.|[^"\\])*)"/);
      const title = positional?.[1] ?? named?.[1];
      if (title !== undefined) {
        displayName = unescapeSource(title);
      }
    }
    if (sawTest && displayName === undefined) {
      const described = line.match(/DescriptionAttribute\("((?:\\.|[^"\\])*)"\)/);
      if (described) {
        displayName = unescapeSource(described[1]!);
      }
    }
    const data = line.match(/(?:InlineData|TestCase|DataRow)Attribute\((.*)\)\s*\]/);
    if (data) {
      const parsed = parseAttributeArguments(data[1]!);
      if (!parsed) {
        broken = true;
      } else {
        rows.push({ cells: parsed.cells });
      }
    }
    const method = line.match(/\b(?:Task|void)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/);
    if (!method) {
      continue;
    }
    if (sawTest) {
      const parameters = parameterNames(method[2]!);
      if (!displayName || !parameters) {
        broken = true;
      } else if (!/Setup|TearDown|Initialize|Cleanup|Dispose/.test(method[1]!)) {
        methods.push({ name: method[1]!, displayName, parameters, rows });
      }
    }
    sawTest = false;
    displayName = undefined;
    rows = [];
  }
  const fullClass = namespace && uniqueClasses.length === 1 ? `${namespace}.${uniqueClasses[0]}` : undefined;
  return {
    ...(info ? { folder: unescapeSource(info[1]!), title: unescapeSource(info[2]!) } : {}),
    ...(featureFile ? { featureFile } : {}),
    ...(fullClass ? { fullClass } : {}),
    methods,
    uninterpretable: broken || !info || !featureFile || !fullClass || methods.some((method) => method.displayName.length === 0),
  };
}

export function observedArguments(testName: string, compiledMethod: string): ObservedArguments {
  const fromName = parseObservedCall(testName);
  const fromMethod = parseObservedCall(compiledMethod);
  if (fromName.kind === "malformed" || fromMethod.kind === "malformed") {
    return { kind: "malformed" };
  }
  if (fromName.kind === "none") {
    return fromMethod;
  }
  if (fromMethod.kind === "none") {
    return fromName;
  }
  if (fromName.kind !== fromMethod.kind || JSON.stringify(argumentValues(fromName)) !== JSON.stringify(argumentValues(fromMethod))) {
    return { kind: "conflict" };
  }
  return fromName;
}

function record(featurePath: string, admission: GeneratedAdmission): GeneratedFeature {
  return { featurePath, admission, methods: [] };
}

function admit(feature: GeneratedFeatureInput, parsed: ParsedSource): GeneratedFeature {
  if (parsed.uninterpretable || !parsed.fullClass || !parsed.featureFile || parsed.folder === undefined || parsed.title === undefined) {
    return { featurePath: feature.filePath, admission: "uninterpretable", ...(parsed.fullClass ? { fullClass: parsed.fullClass } : {}), methods: [] };
  }
  const baseName = path.basename(feature.filePath);
  const folderOk = parsed.folder.length === 0 || feature.filePath.replaceAll("\\", "/").includes(`/${parsed.folder}/`);
  const titles = [...parsed.methods.map((method) => method.displayName)].sort();
  const scenarios = [...feature.scenarioNames].sort();
  const sameTitles = titles.length === scenarios.length && titles.every((title, index) => title === scenarios[index]);
  if (parsed.featureFile !== baseName || parsed.title !== feature.name || !folderOk || !sameTitles) {
    return { featurePath: feature.filePath, admission: "contradictory", fullClass: parsed.fullClass, methods: [] };
  }
  return { featurePath: feature.filePath, admission: "admitted", fullClass: parsed.fullClass, methods: parsed.methods };
}

function collapseDuplicateClasses(features: GeneratedFeature[]): void {
  const byClass = new Map<string, GeneratedFeature[]>();
  for (const feature of features) {
    if (feature.admission !== "admitted" || !feature.fullClass) {
      continue;
    }
    const list = byClass.get(feature.fullClass) ?? [];
    list.push(feature);
    byClass.set(feature.fullClass, list);
  }
  for (const list of byClass.values()) {
    if (list.length < 2) {
      continue;
    }
    for (const feature of list) {
      feature.admission = "uninterpretable";
      feature.methods = [];
    }
  }
}

function isInside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  if (!relative || relative === ".") {
    return false;
  }
  return !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
}

function unescapeSource(value: string): string {
  return value.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
}

function parameterNames(list: string): string[] | undefined {
  if (list.includes("(") || list.includes(")")) {
    return undefined;
  }
  if (list.trim().length === 0) {
    return [];
  }
  const names: string[] = [];
  for (const part of list.split(",")) {
    const token = part.trim().split(/\s+/).pop()?.replace(/^@/, "");
    if (!token || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(token)) {
      return undefined;
    }
    names.push(token);
  }
  return names;
}

function bareMethodName(method: string): string | undefined {
  const parsed = splitCall(method);
  const head = parsed.kind === "none" ? method.trim() : parsed.kind === "call" ? parsed.head.trim() : undefined;
  return head && /^[A-Za-z_][A-Za-z0-9_]*$/.test(head) ? head : undefined;
}

function businessCells(parameters: readonly string[], observed: ObservedArguments): string[] | undefined {
  if (observed.kind === "named") {
    const used = new Set<string>();
    const cells: string[] = [];
    for (const name of parameters) {
      const found = observed.values.find((value) => value.name === name);
      if (found) {
        used.add(name);
      }
      if (isInfrastructure(name)) {
        continue;
      }
      if (!found || found.value === null) {
        return undefined;
      }
      cells.push(found.value);
    }
    if (observed.values.some((value) => !used.has(value.name))) {
      return undefined;
    }
    return cells;
  }
  if (observed.kind !== "positional") {
    return undefined;
  }
  if (observed.values.length > parameters.length) {
    return undefined;
  }
  const missing = parameters.slice(observed.values.length);
  if (missing.some((name) => !isInfrastructure(name))) {
    return undefined;
  }
  const cells: string[] = [];
  for (let index = 0; index < observed.values.length; index++) {
    if (isInfrastructure(parameters[index]!)) {
      continue;
    }
    const value = observed.values[index];
    if (value === null) {
      return undefined;
    }
    cells.push(value);
  }
  return cells;
}

function businessCellsFromRow(parameters: readonly string[], cells: readonly (string | null)[]): string[] | undefined {
  return businessCells(parameters, { kind: "positional", values: cells });
}

function isInfrastructure(name: string): boolean {
  return name.includes("pickle") || name === "exampleTags";
}

function sameCells(left: readonly (string | null)[] | undefined, right: readonly string[]): boolean {
  if (!left || left.length !== right.length) {
    return false;
  }
  return left.every((cell, index) => cell === right[index]);
}

function argumentValues(args: ObservedArguments): readonly (string | null)[] | undefined {
  if (args.kind === "positional") {
    return args.values;
  }
  if (args.kind === "named") {
    return args.values.map((value) => value.value);
  }
  return undefined;
}

function parseObservedCall(text: string): ObservedArguments {
  const call = splitCall(text);
  if (call.kind === "none") {
    return { kind: "none" };
  }
  if (call.kind === "malformed") {
    return { kind: "malformed" };
  }
  const tokens = tokenize(call.args, detectMode(call.args));
  if (!tokens) {
    return { kind: "malformed" };
  }
  if (tokens.length === 0) {
    return { kind: "positional", values: [] };
  }
  if (tokens.every((token) => token.kind === "name")) {
    return {
      kind: "named",
      values: tokens.map((token) => ({ name: token.kind === "name" ? token.name : "", value: token.value })),
    };
  }
  if (tokens.every((token) => token.kind === "pos")) {
    return { kind: "positional", values: tokens.map((token) => token.value) };
  }
  return { kind: "malformed" };
}

function parseAttributeArguments(inner: string): { cells: (string | null)[] } | undefined {
  const tokens = tokenize(inner, "code");
  if (!tokens) {
    return undefined;
  }
  const cells: (string | null)[] = [];
  for (const token of tokens) {
    if (token.kind === "pos") {
      cells.push(token.value);
      continue;
    }
    if (token.name !== "DisplayName" || token.value === null) {
      return undefined;
    }
  }
  return { cells };
}

function detectMode(inner: string): "named" | "quoted" | "unquoted" {
  return scanMode(inner, false);
}

function scanMode(inner: string, code: boolean): "named" | "quoted" | "unquoted" {
  let quote = false;
  let escape = false;
  let depth = 0;
  let named = false;
  let unquoted = false;
  for (let index = 0; index < inner.length; index++) {
    const char = inner[index]!;
    if (quote) {
      if (escape) {
        escape = false;
        continue;
      }
      if (char === "\\") {
        escape = true;
        continue;
      }
      if (char === '"') {
        quote = false;
      }
      continue;
    }
    if (char === '"') {
      quote = true;
      continue;
    }
    if (char === "(") {
      depth += 1;
      continue;
    }
    if (char === ")") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth > 0) {
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      const name = readIdentifier(inner, index);
      let cursor = index + name.length;
      while (inner[cursor] === " ") {
        cursor += 1;
      }
      if (inner[cursor] === ":" || inner[cursor] === "=") {
        named = true;
      } else if (!code && name !== "null" && name !== "new") {
        unquoted = true;
      }
      index = cursor - 1;
    } else if (!code && !/[\s,:=]/.test(char) && char !== "[" && char !== "]") {
      unquoted = true;
    }
    if (code && named) {
      return "named";
    }
  }
  if (named && !unquoted) {
    return "named";
  }
  if (unquoted && !named) {
    return "unquoted";
  }
  if (named && unquoted) {
    return "unquoted";
  }
  return "quoted";
}

function tokenize(inner: string, mode: "named" | "quoted" | "unquoted" | "code"): Token[] | undefined {
  const resolved = mode === "code" ? scanMode(inner, true) : mode;
  const tokens: Token[] = [];
  let index = 0;
  const unquoted = resolved === "unquoted";
  while (index < inner.length) {
    if (!unquoted) {
      index = skipSpace(inner, index);
    }
    if (index >= inner.length) {
      break;
    }
    const name = readIdentifier(inner, index);
    if (name.length > 0) {
      let cursor = index + name.length;
      const afterName = unquoted ? cursor : skipSpace(inner, cursor);
      if (!unquoted && (inner[afterName] === ":" || inner[afterName] === "=")) {
        cursor = skipSpace(inner, afterName + 1);
        const value = readValue(inner, cursor, false);
        if (!value) {
          return undefined;
        }
        tokens.push({ kind: "name", name, value: value.value });
        index = value.next;
      } else if (name === "null" && (unquoted ? boundary(inner, cursor) : boundary(inner, afterName))) {
        tokens.push({ kind: "pos", value: null });
        index = unquoted ? cursor : afterName;
      } else if (name === "new" && !unquoted) {
        const value = readBare(inner, index);
        if (value.next === index) {
          return undefined;
        }
        tokens.push({ kind: "pos", value: null });
        index = value.next;
      } else if (unquoted) {
        const value = readBare(inner, index);
        if (value.next === index) {
          return undefined;
        }
        tokens.push({ kind: "pos", value: value.value });
        index = value.next;
      } else {
        return undefined;
      }
    } else if (inner[index] === '"') {
      const value = readValue(inner, index, false);
      if (!value || value.value === null) {
        return undefined;
      }
      tokens.push({ kind: "pos", value: value.value });
      index = value.next;
    } else if (inner[index] === "[") {
      const value = readBracket(inner, index);
      if (!value) {
        return undefined;
      }
      tokens.push({ kind: "pos", value: value.value });
      index = value.next;
    } else if (unquoted) {
      const value = readBare(inner, index);
      tokens.push({ kind: "pos", value: value.value });
      index = value.next;
    } else {
      return undefined;
    }
    if (!unquoted) {
      index = skipSpace(inner, index);
    }
    if (index >= inner.length) {
      break;
    }
    if (inner[index] !== ",") {
      return undefined;
    }
    index += 1;
  }
  if (inner.trim().endsWith(",")) {
    return undefined;
  }
  return tokens;
}

function readBare(text: string, start: number): { value: string; next: number } {
  let index = start;
  let depth = 0;
  let bracket = 0;
  while (index < text.length) {
    const char = text[index]!;
    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      if (depth === 0) {
        break;
      }
      depth -= 1;
    } else if (char === "[") {
      bracket += 1;
    } else if (char === "]") {
      if (bracket === 0) {
        break;
      }
      bracket -= 1;
    } else if (char === "," && depth === 0 && bracket === 0) {
      break;
    } else if (char === '"') {
      break;
    }
    index += 1;
  }
  return { value: text.slice(start, index), next: index };
}

function readValue(text: string, start: number, bare: boolean): { value: string | null; next: number } | undefined {
  if (text[start] === '"') {
    let value = "";
    let index = start + 1;
    while (index < text.length) {
      const char = text[index]!;
      if (char === "\\") {
        const next = text[index + 1];
        if (next !== '"' && next !== "\\") {
          return undefined;
        }
        value += next;
        index += 2;
        continue;
      }
      if (char === '"') {
        return { value, next: index + 1 };
      }
      value += char;
      index += 1;
    }
    return undefined;
  }
  if (text.startsWith("null", start) && boundary(text, start + 4)) {
    return { value: null, next: start + 4 };
  }
  if (text[start] === "[") {
    return readBracket(text, start);
  }
  if (!bare) {
    return undefined;
  }
  return readBare(text, start);
}

function readBracket(text: string, start: number): { value: string; next: number } | undefined {
  let depth = 0;
  let quote = false;
  let escape = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index]!;
    if (quote) {
      if (escape) {
        escape = false;
        continue;
      }
      if (char === "\\") {
        escape = true;
        continue;
      }
      if (char === '"') {
        quote = false;
      }
      continue;
    }
    if (char === '"') {
      quote = true;
      continue;
    }
    if (char === "[") {
      depth += 1;
    } else if (char === "]") {
      depth -= 1;
      if (depth === 0) {
        return { value: text.slice(start, index + 1), next: index + 1 };
      }
    }
  }
  return undefined;
}

function splitCall(text: string): { kind: "none" } | { kind: "malformed" } | { kind: "call"; head: string; args: string } {
  if (!text.includes("(")) {
    return { kind: "none" };
  }
  let depth = 0;
  let start = -1;
  let quote = false;
  let escape = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quote) {
      if (escape) {
        escape = false;
        continue;
      }
      if (char === "\\") {
        escape = true;
        continue;
      }
      if (char === '"') {
        quote = false;
      }
      continue;
    }
    if (char === '"') {
      quote = true;
      continue;
    }
    if (char === "(") {
      if (depth === 0) {
        start = index;
      }
      depth += 1;
      continue;
    }
    if (char === ")") {
      depth -= 1;
      if (depth < 0) {
        return { kind: "malformed" };
      }
      if (depth === 0 && start >= 0) {
        if (text.slice(index + 1).trim().length > 0) {
          return { kind: "malformed" };
        }
        return { kind: "call", head: text.slice(0, start), args: text.slice(start + 1, index) };
      }
    }
  }
  return { kind: "malformed" };
}

function readIdentifier(text: string, start: number): string {
  const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(start));
  return match?.[0] ?? "";
}

function boundary(text: string, index: number): boolean {
  return index >= text.length || /[\s,:]/.test(text[index]!) || text[index] === "=";
}

function skipSpace(text: string, index: number): number {
  while (text[index] === " ") {
    index += 1;
  }
  return index;
}
