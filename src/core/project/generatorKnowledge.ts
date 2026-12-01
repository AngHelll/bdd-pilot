/**
 * Generator knowledge from one MSBuild evaluation.
 * An effective PackageReference is not proof that this generator produced the
 * assembly under test. An empty plugin list is "not imported", not proof of absence.
 *
 * Stock adapters were observed on SDK 10.0.403 with package 3.3.4:
 * Reqnroll.xUnit, Reqnroll.NUnit, Reqnroll.MSTest.
 * Each plugin file lived at `{packageId}/{version}/build/.../{PackageId}.Generator.ReqnrollPlugin.dll`.
 * The filename alone is not accepted. TUnit was not observed and stays unknown.
 */

export const VERIFIED_STOCK_PACKAGES = ["Reqnroll.xUnit", "Reqnroll.NUnit", "Reqnroll.MSTest"] as const;

export type PluginDisposition = "not-imported" | "stock" | "unknown";

export interface ObservedPlugin {
  fileName: string;
  fullPath: string;
}

export interface GeneratorKnowledge {
  /** Effective package ids. Version is not required and is not evidence of execution. */
  references: readonly string[];
  reqnrollReferences: readonly string[];
  /** True when a Reqnroll id was present. This does not mean that generator ran. */
  referenceObserved: boolean;
  contradictory: boolean;
  /** False when the evaluation did not import plugin items, including an empty list. */
  pluginsImported: boolean;
  pluginDisposition: PluginDisposition;
}

export function classifyGeneratorKnowledge(input: {
  references: readonly string[] | undefined;
  plugins: readonly ObservedPlugin[] | undefined;
}): GeneratorKnowledge {
  const references = input.references ? [...input.references] : [];
  const reqnrollReferences = references.filter((name) => name.startsWith("Reqnroll"));
  const contradictory = references.some((name) => /^SpecFlow/i.test(name));
  const plugins = input.plugins;
  if (!plugins || plugins.length === 0) {
    return {
      references,
      reqnrollReferences,
      referenceObserved: reqnrollReferences.length > 0 && !contradictory,
      contradictory,
      pluginsImported: false,
      pluginDisposition: "not-imported",
    };
  }
  const stock = plugins.every((plugin) => isVerifiedStockPlugin(plugin, references));
  return {
    references,
    reqnrollReferences,
    referenceObserved: reqnrollReferences.length > 0 && !contradictory,
    contradictory,
    pluginsImported: true,
    pluginDisposition: stock && !contradictory ? "stock" : "unknown",
  };
}

export function isVerifiedStockPlugin(plugin: ObservedPlugin, references: readonly string[]): boolean {
  const packageId = VERIFIED_STOCK_PACKAGES.find(
    (candidate) => candidate === pluginPackageId(plugin.fileName) && references.includes(candidate),
  );
  if (!packageId) {
    return false;
  }
  return pluginPathIsPackageBuild(packageId, plugin.fullPath);
}

function pluginPackageId(fileName: string): string | undefined {
  const match = /^Reqnroll\.(xUnit|NUnit|MSTest)\.Generator\.ReqnrollPlugin\.dll$/.exec(fileName);
  return match ? `Reqnroll.${match[1]}` : undefined;
}

/** `{packageId}/{version}/build/` as observed. A copied filename in another folder does not match. */
function pluginPathIsPackageBuild(packageId: string, fullPath: string): boolean {
  const parts = fullPath.split(/[/\\]/);
  const id = packageId.toLowerCase();
  for (let index = 0; index < parts.length - 2; index++) {
    if (parts[index]?.toLowerCase() === id && parts[index + 2]?.toLowerCase() === "build") {
      return true;
    }
  }
  return false;
}
