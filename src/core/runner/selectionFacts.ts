import * as fs from "fs";
import * as path from "path";
import { classifyReqnrollConfig, GeneratorConfigVerdict } from "../project/generatorConfig";

/**
 * Facts a selection strategy consumes. This reader is the declared source.
 * It does not evaluate MSBuild and it does not prove which generator ran.
 */
export interface ProjectSelectionFacts {
  /** A Reqnroll package was seen and no contradictory generator reference was seen. */
  generatorHint: "reqnroll" | "unverified";
  /**
   * Admission of the project-adjacent reqnroll.json.
   * A restriction does not by itself make the provider unrecognized.
   */
  config: GeneratorConfigVerdict;
  /**
   * Namespace admitted for this preparation.
   * A declared literal is not an evaluated value. Callers that need the origin
   * read the project snapshot, not this field.
   */
  rootNamespace?: string;
  /** The evaluation could not reduce a single TargetFramework. */
  frameworkIndeterminate?: boolean;
}

const ROOT_NS = /<RootNamespace(\s[^>]*)?>([^<]*)<\/RootNamespace>/gi;

export function readProjectSelectionFacts(
  testTarget: string | undefined,
  projectDir: string,
): ProjectSelectionFacts {
  const csproj = csprojPath(testTarget, projectDir);
  if (!csproj) {
    return { generatorHint: "unverified", config: classifyReqnrollConfig(undefined) };
  }
  let csprojText: string;
  try {
    csprojText = fs.readFileSync(csproj, "utf8");
  } catch {
    return { generatorHint: "unverified", config: classifyReqnrollConfig(undefined) };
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
  const config = classifyReqnrollConfig(reqnrollJson);
  if (!csprojText) {
    return { generatorHint: "unverified", config };
  }
  const generatorHint = classifyGenerator(csprojText);
  if (generatorHint !== "reqnroll" || config.admission !== "admitted") {
    return { generatorHint, config };
  }
  const rootNamespace = readRootNamespace(csprojText);
  return rootNamespace ? { generatorHint, config, rootNamespace } : { generatorHint, config };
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
