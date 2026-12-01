/**
 * Classification of reqnroll.json from the official configuration reference
 * and schema (through 3.2). A key whose effect on compiled identity is not
 * demonstrated stays a veto. Unknown nested keys are not accepted.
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

export function reqnrollConfigIsCustom(body: string | undefined): boolean {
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
