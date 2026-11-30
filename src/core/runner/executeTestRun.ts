import * as path from "path";
import { loadStageEnv } from "../config/envFile";
import { MODE_PROFILES, ParallelismMode, RunnerSettings, Stage } from "../config/types";
import { DomainGroup } from "../gherkin/model";
import { acceptedSummary, loadRunResults, UnifiedSummary } from "../results/resultLoader";
import {
  beginResultRead,
  createInvocationTiming,
  finishResultRead,
  type InvocationTiming,
  noteProcessObservation,
} from "../results/observedTiming";
import { ResultAcceptance } from "../results/resultAcceptance";
import { ScenarioRunRecord } from "../results/runHistory";
import { sanitize } from "../../security/sanitizer";
import { RunTarget } from "./runTarget";
import { LiveProgressParser, LiveProgressState, TestCompletionEvent } from "./liveProgress";
import { matchRunTarget } from "./matchRunTarget";
import { isTraceEnabled, operationIdFrom, trace, withResultContext } from "../observability/lifecycleTrace";
import {
  buildArgs,
  runDotnetTest as defaultRunDotnetTest,
  RunCallbacks,
  RunRequest as DotnetRunRequest,
  RunResult,
} from "./dotnetTest";
import { resolveRunSettingsPath } from "./runSettingsPath";
import { resolveEffectiveRunFlags } from "./stageRunFlags";
import { SentSelection } from "../results/executionRecord";
import { readTestRunner } from "./testRunner";
import { SelectionStrategy } from "./selectionResolver";
import { createRunTrxFileName, resolveTrxPath } from "./trxArgs";

export type RunDotnetTestFn = (
  req: DotnetRunRequest,
  callbacks: RunCallbacks,
  signal: AbortSignal,
) => Promise<RunResult>;

export interface DotnetTestRequestInput {
  settings: RunnerSettings;
  stage: Stage;
  mode: ParallelismMode;
  projectDir: string;
  testTarget?: string;
  filter?: string;
  mtpFilterArgs?: string[];
  trxFileName: string;
  extraEnv?: Record<string, string>;
  /** First workspace folder, when the caller has one. Never read from VS Code here. */
  workspaceRoot?: string;
}

/** Pure `dotnet test` request. Callers own dialogs, debug launch, and pre-command text. */
export function buildDotnetTestRequest(input: DotnetTestRequestInput): DotnetRunRequest {
  const effective = resolveEffectiveRunFlags({
    stage: input.stage,
    runConfiguration: input.settings.runConfiguration,
    runSettingsPath: input.settings.runSettingsPath,
    byStage: input.settings.runByStage ?? {},
  });
  const resolution = resolveRunSettingsPath(input.workspaceRoot, effective.runSettingsPath);
  const configuration = effective.runConfiguration.trim() || undefined;
  return {
    dotnetPath: input.settings.dotnetPath,
    projectDir: input.projectDir,
    testTarget: input.testTarget,
    filter: input.filter,
    mtpFilterArgs: input.mtpFilterArgs,
    stage: input.stage,
    mode: MODE_PROFILES[input.mode],
    resultsDir: "TestResults",
    trxFileName: input.trxFileName,
    configuration,
    noBuild: input.settings.runNoBuild,
    settingsPath: resolution.settingsPath,
    cliVerbosity: input.settings.runCliVerbosity.trim() || undefined,
    blame: input.settings.runBlame || undefined,
    blameHang: input.settings.runBlameHang === "on" || undefined,
    blameHangTimeout:
      input.settings.runBlameHang === "on"
        ? input.settings.runBlameHangTimeout.trim() || "10m"
        : undefined,
    extraEnv: input.extraEnv,
    runner: readTestRunner(input.projectDir, {
      ...process.env,
      ...(input.extraEnv ?? {}),
    }),
  };
}

/**
 * Match TRX/Cucumber rows to the requested targets.
 * `errorMessage` stays raw. Callers sanitize when they copy into history or snapshots.
 * Zero matches fall back to one row per result (`featurePath: ""`, `scenarioLine: 0`).
 */
export function matchScenarioRecords(
  targets: RunTarget[],
  summary: UnifiedSummary,
  domains: DomainGroup[] = [],
): ScenarioRunRecord[] {
  const scenarios: ScenarioRunRecord[] = [];
  for (const result of summary.results) {
    const match = matchRunTarget(targets, result.testName, domains);
    if (match) {
      const row: ScenarioRunRecord = {
        featurePath: match.feature.filePath,
        scenarioLine: match.scenario.line,
        scenarioName: match.scenario.name,
        outcome: result.outcome,
        durationMs: result.durationMs,
        errorMessage: result.errorMessage,
      };
      if (match.target.kind === "outlineRow") {
        row.rowIndex = match.target.example.rowIndex;
      }
      scenarios.push(row);
    }
  }
  if (scenarios.length === 0) {
    for (const result of summary.results) {
      scenarios.push({
        featurePath: "",
        scenarioLine: 0,
        scenarioName: result.testName,
        outcome: result.outcome,
        durationMs: result.durationMs,
        errorMessage: result.errorMessage,
      });
    }
  }
  return scenarios;
}

export interface ExecuteTestRunInput {
  targets: RunTarget[];
  rawFilter?: string;
  stage: Stage;
  mode: ParallelismMode;
  settings: RunnerSettings;
  projectDir: string;
  testTarget?: string;
  domains?: DomainGroup[];
  totalExpected?: number;
  workspaceRoot?: string;
  /** Minted by RunService. This function does not create another id. */
  executionId: string;
  signal?: AbortSignal;
  onOutput?: (chunk: string) => void;
  onStart?: (command: string) => void;
  onProgress?: (state: LiveProgressState, event?: TestCompletionEvent) => void;
  /**
   * Wall-clock start of this invocation, after the TRX name is chosen and before the process.
   * The same number is the acceptance clock. Callers must not replace it with a shared field.
   */
  onRunStarted?: (startedAt: number) => void;
  /** Argv of the `dotnet test` process, before stdout is captured. */
  onEffectiveCommand?: (dotnetPath: string, args: string[]) => void;
  /** Strategy already chosen for this invocation. This function does not resolve another. */
  selection: SelectionStrategy;
  /**
   * Fired after the TRX path is designated and before spawn.
   * Carries the clock and the selection that will actually be sent.
   */
  onInvocationPrepared?: (prepared: { startedAt: number; sent: SentSelection }) => void;
  /** Test seam. Production uses `runDotnetTest`. */
  runDotnetTest?: RunDotnetTestFn;
  /** Invocation bag. Created here when the caller did not pass one. */
  timing?: InvocationTiming;
}

export interface ExecuteTestRunResult {
  filter?: string;
  exitCode: number | null;
  canceled: boolean;
  forced?: boolean;
  /** Path returned by the runner. May be relative. */
  trxPath: string;
  /** Absolute path stored on history when a results file was named. */
  absoluteTrxPath?: string;
  /** Decision returned by the loader. Summary is derived from this value. */
  acceptance: ResultAcceptance;
  /** Wall clock captured before the process. Duration and evidence use this number. */
  startedAt: number;
  /** Loaded summary. `errorMessage` values stay raw. Absent when the decision rejects. */
  summary?: UnifiedSummary;
  /** Sanitized stdout, stderr, and command line. */
  outputBuffer: string;
  liveState: LiveProgressState;
  /**
   * Matched rows for the caller to copy into history.
   * `errorMessage` stays raw. Empty when no summary was loaded.
   */
  matchedScenarios: ScenarioRunRecord[];
  /** Same bag the caller passed, with this run's process and read marks. */
  timing: InvocationTiming;
}

/**
 * Authorized BDD execution: filter, `dotnet test`, sanitized capture, result load, match.
 * The caller has already applied preflight. This function does not persist or present anything.
 */
export async function executeTestRun(input: ExecuteTestRunInput): Promise<ExecuteTestRunResult> {
  const selection = input.selection;
  const filter = selection.vstestFilter;
  const loadedEnv = loadStageEnv(input.projectDir, input.stage);
  const trxFileName = createRunTrxFileName(input.executionId);
  const timing = input.timing ?? createInvocationTiming();
  const startedAt = Date.now();
  timing.bracketStart = performance.now();
  const progressParser = new LiveProgressParser(input.totalExpected);
  const dotnetReq = buildDotnetTestRequest({
    settings: input.settings,
    stage: input.stage,
    mode: input.mode,
    projectDir: input.projectDir,
    testTarget: input.testTarget,
    filter,
    mtpFilterArgs: selection.mtp.mode === "resolved" ? selection.mtp.args : undefined,
    trxFileName,
    extraEnv: loadedEnv.vars,
    workspaceRoot: input.workspaceRoot,
  });
  const sent: SentSelection = {
    ...(filter !== undefined ? { vstestFilter: filter } : {}),
    mtp:
      selection.mtp.mode === "resolved"
        ? { mode: "resolved", args: selection.mtp.args.slice() }
        : { mode: "legacy" },
    trxPath: path.resolve(resolveTrxPath(input.projectDir, "TestResults", trxFileName)),
  };
  input.onRunStarted?.(startedAt);
  input.onInvocationPrepared?.({ startedAt, sent });

  let outputBuffer = "";
  const capture = (chunk: string): void => {
    const clean = sanitize(chunk);
    outputBuffer += clean;
    input.onOutput?.(clean);
    for (const event of progressParser.feed(clean)) {
      input.onProgress?.(progressParser.getState(), event);
    }
  };

  const run = input.runDotnetTest ?? defaultRunDotnetTest;
  const result = await run(
    dotnetReq,
    {
      onStart: (cmd) => {
        input.onEffectiveCommand?.(dotnetReq.dotnetPath, buildArgs(dotnetReq));
        input.onStart?.(cmd);
        capture(`[bdd-pilot] ${sanitize(cmd)}\n`);
      },
      onStdout: capture,
      onStderr: capture,
    },
    input.signal ?? new AbortController().signal,
  );

  noteProcessObservation(timing, {
    interval: result.processInterval,
    spawnAt: result.processSpawnAt,
    closeAt: result.processCloseAt,
    closedAfterCancel: result.processClosedAfterCancel,
  });
  beginResultRead(timing);
  const acceptance = withResultContext(
    { operationId: operationIdFrom(input.signal), runStartedAt: startedAt },
    () => loadRunResults(input.projectDir, result.trxPath, { mode: "run", startedAt }),
  );
  const summary = acceptedSummary(acceptance);
  const matchStarted = isTraceEnabled() ? performance.now() : 0;
  const matchedScenarios = summary
    ? matchScenarioRecords(input.targets, summary, input.domains ?? [])
    : [];
  finishResultRead(timing);
  if (matchStarted) {
    trace("results.matched", {
      operationId: operationIdFrom(input.signal),
      executionId: input.executionId,
      durationMs: Math.round(performance.now() - matchStarted),
      matched: matchedScenarios.length,
      total: summary?.total ?? 0,
    });
  }
  return {
    filter,
    exitCode: result.exitCode,
    canceled: result.canceled,
    forced: result.forced,
    trxPath: result.trxPath,
    absoluteTrxPath: toAbsoluteTrxPath(result.trxPath),
    acceptance,
    startedAt,
    summary,
    outputBuffer,
    liveState: progressParser.getState(),
    matchedScenarios,
    timing,
  };
}

function toAbsoluteTrxPath(trxPath: string | undefined): string | undefined {
  if (!trxPath) {
    return undefined;
  }
  return path.isAbsolute(trxPath) ? trxPath : path.resolve(trxPath);
}
