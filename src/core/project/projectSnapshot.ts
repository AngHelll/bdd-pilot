import { ProjectSelectionFacts, readProjectSelectionFacts } from "../runner/selectionFacts";
import { classifyGeneratorKnowledge, GeneratorKnowledge, ObservedPlugin } from "./generatorKnowledge";
import { ParsedMsbuildEvaluation } from "./msbuildQuery";

export type FactOrigin = "evaluated" | "declared" | "unknown";

export interface SourcedValue {
  origin: FactOrigin;
  /** Absent when the origin has no usable text. A declared value is never labeled evaluated. */
  value?: string;
}

export type EvaluationOutcome = "success" | "partial" | "failed" | "skipped";

export type AcquisitionFailure =
  | "none"
  | "failed"
  | "timeout"
  | "canceled"
  | "sdk-unsupported"
  | "invalid-output"
  | "trust-withheld"
  | "spawn-error"
  | "not-a-csproj";

export interface ProjectSnapshot {
  evaluation: EvaluationOutcome;
  failure: AcquisitionFailure;
  rootNamespace: SourcedValue;
  /** Literal from the static reader, kept even when it is not admitted. */
  declaredRootNamespace?: string;
  assemblyName: SourcedValue;
  targetPath: SourcedValue;
  targetFramework: SourcedValue;
  targetFrameworks: SourcedValue;
  projectDirFact: SourcedValue;
  frameworkIndeterminate: boolean;
  generator: GeneratorKnowledge;
  /** Facts for selection and for the frozen catalog. Declared text is not marked evaluated. */
  facts: ProjectSelectionFacts;
  trace: readonly string[];
  durationMs?: number;
}

export interface AdmittedPreparation {
  facts: ProjectSelectionFacts;
  catalog: import("../results/frozenCatalog").FrozenLeaf[];
  targetPath?: string;
  evaluation: EvaluationOutcome;
}

const EMPTY_GENERATOR: GeneratorKnowledge = {
  references: [],
  reqnrollReferences: [],
  referenceObserved: false,
  contradictory: false,
  pluginsImported: false,
  pluginDisposition: "not-imported",
};

export function readDeclaredFacts(testTarget: string | undefined, projectDir: string): ProjectSelectionFacts {
  return readProjectSelectionFacts(testTarget, projectDir);
}

export function snapshotFromEvaluation(input: {
  testTarget: string | undefined;
  projectDir: string;
  evaluation: ParsedMsbuildEvaluation;
  failure?: AcquisitionFailure;
}): ProjectSnapshot {
  const declared = readDeclaredFacts(input.testTarget, input.projectDir);
  const properties = input.evaluation.properties;
  const root = sourcedProperty(properties, "RootNamespace");
  const targetPath = sourcedProperty(properties, "TargetPath");
  const targetFramework = sourcedProperty(properties, "TargetFramework");
  const targetFrameworks = sourcedProperty(properties, "TargetFrameworks");
  const frameworkIndeterminate = isFrameworkIndeterminate(targetFramework, targetFrameworks);
  const generator = classifyGeneratorKnowledge({
    references: input.evaluation.packageReferences?.map((item) => item.identity),
    plugins: input.evaluation.plugins?.map(toPlugin),
  });
  const evaluation: EvaluationOutcome = input.evaluation.partial ? "partial" : "success";
  const facts = admitFacts({
    declared,
    evaluation,
    root,
    generator,
    frameworkIndeterminate,
  });
  return {
    evaluation,
    failure: input.failure ?? "none",
    rootNamespace: root,
    ...(declared.rootNamespace ? { declaredRootNamespace: declared.rootNamespace } : {}),
    assemblyName: sourcedProperty(properties, "AssemblyName"),
    targetPath: frameworkIndeterminate ? { origin: "unknown" } : targetPath,
    targetFramework,
    targetFrameworks,
    projectDirFact: sourcedProperty(properties, "ProjectDir"),
    frameworkIndeterminate,
    generator,
    facts,
    trace: traceTokens({
      evaluation,
      failure: input.failure ?? "none",
      admittedNamespace: facts.rootNamespace,
      evaluatedNamespace: root.origin === "evaluated" && !!root.value,
      generator,
      config: facts.config,
      frameworkIndeterminate,
    }),
  };
}

export function snapshotWithoutEvaluation(input: {
  testTarget: string | undefined;
  projectDir: string;
  failure: Exclude<AcquisitionFailure, "none">;
}): ProjectSnapshot {
  const declared = readDeclaredFacts(input.testTarget, input.projectDir);
  const blocksAdmission = input.failure === "canceled" || input.failure === "not-a-csproj";
  const evaluation: EvaluationOutcome = blocksAdmission ? "skipped" : "failed";
  const facts = blocksAdmission
    ? { generatorHint: "unverified" as const, config: declared.config }
    : declared;
  return {
    evaluation,
    failure: input.failure,
    rootNamespace: facts.rootNamespace
      ? { origin: "declared", value: facts.rootNamespace }
      : { origin: "unknown" },
    ...(declared.rootNamespace ? { declaredRootNamespace: declared.rootNamespace } : {}),
    assemblyName: { origin: "unknown" },
    targetPath: { origin: "unknown" },
    targetFramework: { origin: "unknown" },
    targetFrameworks: { origin: "unknown" },
    projectDirFact: { origin: "unknown" },
    frameworkIndeterminate: false,
    generator: EMPTY_GENERATOR,
    facts,
    trace: traceTokens({
      evaluation,
      failure: input.failure,
      admittedNamespace: facts.rootNamespace,
      evaluatedNamespace: false,
      generator: EMPTY_GENERATOR,
      config: declared.config,
      frameworkIndeterminate: false,
    }),
  };
}

export function acquisitionBlocksSpawn(snapshot: ProjectSnapshot, aborted: boolean): boolean {
  return aborted || snapshot.failure === "canceled";
}

function admitFacts(input: {
  declared: ProjectSelectionFacts;
  evaluation: EvaluationOutcome;
  root: SourcedValue;
  generator: GeneratorKnowledge;
  frameworkIndeterminate: boolean;
}): ProjectSelectionFacts {
  const pluginBlocks = input.generator.pluginDisposition === "unknown" || input.generator.contradictory;
  const referenceObserved = input.generator.referenceObserved;
  const generatorHint = referenceObserved && !pluginBlocks ? "reqnroll" : "unverified";
  const evaluatedNamespace = input.root.origin === "evaluated" ? input.root.value : undefined;
  let rootNamespace: string | undefined;
  if (input.evaluation === "success" || input.evaluation === "partial") {
    rootNamespace = evaluatedNamespace;
  }
  if (generatorHint !== "reqnroll" || input.declared.config.admission !== "admitted") {
    rootNamespace = undefined;
  }
  return {
    generatorHint,
    config: input.declared.config,
    ...(rootNamespace ? { rootNamespace } : {}),
    ...(input.frameworkIndeterminate ? { frameworkIndeterminate: true } : {}),
  };
}

function sourcedProperty(
  properties: ParsedMsbuildEvaluation["properties"],
  name: keyof ParsedMsbuildEvaluation["properties"],
): SourcedValue {
  if (!Object.prototype.hasOwnProperty.call(properties, name)) {
    return { origin: "unknown" };
  }
  const value = properties[name]?.trim() ?? "";
  return value ? { origin: "evaluated", value } : { origin: "evaluated" };
}

function isFrameworkIndeterminate(framework: SourcedValue, frameworks: SourcedValue): boolean {
  const list = frameworks.origin === "evaluated" ? frameworks.value ?? "" : "";
  const chosen = framework.origin === "evaluated" ? framework.value ?? "" : "";
  return list.includes(";") && !chosen;
}

function toPlugin(item: { fileName?: string; fullPath?: string; identity: string }): ObservedPlugin {
  const fullPath = item.fullPath || item.identity;
  const fileName = item.fileName || fullPath.split(/[/\\]/).pop() || fullPath;
  return { fileName, fullPath };
}

function traceTokens(input: {
  evaluation: EvaluationOutcome;
  failure: AcquisitionFailure;
  admittedNamespace: string | undefined;
  evaluatedNamespace: boolean;
  generator: GeneratorKnowledge;
  config: ProjectSelectionFacts["config"];
  frameworkIndeterminate: boolean;
}): string[] {
  const tokens: string[] = [];
  if (!input.admittedNamespace && input.evaluatedNamespace) {
    tokens.push("namespace-withheld");
  } else if (!input.admittedNamespace && !input.evaluatedNamespace) {
    tokens.push("namespace-not-acquired");
  }
  if (input.config.causes.includes("case-collision")) {
    tokens.push("config-case-collision");
  }
  if (input.config.causes.includes("invalid")) {
    tokens.push("config-invalid");
  }
  if (input.config.causes.includes("identity")) {
    tokens.push("config-identity");
  }
  if (input.config.causes.includes("unknown")) {
    tokens.push("config-unknown");
  }
  if (!input.generator.referenceObserved && input.evaluation !== "failed" && input.evaluation !== "skipped") {
    tokens.push("generator-unverified");
  } else if (input.generator.pluginDisposition === "unknown" || input.generator.contradictory) {
    tokens.push("generator-unverified");
  }
  if (input.evaluation === "failed") {
    tokens.push("evaluation-failed");
    if (
      input.failure === "timeout" ||
      input.failure === "invalid-output" ||
      input.failure === "sdk-unsupported" ||
      input.failure === "trust-withheld" ||
      input.failure === "spawn-error"
    ) {
      tokens.push(input.failure);
    }
  }
  if (input.frameworkIndeterminate) {
    tokens.push("framework-indeterminate");
  }
  return tokens;
}
