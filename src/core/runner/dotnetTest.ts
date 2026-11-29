import { spawn } from "child_process";
import * as path from "path";
import { ModeProfile, Stage } from "../config/types";
import { ObservedInterval, watchChildProcess } from "../results/observedTiming";
import {
  noteProcessExit,
  noteProcessStart,
  noteProcessUnobserved,
} from "../observability/lifecycleTrace";
import { appendMtpFilterArgs } from "./mtpFilter";
import {
  isCanceledOnClose,
  shouldDetachForProcessGroup,
  startAbortKillWatchdog,
} from "./processTree";
import { DotnetTestRunner } from "./testRunner";

export interface RunRequest {
  dotnetPath: string;
  projectDir: string;
  /** Optional `.csproj`, `.sln`, or `.slnx` path passed to `dotnet test`. */
  testTarget?: string;
  /** Value for --filter, or undefined to run everything. */
  filter?: string;
  /**
   * MTP arguments already resolved for this invocation.
   * When present, they are appended as-is and `filter` is not translated.
   */
  mtpFilterArgs?: string[];
  stage: Stage;
  mode: ModeProfile;
  /** Directory (relative to projectDir or absolute) for TRX results. */
  resultsDir: string;
  /** File name for the TRX logger output. */
  trxFileName: string;
  /** `Debug` or `Release`; omit flag when unset. */
  configuration?: string;
  /** When true, passes `--no-build`. */
  noBuild?: boolean;
  /** Absolute path to `.runsettings` for `--settings`. */
  settingsPath?: string;
  /** `dotnet test --verbosity` level; omit when unset. */
  cliVerbosity?: string;
  /** When true, passes `--blame`. */
  blame?: boolean;
  /** When true, passes `--blame-hang` and hang timeout. */
  blameHang?: boolean;
  /** Value for `--blame-hang-timeout` when blameHang is true. */
  blameHangTimeout?: string;
  /**
   * Extra environment variables (e.g. parsed from config/.env.<stage>) merged
   * into the child process environment. Never logged or persisted.
   */
  extraEnv?: Record<string, string>;
  /**
   * Test host `dotnet test` will launch. Omitted means VSTest, so existing
   * callers keep today's argv.
   */
  runner?: DotnetTestRunner;
}

export interface BuildArgsOptions {
  /** When false, omits xUnit RunSettings after `--` (debug launch). Default true. */
  includeXUnitRunSettings?: boolean;
}

export interface RunResult {
  exitCode: number | null;
  canceled: boolean;
  trxPath: string;
  /** True when abort escalated to SIGKILL / taskkill /F or the close never arrived. */
  forced?: boolean;
  /** Spawn event to close. Missing when this result was produced by a test double. */
  processInterval?: ObservedInterval;
  processSpawnAt?: number;
  processCloseAt?: number;
  /** True only when close ran after the invocation signal was already aborted. */
  processClosedAfterCancel?: boolean;
}

export interface ObservedChild {
  pid?: number;
  stdout: { on(event: "data", listener: (chunk: Buffer) => void): void } | null;
  stderr: { on(event: "data", listener: (chunk: Buffer) => void): void } | null;
  on(event: "spawn", listener: () => void): void;
  on(event: "error", listener: (err: Error) => void): void;
  on(event: "close", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
}

export interface DotnetTestDeps {
  spawn?: (
    command: string,
    args: readonly string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv; detached?: boolean },
  ) => ObservedChild;
  now?: () => number;
}

export interface RunCallbacks {
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  onStart?: (command: string) => void;
}

/**
 * Builds the argument vector for `dotnet test`. Kept pure for unit testing.
 */
export function buildArgs(req: RunRequest, options: BuildArgsOptions = {}): string[] {
  if (req.runner === "mtp") {
    return buildMtpArgs(req);
  }
  const includeXUnit = options.includeXUnitRunSettings !== false;
  const args = ["test"];
  if (req.testTarget && isExplicitTestTarget(req.testTarget)) {
    args.push(req.testTarget);
  }

  const configuration = req.configuration?.trim();
  if (configuration) {
    args.push("--configuration", configuration);
  }
  if (req.noBuild) {
    args.push("--no-build");
  }
  if (req.settingsPath?.trim()) {
    args.push("--settings", req.settingsPath.trim());
  }

  const cliVerbosity = req.cliVerbosity?.trim();
  if (cliVerbosity) {
    args.push("--verbosity", cliVerbosity);
  }
  if (req.blame) {
    args.push("--blame");
  }
  if (req.blameHang) {
    args.push("--blame-hang");
    const timeout = req.blameHangTimeout?.trim() || "10m";
    args.push("--blame-hang-timeout", timeout);
  }

  args.push("--nologo", "--logger", `trx;LogFileName=${req.trxFileName}`, "--results-directory", req.resultsDir);

  if (req.filter && req.filter.trim().length > 0) {
    args.push("--filter", req.filter);
  }

  if (includeXUnit) {
    // Pass xUnit parallelism as RunSettings on the command line so we don't have
    // to mutate the project's xunit.runner.json on disk.
    args.push(
      "--",
      `xUnit.MaxParallelThreads=${req.mode.maxParallelThreads}`,
      `xUnit.ParallelizeTestCollections=${req.mode.parallelizeTestCollections}`,
      `xUnit.ParallelizeAssembly=${req.mode.parallelizeAssembly}`,
    );
  }

  return args;
}

/**
 * MTP argv locked from `dotnet test --help` in `samples/mtp-bdd` on 2026-10-23.
 * TRX comes from `--report-trx` / `--report-trx-filename`. No VSTest `--filter`,
 * `--logger`, or xUnit v2 RunSettings. `--output Detailed` is what prints
 * `passed` / `failed` / `skipped` lines.
 */
function buildMtpArgs(req: RunRequest): string[] {
  const args = ["test"];
  if (req.testTarget && isExplicitTestTarget(req.testTarget)) {
    args.push(req.testTarget);
  }

  const configuration = req.configuration?.trim();
  if (configuration) {
    args.push("--configuration", configuration);
  }
  if (req.noBuild) {
    args.push("--no-build");
  }

  const cliVerbosity = req.cliVerbosity?.trim();
  if (cliVerbosity) {
    args.push("--verbosity", cliVerbosity);
  }

  args.push(
    "--results-directory",
    req.resultsDir,
    "--report-trx",
    "--report-trx-filename",
    req.trxFileName,
    "--output",
    "Detailed",
  );
  if (req.mtpFilterArgs && req.mtpFilterArgs.length > 0) {
    args.push(...req.mtpFilterArgs);
  } else {
    appendMtpFilterArgs(args, req.filter);
  }
  return args;
}

function isExplicitTestTarget(target: string): boolean {
  const lower = target.toLowerCase();
  return lower.endsWith(".csproj") || lower.endsWith(".sln") || lower.endsWith(".slnx");
}

/**
 * Builds the environment for the child process. Credentials come from the
 * framework's own gitignored .env files (passed in as extraEnv) and are merged
 * in memory only. STAGE is always injected last so it cannot be overridden.
 */
export function buildEnv(
  base: NodeJS.ProcessEnv,
  stage: Stage,
  extraEnv?: Record<string, string>,
): NodeJS.ProcessEnv {
  return { ...base, ...(extraEnv ?? {}), STAGE: stage };
}

export function resolveTrxPath(req: RunRequest): string {
  const dir = path.isAbsolute(req.resultsDir)
    ? req.resultsDir
    : path.join(req.projectDir, req.resultsDir);
  return path.join(dir, req.trxFileName);
}

export function runDotnetTest(
  req: RunRequest,
  callbacks: RunCallbacks,
  signal: AbortSignal,
  argsOptions: BuildArgsOptions = {},
  deps?: DotnetTestDeps,
): Promise<RunResult> {
  const args = buildArgs(req, argsOptions);
  const env = buildEnv(process.env, req.stage, req.extraEnv);
  const trxPath = resolveTrxPath(req);
  const now = deps?.now ?? (() => performance.now());

  callbacks.onStart?.(`${req.dotnetPath} ${args.join(" ")}`);

  return new Promise<RunResult>((resolve, reject) => {
    let settled = false;
    let forced = false;
    let disposeWatchdog = (): void => undefined;
    const settle = (result: RunResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      disposeWatchdog();
      resolve(result);
    };

    const spawnFn = deps?.spawn ?? ((command, commandArgs, options) => spawn(command, commandArgs, options));
    const child = spawnFn(req.dotnetPath, args, {
      cwd: req.projectDir,
      env,
      detached: shouldDetachForProcessGroup(process.platform),
    });
    noteProcessStart(signal, { pid: child.pid, kind: "dotnet-test" });
    const watch = watchChildProcess(child, signal, now);
    const observed = (): Pick<
      RunResult,
      "processInterval" | "processSpawnAt" | "processCloseAt" | "processClosedAfterCancel"
    > => {
      const shot = watch.snapshot();
      return {
        processInterval: shot.interval,
        processSpawnAt: shot.spawnAt,
        processCloseAt: shot.closeAt,
        processClosedAfterCancel: shot.closedAfterCancel,
      };
    };

    disposeWatchdog = startAbortKillWatchdog(
      () => child.pid,
      signal,
      {
        onForce: () => {
          forced = true;
        },
        onGiveUp: () => {
          watch.markCloseUnobserved();
          noteProcessUnobserved(signal, "watchdog-gave-up");
          settle({ exitCode: null, canceled: true, forced: true, trxPath, ...observed() });
        },
      },
    );

    child.stdout?.on("data", (d) => callbacks.onStdout?.(d.toString()));
    child.stderr?.on("data", (d) => callbacks.onStderr?.(d.toString()));

    child.on("error", (err) => {
      if ((err as NodeJS.ErrnoException).name === "AbortError" || signal.aborted) {
        noteProcessUnobserved(signal, "spawn-aborted");
        settle({ exitCode: null, canceled: true, forced, trxPath, ...observed() });
        return;
      }
      if (!settled) {
        noteProcessUnobserved(signal, "spawn-error");
        settled = true;
        disposeWatchdog();
        reject(err);
      }
    });

    child.on("close", (code, osSignal) => {
      noteProcessExit(signal, { exitCode: code, forced, osSignal });
      settle({
        exitCode: code,
        canceled: isCanceledOnClose(signal.aborted),
        forced,
        trxPath,
        ...observed(),
      });
    });
  });
}
