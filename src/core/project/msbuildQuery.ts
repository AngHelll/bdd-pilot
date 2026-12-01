/**
 * One read-only MSBuild evaluation. No targets, no restore, no build.
 * Properties and items come back from the same process.
 */

export const MSBUILD_PROPERTIES = [
  "RootNamespace",
  "AssemblyName",
  "TargetPath",
  "TargetFramework",
  "TargetFrameworks",
  "ProjectDir",
] as const;

export type MsbuildPropertyName = (typeof MSBUILD_PROPERTIES)[number];

export interface ParsedMsbuildItem {
  identity: string;
  version?: string;
  fileName?: string;
  fullPath?: string;
}

export interface ParsedMsbuildEvaluation {
  properties: Partial<Record<MsbuildPropertyName, string>>;
  /** Undefined when the Items object did not include the key. */
  packageReferences?: ParsedMsbuildItem[];
  plugins?: ParsedMsbuildItem[];
  partial: boolean;
}

export function buildMsbuildEvaluationArgs(csproj: string, configuration: string): string[] {
  const args = ["msbuild", csproj];
  for (const name of MSBUILD_PROPERTIES) {
    args.push(`-getProperty:${name}`);
  }
  args.push("-getItem:PackageReference", "-getItem:ReqnrollGeneratorPlugins", "-nologo");
  const config = configuration.trim();
  if (config) {
    args.push(`-p:Configuration=${config}`);
  }
  return args;
}

export function parseMsbuildEvaluation(stdout: string): ParsedMsbuildEvaluation | undefined {
  let json: unknown;
  try {
    json = JSON.parse(stdout) as unknown;
  } catch {
    return undefined;
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    return undefined;
  }
  const record = json as Record<string, unknown>;
  const properties = parseProperties(record.Properties) ?? {};
  const items = record.Items;
  const itemsPresent = !!items && typeof items === "object" && !Array.isArray(items);
  const itemRecord = itemsPresent ? (items as Record<string, unknown>) : undefined;
  const packageReferences = itemRecord ? parseItemList(itemRecord.PackageReference) : undefined;
  const plugins = itemRecord ? parseItemList(itemRecord.ReqnrollGeneratorPlugins) : undefined;
  return {
    properties,
    ...(packageReferences ? { packageReferences } : {}),
    ...(plugins ? { plugins } : {}),
    partial: parseProperties(record.Properties) === undefined || !itemsPresent,
  };
}

export function sdkSwitchUnsupported(stderr: string): boolean {
  return /getProperty|getItem/i.test(stderr) && /not a recognized switch|unknown switch|unrecognized option|is not supported/i.test(stderr);
}

function parseProperties(value: unknown): Partial<Record<MsbuildPropertyName, string>> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const properties: Partial<Record<MsbuildPropertyName, string>> = {};
  for (const name of MSBUILD_PROPERTIES) {
    if (typeof record[name] === "string") {
      properties[name] = record[name];
    }
  }
  return properties;
}

function parseItemList(value: unknown): ParsedMsbuildItem[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items: ParsedMsbuildItem[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const record = entry as Record<string, unknown>;
    if (typeof record.Identity !== "string" || !record.Identity) {
      continue;
    }
    const fileName =
      typeof record.Filename === "string"
        ? `${record.Filename}${typeof record.Extension === "string" ? record.Extension : ""}`
        : undefined;
    const item: ParsedMsbuildItem = { identity: record.Identity };
    if (typeof record.Version === "string") {
      item.version = record.Version;
    }
    if (fileName) {
      item.fileName = fileName;
    }
    if (typeof record.FullPath === "string") {
      item.fullPath = record.FullPath;
    }
    items.push(item);
  }
  return items;
}
