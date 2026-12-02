import * as fs from "fs";
import * as path from "path";
import { discoverDomains } from "../gherkin/discovery";
import { CliFilterOptions, resolveCliFilterTarget } from "./cliFilterTarget";
import { DEFAULT_FILTER_MAPPING, FilterMappingConfig } from "./filterMapping";
import { ProjectSelectionFacts, readProjectSelectionFacts } from "./selectionFacts";
import {
  ApproximationReason,
  resolveInvocationSelection,
  SelectionPrecision,
  shouldWarnApproximateSelection,
} from "./selectionResolver";
import { DotnetTestRunner, readTestRunner } from "./testRunner";

export interface CliSelectionContext {
  snapshot: "disk";
  project: "single" | "absent" | "multiple";
  generator: "reqnroll" | "unverified";
  namespace: "observed" | "absent";
  mapping: "default";
}

export interface CliBuildFilterResult {
  filter: string | null;
  scopeLabel: string;
  mapping: FilterMappingConfig;
  warnings: ApproximationReason[];
  precision: SelectionPrecision;
  runner: DotnetTestRunner;
  context: CliSelectionContext;
  /** Present only when the observed runner is MTP. Never a VSTest argv. */
  mtp?: { mode: "resolved"; args: string[] } | { mode: "legacy" };
}

/**
 * CLI and MCP share this observation. Zero or many top-level csproj files
 * do not invent a namespace. The resolver is the only strategy producer.
 */
export function resolveCliBuildFilter(
  projectDir: string,
  opts: CliFilterOptions,
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
): CliBuildFilterResult {
  const absProjectDir = path.resolve(projectDir);
  const domains = discoverDomains(absProjectDir);
  const resolved = resolveCliFilterTarget(absProjectDir, opts, domains);
  const project = classifyTopLevelProjects(absProjectDir);
  const facts: ProjectSelectionFacts =
    project.kind === "single"
      ? readProjectSelectionFacts(project.csproj, absProjectDir)
      : { generatorHint: "unverified", config: { admission: "admitted", causes: [] } };
  const runner = readTestRunner(absProjectDir, env);
  const strategy = resolveInvocationSelection({
    targets: [resolved.target],
    domains,
    mapping: DEFAULT_FILTER_MAPPING,
    runner,
    facts,
    projectDir: absProjectDir,
  });
  const result: CliBuildFilterResult = {
    filter: strategy.vstestFilter ?? null,
    scopeLabel: resolved.scopeLabel,
    mapping: { ...DEFAULT_FILTER_MAPPING },
    warnings:
      shouldWarnApproximateSelection(strategy) && strategy.reason ? [strategy.reason] : [],
    precision: strategy.precision,
    runner,
    context: {
      snapshot: "disk",
      project: project.kind,
      generator: facts.generatorHint,
      namespace: facts.rootNamespace ? "observed" : "absent",
      mapping: "default",
    },
  };
  if (runner === "mtp") {
    result.mtp =
      strategy.mtp.mode === "resolved"
        ? { mode: "resolved", args: [...strategy.mtp.args] }
        : { mode: "legacy" };
  }
  return result;
}

function classifyTopLevelProjects(
  projectDir: string,
): { kind: "single"; csproj: string } | { kind: "absent" | "multiple" } {
  let names: string[];
  try {
    names = fs.readdirSync(projectDir);
  } catch {
    return { kind: "absent" };
  }
  const csprojs = names.filter((name) => {
    if (!name.toLowerCase().endsWith(".csproj")) {
      return false;
    }
    try {
      return fs.statSync(path.join(projectDir, name)).isFile();
    } catch {
      return false;
    }
  });
  if (csprojs.length === 1) {
    return { kind: "single", csproj: path.join(projectDir, csprojs[0]!) };
  }
  return { kind: csprojs.length === 0 ? "absent" : "multiple" };
}
