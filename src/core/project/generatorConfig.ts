/**
 * Two classifiers of the project-adjacent reqnroll.json.
 * `legacyReqnrollConfigIsCustom` is the frozen v1.88.0 boolean.
 * `classifyReqnrollConfig` is the capability verdict. It is not a version ceiling.
 */

const RUNTIME_OUTCOMES = new Set(["Pending", "Inconclusive", "Ignore", "Error"]);
const OBSOLETE = new Set(["None", "Warn", "Pending", "Error"]);
const SKELETONS = new Set([
  "AsyncCucumberExpressionAttribute",
  "AsyncRegexAttribute",
  "CucumberExpressionAttribute",
  "RegexAttribute",
  "MethodNameUnderscores",
  "MethodNamePascalCase",
  "MethodNameRegex",
]);
const TRAITS = new Set(["None", "MsBuildGeneration", "XUnitAdapter", "DesignTimeFeatureFileGeneration"]);
const GHERKIN_BOOL = [
  "indentFeatureChildren",
  "indentRuleChildren",
  "indentSteps",
  "indentAndSteps",
  "indentDataTable",
  "indentDocString",
  "indentExamples",
  "indentExamplesTable",
  "tableCellRightAlignNumericContent",
] as const;

/**
 * v1.88.0 boolean. Production admission uses `classifyReqnrollConfig`.
 * The diagnostic script must keep matching this function.
 */
export function legacyReqnrollConfigIsCustom(body: string | undefined): boolean {
  if (body === undefined) {
    return false;
  }
  if (!body.trim()) {
    return true;
  }
  let json: unknown;
  try {
    json = JSON.parse(body) as unknown;
  } catch {
    return true;
  }
  return configValueIsCustom(json);
}

export function configValueIsCustom(json: unknown): boolean {
  if (!isRecord(json)) {
    return true;
  }
  for (const key of Object.keys(json)) {
    if (!sectionIsKnown(key, json[key])) {
      return true;
    }
  }
  return false;
}

function sectionIsKnown(key: string, value: unknown): boolean {
  switch (key) {
    case "$schema":
      return typeof value === "string";
    case "language":
      return languageIsKnown(value);
    case "generator":
      return generatorIsKnown(value);
    case "runtime":
      return runtimeIsKnown(value);
    case "trace":
      return traceIsKnown(value);
    case "bindingAssemblies":
      return bindingAssembliesAreKnown(value);
    case "formatters":
      return formattersAreKnown(value);
    case "ide":
      return ideIsKnown(value);
    default:
      return false;
  }
}

function languageIsKnown(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if ((key !== "feature" && key !== "binding") || typeof value[key] !== "string") {
      return false;
    }
  }
  return true;
}

function generatorIsKnown(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  if (Object.prototype.hasOwnProperty.call(value, "allowRowTests")) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (key === "allowDebugGeneratedFiles" || key === "disableFriendlyTestNames") {
      if (typeof value[key] !== "boolean") {
        return false;
      }
      continue;
    }
    if (key === "addNonParallelizableMarkerForTags") {
      if (!isStringArray(value[key])) {
        return false;
      }
      continue;
    }
    return false;
  }
  return true;
}

function runtimeIsKnown(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (key === "missingOrPendingStepsOutcome" && typeof value[key] === "string" && RUNTIME_OUTCOMES.has(value[key])) {
      continue;
    }
    if (key === "obsoleteBehavior" && typeof value[key] === "string" && OBSOLETE.has(value[key])) {
      continue;
    }
    if (key === "stopAtFirstError" && typeof value[key] === "boolean") {
      continue;
    }
    return false;
  }
  return true;
}

function traceIsKnown(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (key === "stepDefinitionSkeletonStyle" && typeof value[key] === "string" && SKELETONS.has(value[key])) {
      continue;
    }
    if (key === "coloredOutput" && typeof value[key] === "boolean") {
      continue;
    }
    return false;
  }
  return true;
}

function bindingAssembliesAreKnown(value: unknown): boolean {
  if (!Array.isArray(value)) {
    return false;
  }
  return value.every((item) => {
    if (!isRecord(item)) {
      return false;
    }
    const keys = Object.keys(item);
    return keys.length === 1 && keys[0] === "assembly" && typeof item.assembly === "string";
  });
}

function formattersAreKnown(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (key !== "html" && key !== "message") {
      return false;
    }
    const formatter = value[key];
    if (!isRecord(formatter)) {
      return false;
    }
    for (const setting of Object.keys(formatter)) {
      if (setting !== "outputFilePath" || typeof formatter[setting] !== "string") {
        return false;
      }
    }
  }
  return true;
}

function ideIsKnown(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (key === "reqnroll" && reqnrollIdeIsKnown(value[key])) {
      continue;
    }
    if (key === "traceability" && traceabilityIsKnown(value[key])) {
      continue;
    }
    if (key === "editor" && editorIsKnown(value[key])) {
      continue;
    }
    if (key === "bindingDiscovery" && bindingDiscoveryIsKnown(value[key])) {
      continue;
    }
    return false;
  }
  return true;
}

function reqnrollIdeIsKnown(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (key === "isReqnrollProject" && typeof value[key] === "boolean") {
      continue;
    }
    if (key === "configFilePath" && typeof value[key] === "string") {
      continue;
    }
    if (key === "version" && typeof value[key] === "string" && /^(?:\.?[0-9]+){2,}(?:-[-a-z0-9]*)?$/.test(value[key])) {
      continue;
    }
    if (key === "traits" && Array.isArray(value[key]) && value[key].every((item) => typeof item === "string" && TRAITS.has(item))) {
      continue;
    }
    return false;
  }
  return true;
}

function traceabilityIsKnown(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (keys.some((key) => key !== "tagLinks")) {
    return false;
  }
  const links = value.tagLinks;
  if (links === undefined) {
    return true;
  }
  if (!Array.isArray(links)) {
    return false;
  }
  return links.every((link) => {
    if (!isRecord(link)) {
      return false;
    }
    const linkKeys = Object.keys(link);
    return (
      linkKeys.length === 2 &&
      typeof link.tagPattern === "string" &&
      typeof link.urlTemplate === "string"
    );
  });
}

function editorIsKnown(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (key === "showStepCompletionAfterStepKeywords" && typeof value[key] === "boolean") {
      continue;
    }
    if (key === "gherkinFormat" && gherkinFormatIsKnown(value[key])) {
      continue;
    }
    return false;
  }
  return true;
}

function gherkinFormatIsKnown(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if ((GHERKIN_BOOL as readonly string[]).includes(key) && typeof value[key] === "boolean") {
      continue;
    }
    if (key === "tableCellPaddingSize" && Number.isInteger(value[key])) {
      continue;
    }
    return false;
  }
  return true;
}

function bindingDiscoveryIsKnown(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.every((key) => key === "connectorPath" && typeof value[key] === "string");
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Admission of the project-adjacent reqnroll.json.
 * This is not evidence that the generator read that file.
 * Rules are properties of the Reqnroll model measured at 3.3.4.
 * They are not a version ceiling and not an xUnit-only contract.
 */
export type ConfigAdmission = "admitted" | "restricted" | "unknown" | "invalid";

export type ConfigCause = "identity" | "unknown" | "invalid" | "case-collision";

export interface GeneratorConfigVerdict {
  admission: ConfigAdmission;
  /** Empty when the document is admitted. */
  causes: readonly ConfigCause[];
  /** Public identity key. Absent for private or unknown keys. */
  property?: "generator.allowRowTests";
}

const ADMITTED_VERDICT: GeneratorConfigVerdict = { admission: "admitted", causes: [] };

const TOP_LEVEL = ["$schema", "language", "generator", "runtime", "trace", "bindingAssemblies", "stepAssemblies", "bindingCulture", "formatters", "ide"];
const LANGUAGE_KEYS = ["feature", "binding"];
const GENERATOR_KEYS = ["allowDebugGeneratedFiles", "allowRowTests", "addNonParallelizableMarkerForTags", "disableFriendlyTestNames"];
const RUNTIME_KEYS = ["missingOrPendingStepsOutcome", "obsoleteBehavior", "stopAtFirstError", "dependencies"];
const DEPENDENCY_KEYS = ["type", "as", "name"];
const TRACE_KEYS = ["stepDefinitionSkeletonStyle", "coloredOutput", "traceSuccessfulSteps", "traceTimings", "minTracedDuration"];
const ASSEMBLY_KEYS = ["assembly"];
const CULTURE_KEYS = ["name"];
const IDE_KEYS = ["reqnroll", "traceability", "editor", "bindingDiscovery"];
const REQNROLL_IDE_KEYS = ["isReqnrollProject", "configFilePath", "version", "traits"];
const TRACEABILITY_KEYS = ["tagLinks"];
const TAG_LINK_KEYS = ["tagPattern", "urlTemplate"];
const EDITOR_KEYS = ["showStepCompletionAfterStepKeywords", "gherkinFormat"];
const DISCOVERY_KEYS = ["connectorPath"];

export function classifyReqnrollConfig(body: string | undefined): GeneratorConfigVerdict {
  if (body === undefined) {
    return ADMITTED_VERDICT;
  }
  const prepared = stripJsonComments(body);
  if (!prepared.trim()) {
    return invalidVerdict("invalid");
  }
  const scanned = scanJsonKeys(prepared);
  if (scanned === "collision") {
    return invalidVerdict("case-collision");
  }
  if (scanned !== "ok") {
    return invalidVerdict("invalid");
  }
  let json: unknown;
  try {
    json = JSON.parse(prepared) as unknown;
  } catch {
    return invalidVerdict("invalid");
  }
  return verdictFromCauses(collectCauses(json));
}

function invalidVerdict(cause: "invalid" | "case-collision"): GeneratorConfigVerdict {
  return { admission: "invalid", causes: [cause] };
}

function verdictFromCauses(causes: readonly ConfigCause[]): GeneratorConfigVerdict {
  const unique = [...new Set(causes)];
  if (unique.includes("case-collision") || unique.includes("invalid")) {
    const invalidCauses = unique.filter((cause) => cause === "case-collision" || cause === "invalid");
    return { admission: "invalid", causes: invalidCauses };
  }
  if (unique.includes("identity")) {
    return {
      admission: "restricted",
      causes: unique.filter((cause) => cause === "identity" || cause === "unknown"),
      property: "generator.allowRowTests",
    };
  }
  if (unique.includes("unknown")) {
    return { admission: "unknown", causes: ["unknown"] };
  }
  return ADMITTED_VERDICT;
}

function collectCauses(json: unknown): ConfigCause[] {
  if (!isRecord(json)) {
    return ["invalid"];
  }
  const causes: ConfigCause[] = [];
  for (const [key, value] of Object.entries(json)) {
    const name = canonical(TOP_LEVEL, key);
    if (!name) {
      causes.push("unknown");
      continue;
    }
    causes.push(...sectionCauses(name, value));
  }
  return causes;
}

function sectionCauses(name: string, value: unknown): ConfigCause[] {
  switch (name) {
    case "$schema":
      return typeof value === "string" ? [] : ["invalid"];
    case "language":
      return stringFields(value, LANGUAGE_KEYS);
    case "generator":
      return generatorCauses(value);
    case "runtime":
      return runtimeCauses(value);
    case "trace":
      return traceCauses(value);
    case "bindingAssemblies":
    case "stepAssemblies":
      return assemblyCauses(value);
    case "bindingCulture":
      return stringFields(value, CULTURE_KEYS);
    case "formatters":
      return formatterCauses(value);
    case "ide":
      return ideCauses(value);
    default:
      return ["unknown"];
  }
}

function generatorCauses(value: unknown): ConfigCause[] {
  if (!isRecord(value)) {
    return ["invalid"];
  }
  const causes: ConfigCause[] = [];
  for (const [key, item] of Object.entries(value)) {
    const name = canonical(GENERATOR_KEYS, key);
    if (!name) {
      causes.push("unknown");
      continue;
    }
    if (name === "allowRowTests") {
      if (item === false) {
        causes.push("identity");
      } else if (item !== true) {
        causes.push("invalid");
      }
      continue;
    }
    if (name === "addNonParallelizableMarkerForTags") {
      if (!isStringArray(item)) {
        causes.push("invalid");
      }
      continue;
    }
    if (typeof item !== "boolean") {
      causes.push("invalid");
    }
  }
  return causes;
}

function runtimeCauses(value: unknown): ConfigCause[] {
  if (!isRecord(value)) {
    return ["invalid"];
  }
  const causes: ConfigCause[] = [];
  for (const [key, item] of Object.entries(value)) {
    const name = canonical(RUNTIME_KEYS, key);
    if (!name) {
      causes.push("unknown");
      continue;
    }
    if (name === "missingOrPendingStepsOutcome") {
      if (typeof item !== "string" || !RUNTIME_OUTCOMES.has(item)) {
        causes.push("invalid");
      }
      continue;
    }
    if (name === "obsoleteBehavior") {
      if (typeof item !== "string" || !OBSOLETE.has(item)) {
        causes.push("invalid");
      }
      continue;
    }
    if (name === "stopAtFirstError") {
      if (typeof item !== "boolean") {
        causes.push("invalid");
      }
      continue;
    }
    causes.push(...dependencyListCauses(item));
  }
  return causes;
}

function dependencyListCauses(value: unknown): ConfigCause[] {
  if (!Array.isArray(value)) {
    return ["invalid"];
  }
  const causes: ConfigCause[] = [];
  for (const item of value) {
    causes.push(...stringFields(item, DEPENDENCY_KEYS));
  }
  return causes;
}

function traceCauses(value: unknown): ConfigCause[] {
  if (!isRecord(value)) {
    return ["invalid"];
  }
  const causes: ConfigCause[] = [];
  for (const [key, item] of Object.entries(value)) {
    const name = canonical(TRACE_KEYS, key);
    if (!name) {
      causes.push("unknown");
      continue;
    }
    if (name === "stepDefinitionSkeletonStyle") {
      if (typeof item !== "string" || !SKELETONS.has(item)) {
        causes.push("invalid");
      }
      continue;
    }
    if (name === "minTracedDuration") {
      if (typeof item !== "string") {
        causes.push("invalid");
      }
      continue;
    }
    if (typeof item !== "boolean") {
      causes.push("invalid");
    }
  }
  return causes;
}

function assemblyCauses(value: unknown): ConfigCause[] {
  if (!Array.isArray(value)) {
    return ["invalid"];
  }
  const causes: ConfigCause[] = [];
  for (const item of value) {
    causes.push(...exactStringField(item, ASSEMBLY_KEYS));
  }
  return causes;
}

function formatterCauses(value: unknown): ConfigCause[] {
  if (!isRecord(value)) {
    return ["invalid"];
  }
  const causes: ConfigCause[] = [];
  for (const formatter of Object.values(value)) {
    if (!isRecord(formatter)) {
      causes.push("invalid");
      continue;
    }
    for (const setting of Object.values(formatter)) {
      if (typeof setting !== "string") {
        causes.push("invalid");
      }
    }
  }
  return causes;
}

function ideCauses(value: unknown): ConfigCause[] {
  if (!isRecord(value)) {
    return ["invalid"];
  }
  const causes: ConfigCause[] = [];
  for (const [key, item] of Object.entries(value)) {
    const name = canonical(IDE_KEYS, key);
    if (!name) {
      causes.push("unknown");
      continue;
    }
    if (name === "reqnroll") {
      causes.push(...reqnrollIdeCauses(item));
    } else if (name === "traceability") {
      causes.push(...traceabilityCauses(item));
    } else if (name === "editor") {
      causes.push(...editorCauses(item));
    } else {
      causes.push(...discoveryCauses(item));
    }
  }
  return causes;
}

function reqnrollIdeCauses(value: unknown): ConfigCause[] {
  if (!isRecord(value)) {
    return ["invalid"];
  }
  const causes: ConfigCause[] = [];
  for (const [key, item] of Object.entries(value)) {
    const name = canonical(REQNROLL_IDE_KEYS, key);
    if (!name) {
      causes.push("unknown");
      continue;
    }
    if (name === "isReqnrollProject" && typeof item !== "boolean") {
      causes.push("invalid");
    } else if ((name === "configFilePath" || name === "version") && typeof item !== "string") {
      causes.push("invalid");
    } else if (name === "version" && (typeof item !== "string" || !/^(?:\.?[0-9]+){2,}(?:-[-a-z0-9]*)?$/.test(item))) {
      causes.push("invalid");
    } else if (name === "traits" && (!Array.isArray(item) || !item.every((entry) => typeof entry === "string" && TRAITS.has(entry)))) {
      causes.push("invalid");
    }
  }
  return causes;
}

function traceabilityCauses(value: unknown): ConfigCause[] {
  if (!isRecord(value)) {
    return ["invalid"];
  }
  const causes: ConfigCause[] = [];
  for (const [key, item] of Object.entries(value)) {
    const name = canonical(TRACEABILITY_KEYS, key);
    if (!name) {
      causes.push("unknown");
      continue;
    }
    if (item === undefined) {
      continue;
    }
    if (!Array.isArray(item)) {
      causes.push("invalid");
      continue;
    }
    for (const link of item) {
      causes.push(...exactStringField(link, TAG_LINK_KEYS));
    }
  }
  return causes;
}

function editorCauses(value: unknown): ConfigCause[] {
  if (!isRecord(value)) {
    return ["invalid"];
  }
  const causes: ConfigCause[] = [];
  for (const [key, item] of Object.entries(value)) {
    const name = canonical(EDITOR_KEYS, key);
    if (!name) {
      causes.push("unknown");
      continue;
    }
    if (name === "showStepCompletionAfterStepKeywords") {
      if (typeof item !== "boolean") {
        causes.push("invalid");
      }
      continue;
    }
    causes.push(...gherkinCauses(item));
  }
  return causes;
}

function gherkinCauses(value: unknown): ConfigCause[] {
  if (!isRecord(value)) {
    return ["invalid"];
  }
  const causes: ConfigCause[] = [];
  for (const [key, item] of Object.entries(value)) {
    const boolName = GHERKIN_BOOL.find((candidate) => candidate.toLowerCase() === key.toLowerCase());
    if (boolName) {
      if (typeof item !== "boolean") {
        causes.push("invalid");
      }
      continue;
    }
    if (key.toLowerCase() === "tablecellpaddingsize") {
      if (!Number.isInteger(item)) {
        causes.push("invalid");
      }
      continue;
    }
    causes.push("unknown");
  }
  return causes;
}

function discoveryCauses(value: unknown): ConfigCause[] {
  if (!isRecord(value)) {
    return ["invalid"];
  }
  const causes: ConfigCause[] = [];
  for (const [key, item] of Object.entries(value)) {
    const name = canonical(DISCOVERY_KEYS, key);
    if (!name || typeof item !== "string") {
      causes.push(name ? "invalid" : "unknown");
    }
  }
  return causes;
}

function stringFields(value: unknown, names: readonly string[]): ConfigCause[] {
  if (!isRecord(value)) {
    return ["invalid"];
  }
  const causes: ConfigCause[] = [];
  for (const [key, item] of Object.entries(value)) {
    const name = canonical(names, key);
    if (!name) {
      causes.push("unknown");
    } else if (typeof item !== "string") {
      causes.push("invalid");
    }
  }
  return causes;
}

function exactStringField(value: unknown, names: readonly string[]): ConfigCause[] {
  if (!isRecord(value)) {
    return ["invalid"];
  }
  const keys = Object.keys(value);
  if (keys.length !== names.length) {
    return keys.length < names.length ? ["invalid"] : ["unknown"];
  }
  const causes: ConfigCause[] = [];
  for (const name of names) {
    const found = keys.find((key) => key.toLowerCase() === name.toLowerCase());
    if (!found || typeof value[found] !== "string") {
      causes.push("invalid");
    }
  }
  return causes;
}

function canonical(names: readonly string[], key: string): string | undefined {
  return names.find((name) => name.toLowerCase() === key.toLowerCase());
}

function stripJsonComments(text: string): string {
  let out = "";
  let mode: "code" | "string" | "line" | "block" = "code";
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    const next = text[index + 1];
    if (mode === "code") {
      if (char === '"') {
        mode = "string";
        out += char;
      } else if (char === "/" && next === "/") {
        mode = "line";
        index++;
      } else if (char === "/" && next === "*") {
        mode = "block";
        index++;
      } else {
        out += char;
      }
      continue;
    }
    if (mode === "string") {
      out += char;
      if (char === "\\") {
        out += next ?? "";
        index++;
      } else if (char === '"') {
        mode = "code";
      }
      continue;
    }
    if (mode === "line") {
      if (char === "\n") {
        mode = "code";
        out += char;
      }
      continue;
    }
    if (char === "*" && next === "/") {
      mode = "code";
      index++;
    }
  }
  return out;
}

function scanJsonKeys(text: string): "ok" | "duplicate" | "collision" | "unreadable" {
  let index = 0;
  let failure: "duplicate" | "collision" | "unreadable" | undefined;
  const skip = () => {
    while (index < text.length && /\s/.test(text[index] ?? "")) {
      index++;
    }
  };
  const readString = (): string | undefined => {
    if (text[index] !== '"') {
      return undefined;
    }
    index++;
    let value = "";
    while (index < text.length) {
      const char = text[index++];
      if (char === '"') {
        return value;
      }
      if (char !== "\\") {
        value += char;
        continue;
      }
      const escaped = text[index++];
      if (escaped === undefined) {
        return undefined;
      }
      if (escaped === "u") {
        const hex = text.slice(index, index + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
          return undefined;
        }
        value += String.fromCharCode(Number.parseInt(hex, 16));
        index += 4;
        continue;
      }
      const simple: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
      value += simple[escaped] ?? escaped;
    }
    return undefined;
  };
  const readValue = (): boolean => {
    skip();
    const char = text[index];
    if (char === "{") {
      return readObject();
    }
    if (char === "[") {
      return readArray();
    }
    if (char === '"') {
      return readString() !== undefined;
    }
    const literal = text.slice(index);
    const word = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(literal);
    if (!word) {
      return false;
    }
    index += word[0].length;
    return true;
  };
  const noteKey = (seen: string[], key: string): boolean => {
    if (seen.includes(key)) {
      failure = "duplicate";
      return false;
    }
    if (seen.some((item) => item.toLowerCase() === key.toLowerCase())) {
      failure = "collision";
      return false;
    }
    seen.push(key);
    return true;
  };
  const readObject = (): boolean => {
    index++;
    const seen: string[] = [];
    skip();
    if (text[index] === "}") {
      index++;
      return true;
    }
    while (index < text.length) {
      skip();
      const key = readString();
      if (key === undefined || !noteKey(seen, key)) {
        return false;
      }
      skip();
      if (text[index] !== ":") {
        return false;
      }
      index++;
      if (!readValue()) {
        return false;
      }
      skip();
      if (text[index] === ",") {
        index++;
        continue;
      }
      if (text[index] === "}") {
        index++;
        return true;
      }
      return false;
    }
    return false;
  };
  const readArray = (): boolean => {
    index++;
    skip();
    if (text[index] === "]") {
      index++;
      return true;
    }
    while (index < text.length) {
      if (!readValue()) {
        return false;
      }
      skip();
      if (text[index] === ",") {
        index++;
        continue;
      }
      if (text[index] === "]") {
        index++;
        return true;
      }
      return false;
    }
    return false;
  };
  skip();
  if (!readValue()) {
    return failure ?? "unreadable";
  }
  skip();
  if (index !== text.length) {
    return failure ?? "unreadable";
  }
  return failure ?? "ok";
}
