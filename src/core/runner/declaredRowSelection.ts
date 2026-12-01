import { FeatureInfo, OutlineExample, ScenarioInfo } from "../gherkin/model";
import {
  DeclaredOutline,
  DeclaredRow,
  DeclaredRowQuery,
  declaredParameterChoices,
  declaredTagChoices,
  declaredValueChoices,
  queryDeclaredRows,
  readDeclaredOutline,
} from "../gherkin/theoryKnowledge";
import { SourceRead } from "../results/rowIdentity";
import { buildFilter } from "./filterBuilder";
import { buildOutlineRowFilter, FilterMappingConfig } from "./filterMapping";
import { ProjectSelectionFacts } from "./selectionFacts";
import {
  ApproximationReason,
  resolveInvocationSelection,
  SelectionPrecision,
  SelectionStrategy,
} from "./selectionResolver";
import { DotnetTestRunner } from "./testRunner";
import { RunTarget } from "./runTarget";

/** In-memory precondition for one confirmed declared-row run. Not persisted. */
export interface DeclaredSelectionGate {
  featurePath: string;
  scenarioLine: number;
  scenarioName: string;
  sourceRevision: string;
  requested: readonly { key: string; fingerprint: string }[];
  projectDir: string;
  testTarget: string;
  runner: DotnetTestRunner;
  strategy: {
    precision: SelectionPrecision;
    reason?: ApproximationReason;
    vstestFilter?: string;
  };
}

export interface DeclaredRowNotice {
  requestedCount: number;
  extraCount: number;
  /** 1-based indexes of declared rows the filter may also reach. Not requested. */
  extraRowIndexes: readonly number[];
  incomplete: boolean;
  duplicateHeader: boolean;
  precision: SelectionPrecision;
}

export type DeclaredRowPlan =
  | {
      status: "ready";
      targets: RunTarget[];
      requested: DeclaredSelectionGate["requested"];
      /** Other declared rows that share a clause. They are not targets. */
      alsoIncludedKeys: readonly string[];
      notice: DeclaredRowNotice;
      strategy: SelectionStrategy;
    }
  | { status: "empty" }
  | { status: "not-representable" }
  | { status: "unknown" }
  | { status: "opaque" };

export interface DeclaredRowRunContext {
  feature: FeatureInfo;
  scenario: ScenarioInfo;
  outline: DeclaredOutline;
  sourceRevision: string;
  projectDir: string;
  testTarget: string;
  runner: DotnetTestRunner;
  facts: ProjectSelectionFacts;
  mapping: FilterMappingConfig;
}

export interface DeclaredPick {
  id: string;
  label: string;
  count: number;
  empty?: boolean;
}

export type DeclaredRowStop =
  | "not-outline"
  | "no-project"
  | "stale-pick"
  | "stale-confirm"
  | "empty"
  | "not-representable"
  | "unknown"
  | "opaque"
  | "canceled";

export type DeclaredRowInteractionResult =
  | { action: "run"; targets: RunTarget[]; gate: DeclaredSelectionGate; notice: DeclaredRowNotice }
  | { action: "stop"; reason: DeclaredRowStop };

/**
 * Turns a declared query into outline-row targets.
 * Rows that share a clause are reported and are not added to the request.
 */
export function planDeclaredRowRun(
  context: DeclaredRowRunContext,
  criterion: DeclaredRowQuery,
): DeclaredRowPlan {
  if (!context.projectDir || !context.testTarget) {
    return { status: "not-representable" };
  }
  const queried = queryDeclaredRows(context.outline, criterion);
  if (queried.matches.length === 0) {
    return { status: "empty" };
  }
  const examples = context.scenario.examples ?? [];
  const targets: RunTarget[] = [];
  for (const match of queried.matches) {
    const example = examples.find((row) => row.rowIndex === match.row.rowIndex);
    if (!example || !rowFilterRepresents(example, context.mapping)) {
      return { status: "not-representable" };
    }
    targets.push({
      kind: "outlineRow",
      feature: context.feature,
      scenario: context.scenario,
      example,
    });
  }
  const strategy = resolveInvocationSelection({
    targets,
    domains: [{ name: context.feature.name, features: [context.feature] }],
    mapping: context.mapping,
    runner: context.runner,
    facts: context.facts,
    projectDir: context.projectDir,
  });
  if (strategy.precision === "unknown") {
    return { status: "unknown" };
  }
  if (strategy.precision === "unfiltered" || strategy.vstestFilter === undefined) {
    return { status: "opaque" };
  }
  if (strategy.vstestFilter === scenarioFilter(context)) {
    return { status: "not-representable" };
  }
  const requested = queried.matches.map((match) => ({
    key: match.row.key,
    fingerprint: match.row.fingerprint,
  }));
  const also = alsoIncluded(context.feature, context.scenario, queried.matches.map((match) => match.row));
  const duplicateHeader =
    criterion.kind === "parameter" &&
    context.outline.losses.some(
      (loss) => loss.kind === "duplicate-header" && loss.header === criterion.header,
    );
  return {
    status: "ready",
    targets,
    requested,
    alsoIncludedKeys: also.map((row) => row.key),
    strategy,
    notice: {
      requestedCount: requested.length,
      extraCount: also.length,
      extraRowIndexes: also.map((row) => row.rowIndex + 1),
      incomplete: queried.incomplete,
      duplicateHeader,
      precision: strategy.precision,
    },
  };
}

export function declaredHeaderPicks(outline: DeclaredOutline): DeclaredPick[] {
  return declaredParameterChoices(outline).map((choice) => ({
    id: choice.header,
    label: choice.header,
    count: declaredValueChoices(outline, choice.header).reduce((sum, value) => sum + value.count, 0),
  }));
}

export function declaredValuePicks(outline: DeclaredOutline, header: string): DeclaredPick[] {
  return declaredValueChoices(outline, header).map((choice) => ({
    id: choice.value,
    label: choice.value,
    count: choice.count,
    empty: choice.empty,
  }));
}

export function declaredTagPicks(outline: DeclaredOutline): DeclaredPick[] {
  return declaredTagChoices(outline).map((choice) => ({
    id: choice.tag,
    label: choice.tag,
    count: choice.count,
  }));
}

/**
 * Quick Pick, confirmation, and the checks around those waits.
 * The execution boundary checks the returned gate again.
 */
export async function conductDeclaredRowSelection(input: {
  started: DeclaredRowRunContext | undefined;
  kind: "parameter" | "exampleTag";
  pick: (step: "header" | "value" | "tag", items: readonly DeclaredPick[]) => Promise<string | undefined>;
  confirm: (notice: DeclaredRowNotice) => Promise<boolean>;
  reload: () => DeclaredRowRunContext | undefined;
}): Promise<DeclaredRowInteractionResult> {
  const started = input.started;
  if (!started) {
    return { action: "stop", reason: "not-outline" };
  }
  if (!started.projectDir || !started.testTarget) {
    return { action: "stop", reason: "no-project" };
  }
  if (started.outline.rows.length === 0) {
    return { action: "stop", reason: "empty" };
  }

  let criterion: DeclaredRowQuery;
  if (input.kind === "parameter") {
    const header = await input.pick("header", declaredHeaderPicks(started.outline));
    if (header === undefined) {
      return { action: "stop", reason: "canceled" };
    }
    if (contextDrifted(started, input.reload())) {
      return { action: "stop", reason: "stale-pick" };
    }
    const value = await input.pick("value", declaredValuePicks(started.outline, header));
    if (value === undefined) {
      return { action: "stop", reason: "canceled" };
    }
    criterion = { kind: "parameter", header, value };
  } else {
    const tags = declaredTagPicks(started.outline);
    if (tags.length === 0) {
      return { action: "stop", reason: "empty" };
    }
    const tag = await input.pick("tag", tags);
    if (tag === undefined) {
      return { action: "stop", reason: "canceled" };
    }
    criterion = { kind: "exampleTag", tag };
  }

  const picked = input.reload();
  if (contextDrifted(started, picked) || !picked) {
    return { action: "stop", reason: "stale-pick" };
  }
  const plan = planDeclaredRowRun(picked, criterion);
  if (plan.status !== "ready") {
    return { action: "stop", reason: plan.status };
  }
  if (plan.strategy.precision === "approximate") {
    const accepted = await input.confirm(plan.notice);
    if (!accepted) {
      return { action: "stop", reason: "canceled" };
    }
  }
  const confirmed = input.reload();
  const gate = gateFrom(picked, plan);
  if (!confirmed || !gateHolds(gate, confirmed)) {
    return { action: "stop", reason: "stale-confirm" };
  }
  return { action: "run", targets: plan.targets, gate, notice: plan.notice };
}

export type DeclaredSelectionGateFailure =
  | "source"
  | "identity"
  | "rows"
  | "project"
  | "runner"
  | "strategy";

/** After preflight and any other wait, before the process is admitted. */
export function reviewDeclaredSelectionGate(
  gate: DeclaredSelectionGate,
  current: {
    source: SourceRead;
    projectDir: string;
    testTarget: string;
    runner: DotnetTestRunner;
    mapping: FilterMappingConfig;
    facts: ProjectSelectionFacts;
    feature?: FeatureInfo;
    scenario?: ScenarioInfo;
  },
): { ok: true } | { ok: false; reason: DeclaredSelectionGateFailure } {
  if (!current.source.readable || current.source.revision !== gate.sourceRevision) {
    return { ok: false, reason: "source" };
  }
  if (
    !current.feature ||
    !current.scenario ||
    current.feature.filePath !== gate.featurePath ||
    current.scenario.line !== gate.scenarioLine ||
    current.scenario.name !== gate.scenarioName
  ) {
    return { ok: false, reason: "identity" };
  }
  if (current.projectDir !== gate.projectDir || current.testTarget !== gate.testTarget) {
    return { ok: false, reason: "project" };
  }
  if (current.runner !== gate.runner) {
    return { ok: false, reason: "runner" };
  }
  const outline = readDeclaredOutline(current.feature, current.scenario);
  const byKey = new Map(outline.rows.map((row) => [row.key, row]));
  const examples = current.scenario.examples ?? [];
  const targets: RunTarget[] = [];
  for (const requested of gate.requested) {
    const row = byKey.get(requested.key);
    const example = row ? examples.find((candidate) => candidate.rowIndex === row.rowIndex) : undefined;
    if (!row || row.fingerprint !== requested.fingerprint || !example) {
      return { ok: false, reason: "rows" };
    }
    targets.push({
      kind: "outlineRow",
      feature: current.feature,
      scenario: current.scenario,
      example,
    });
  }
  const strategy = resolveInvocationSelection({
    targets,
    domains: [{ name: current.feature.name, features: [current.feature] }],
    mapping: current.mapping,
    runner: current.runner,
    facts: current.facts,
    projectDir: current.projectDir,
  });
  if (!sameStrategy(gate, strategy)) {
    return { ok: false, reason: "strategy" };
  }
  return { ok: true };
}

function rowFilterRepresents(example: OutlineExample, mapping: FilterMappingConfig): boolean {
  if (mapping.outlineRowFilter === "scenarioOnly") {
    return false;
  }
  return buildOutlineRowFilter(example) !== undefined;
}

function scenarioFilter(context: DeclaredRowRunContext): string | undefined {
  return buildFilter(
    { kind: "scenario", feature: context.feature, scenario: context.scenario },
    context.mapping,
  );
}

function alsoIncluded(
  feature: FeatureInfo,
  scenario: ScenarioInfo,
  requested: readonly DeclaredRow[],
): DeclaredRow[] {
  const requestedKeys = new Set(requested.map((row) => row.key));
  const filters = new Set(
    requested
      .map((row) => scenario.examples?.find((example) => example.rowIndex === row.rowIndex))
      .map((example) => (example ? buildOutlineRowFilter(example) : undefined))
      .filter((filter): filter is string => !!filter),
  );
  return readDeclaredOutline(feature, scenario).rows.filter((row) => {
    if (requestedKeys.has(row.key)) {
      return false;
    }
    const example = scenario.examples?.find((candidate) => candidate.rowIndex === row.rowIndex);
    const filter = example ? buildOutlineRowFilter(example) : undefined;
    return !!filter && filters.has(filter);
  });
}

function contextDrifted(
  started: DeclaredRowRunContext,
  current: DeclaredRowRunContext | undefined,
): boolean {
  if (!current) {
    return true;
  }
  return (
    current.feature.filePath !== started.feature.filePath ||
    current.scenario.line !== started.scenario.line ||
    current.scenario.name !== started.scenario.name ||
    current.sourceRevision !== started.sourceRevision ||
    current.projectDir !== started.projectDir ||
    current.testTarget !== started.testTarget ||
    current.runner !== started.runner
  );
}

function gateFrom(context: DeclaredRowRunContext, plan: Extract<DeclaredRowPlan, { status: "ready" }>): DeclaredSelectionGate {
  return {
    featurePath: context.feature.filePath,
    scenarioLine: context.scenario.line,
    scenarioName: context.scenario.name,
    sourceRevision: context.sourceRevision,
    requested: plan.requested,
    projectDir: context.projectDir,
    testTarget: context.testTarget,
    runner: context.runner,
    strategy: {
      precision: plan.strategy.precision,
      ...(plan.strategy.reason ? { reason: plan.strategy.reason } : {}),
      ...(plan.strategy.vstestFilter !== undefined ? { vstestFilter: plan.strategy.vstestFilter } : {}),
    },
  };
}

function gateHolds(gate: DeclaredSelectionGate, current: DeclaredRowRunContext): boolean {
  const verdict = reviewDeclaredSelectionGate(gate, {
    source: { readable: true, revision: current.sourceRevision },
    projectDir: current.projectDir,
    testTarget: current.testTarget,
    runner: current.runner,
    mapping: current.mapping,
    facts: current.facts,
    feature: current.feature,
    scenario: current.scenario,
  });
  return verdict.ok;
}

function sameStrategy(gate: DeclaredSelectionGate, strategy: SelectionStrategy): boolean {
  return (
    strategy.precision === gate.strategy.precision &&
    strategy.reason === gate.strategy.reason &&
    strategy.vstestFilter === gate.strategy.vstestFilter &&
    strategy.runner === gate.runner
  );
}
