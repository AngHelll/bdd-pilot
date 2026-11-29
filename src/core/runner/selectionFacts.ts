import * as fs from "fs";
import * as path from "path";

/**
 * Local facts for a selection strategy.
 * A Reqnroll package reference is a hint. It does not prove the generator that
 * actually ran, and it does not read Directory.Build.props or invoke MSBuild.
 */
export interface ProjectSelectionFacts {
  /** A Reqnroll package was seen and no contradictory generator reference was seen. */
  generatorHint: "reqnroll" | "unverified";
  /** True when reqnroll.json declares something other than `$schema` and `language.feature`. */
  customConfig: boolean;
  /** Single unconditional literal RootNamespace. Absent when a local contradiction was seen. */
  rootNamespace?: string;
}

const ROOT_NS = /<RootNamespace(\s[^>]*)?>([^<]*)<\/RootNamespace>/gi;

export function readProjectSelectionFacts(
  testTarget: string | undefined,
  projectDir: string,
): ProjectSelectionFacts {
  const csproj = csprojPath(testTarget, projectDir);
  if (!csproj) {
    return { generatorHint: "unverified", customConfig: false };
  }
  let csprojText: string;
  try {
    csprojText = fs.readFileSync(csproj, "utf8");
  } catch {
    return { generatorHint: "unverified", customConfig: false };
  }
  const configPath = path.join(path.dirname(csproj), "reqnroll.json");
  let reqnrollJson: string | undefined;
  if (fs.existsSync(configPath)) {
    try {
      reqnrollJson = fs.readFileSync(configPath, "utf8");
    } catch {
      reqnrollJson = "";
    }
  }
  return factsFromTexts(csprojText, reqnrollJson);
}

/**
 * Pure reading of the csproj text and an optional reqnroll.json body.
 * `reqnrollJson === undefined` means the file is absent.
 * An empty string means the file was unreadable.
 */
export function factsFromTexts(
  csprojText: string | undefined,
  reqnrollJson: string | undefined,
): ProjectSelectionFacts {
  if (!csprojText) {
    return { generatorHint: "unverified", customConfig: reqnrollJson !== undefined };
  }
  const generatorHint = classifyGenerator(csprojText);
  const customConfig = reqnrollConfigIsCustom(reqnrollJson);
  if (generatorHint !== "reqnroll" || customConfig) {
    return { generatorHint, customConfig };
  }
  const rootNamespace = readRootNamespace(csprojText);
  return rootNamespace
    ? { generatorHint, customConfig, rootNamespace }
    : { generatorHint, customConfig };
}

function csprojPath(testTarget: string | undefined, projectDir: string): string | undefined {
  if (!testTarget || !testTarget.toLowerCase().endsWith(".csproj")) {
    return undefined;
  }
  return path.isAbsolute(testTarget) ? testTarget : path.join(projectDir, testTarget);
}

function classifyGenerator(text: string): "reqnroll" | "unverified" {
  const includes = packageIncludes(text);
  const reqnroll = includes.some((name) => name.startsWith("Reqnroll"));
  const contradictory = includes.some((name) => /^SpecFlow/i.test(name));
  if (!reqnroll || contradictory || /SpecFlow/i.test(text)) {
    return "unverified";
  }
  return "reqnroll";
}

function packageIncludes(text: string): string[] {
  const names: string[] = [];
  const pattern = /<PackageReference\b[^>]*\bInclude\s*=\s*"([^"]+)"/gi;
  for (const match of text.matchAll(pattern)) {
    names.push(match[1]);
  }
  return names;
}

function reqnrollConfigIsCustom(body: string | undefined): boolean {
  if (body === undefined) {
    return false;
  }
  if (!body.trim()) {
    return true;
  }
  try {
    const json = JSON.parse(body) as unknown;
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      return true;
    }
    const record = json as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (key !== "$schema" && key !== "language") {
        return true;
      }
    }
    if (record.language === undefined) {
      return false;
    }
    const language = record.language;
    if (!language || typeof language !== "object" || Array.isArray(language)) {
      return true;
    }
    return Object.keys(language as Record<string, unknown>).some((key) => key !== "feature");
  } catch {
    return true;
  }
}

function readRootNamespace(text: string): string | undefined {
  const matches = [...text.matchAll(ROOT_NS)];
  if (matches.length !== 1) {
    return undefined;
  }
  const match = matches[0];
  const attrs = match[1] ?? "";
  if (/Condition\s*=/i.test(attrs)) {
    return undefined;
  }
  const index = match.index ?? 0;
  if (insideConditional(text, index)) {
    return undefined;
  }
  const value = match[2].trim();
  if (!value || /[$%]/.test(value) || !/^[A-Za-z_][A-Za-z0-9_.]*$/.test(value)) {
    return undefined;
  }
  return value;
}

function insideConditional(text: string, index: number): boolean {
  const before = text.slice(0, index);
  const choose = before.lastIndexOf("<Choose");
  const chooseClose = before.lastIndexOf("</Choose>");
  if (choose > chooseClose) {
    return true;
  }
  const open = before.lastIndexOf("<PropertyGroup");
  if (open < 0) {
    return true;
  }
  const close = text.indexOf(">", open);
  if (close < 0 || close > index) {
    return true;
  }
  return /Condition\s*=/i.test(text.slice(open, close + 1));
}
