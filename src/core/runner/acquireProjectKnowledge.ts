import { spawn } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { isTraceEnabled, operationIdFrom, trace } from "../observability/lifecycleTrace";
import { buildMsbuildEvaluationArgs, parseMsbuildEvaluation, sdkSwitchUnsupported } from "../project/msbuildQuery";
import {
  ProjectSnapshot,
  snapshotFromEvaluation,
  snapshotWithoutEvaluation,
} from "../project/projectSnapshot";
import { noteProcessExit, noteProcessStart, noteProcessUnobserved } from "../observability/lifecycleTrace";
import {
  ABORT_KILL_FORCE_WAIT_MS,
  ABORT_KILL_GRACE_MS,
  ProcessTreeKillPlan,
  shouldDetachForProcessGroup,
  startAbortKillWatchdog,
} from "./processTree";

/** Bound for one evaluation. Not a prediction of solution size. */
export const ACQUISITION_TIMEOUT_MS = 20_000;
/** Stdout above this is invalid. The bytes are not kept or traced. */
export const ACQUISITION_OUTPUT_LIMIT_BYTES = 1024 * 1024;

export interface AcquireProjectKnowledgeInput {
  dotnetPath: string;
  testTarget: string | undefined;
  projectDir: string;
  /** Empty omits `-p:Configuration`, matching a `dotnet test` that omits `--configuration`. */
  configuration: string;
  trusted: boolean;
  signal: AbortSignal;
  timeoutMs?: number;
  outputLimitBytes?: number;
  graceMs?: number;
  forceWaitMs?: number;
  spawnProcess?: (
    command: string,
    args: readonly string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv; detached?: boolean; shell: false },
  ) => ObservedEvaluationChild;
  killProcess?: (pid: number | undefined, phase: "term" | "kill") => void;
}

interface ObservedStream {
  on(event: "data", listener: (chunk: Buffer | string) => void): void;
}

interface ObservedEvaluationChild {
  pid?: number;
  stdout?: ObservedStream | null;
  stderr?: ObservedStream | null;
  on(event: "error", listener: (error: Error) => void): void;
  on(event: "close", listener: (code: number | null, osSignal: NodeJS.Signals | null) => void): void;
}

export async function acquireProjectKnowledge(input: AcquireProjectKnowledgeInput): Promise<ProjectSnapshot> {
  const started = performance.now();
  const finish = (snapshot: ProjectSnapshot): ProjectSnapshot => {
    const done = { ...snapshot, durationMs: Math.round(performance.now() - started) };
    if (isTraceEnabled()) {
      trace("project.acquire.finish", {
        operationId: operationIdFrom(input.signal),
        durationMs: done.durationMs,
        evaluation: done.evaluation,
        failure: done.failure,
        tokens: done.trace,
      });
    }
    return done;
  };

  if (isTraceEnabled()) {
    trace("project.acquire.start", { operationId: operationIdFrom(input.signal) });
  }
  if (input.signal.aborted) {
    return finish(snapshotWithoutEvaluation({ ...input, failure: "canceled" }));
  }
  if (!input.trusted) {
    return finish(snapshotWithoutEvaluation({ ...input, failure: "trust-withheld" }));
  }
  const csproj = csprojPath(input.testTarget, input.projectDir);
  if (!csproj) {
    return finish(snapshotWithoutEvaluation({ ...input, failure: "not-a-csproj" }));
  }
  if (!fs.existsSync(csproj)) {
    return finish(snapshotWithoutEvaluation({ ...input, failure: "failed" }));
  }

  const evaluated = await runEvaluation(input, csproj);
  return finish(evaluated);
}

function csprojPath(testTarget: string | undefined, projectDir: string): string | undefined {
  if (!testTarget?.toLowerCase().endsWith(".csproj")) {
    return undefined;
  }
  return path.isAbsolute(testTarget) ? testTarget : path.join(projectDir, testTarget);
}

function runEvaluation(input: AcquireProjectKnowledgeInput, csproj: string): Promise<ProjectSnapshot> {
  const args = buildMsbuildEvaluationArgs(csproj, input.configuration);
  const timeoutMs = input.timeoutMs ?? ACQUISITION_TIMEOUT_MS;
  const outputLimit = input.outputLimitBytes ?? ACQUISITION_OUTPUT_LIMIT_BYTES;
  const spawnProcess = input.spawnProcess ?? defaultSpawn;
  const childAbort = new AbortController();
  let timedOut = false;
  let overflow = false;

  return new Promise((resolve) => {
    let settled = false;
    let stdoutBytes = 0;
    const stdoutChunks: Buffer[] = [];
    let stderrText = "";
    let disposeWatchdog = (): void => undefined;
    const timer: { id?: ReturnType<typeof setTimeout> } = {};

    const settle = (snapshot: ProjectSnapshot): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer.id) {
        clearTimeout(timer.id);
      }
      disposeWatchdog();
      input.signal.removeEventListener("abort", onParentAbort);
      resolve(snapshot);
    };

    const onParentAbort = (): void => {
      childAbort.abort();
    };

    if (input.signal.aborted) {
      settle(snapshotWithoutEvaluation({ ...input, failure: "canceled" }));
      return;
    }
    input.signal.addEventListener("abort", onParentAbort, { once: true });

    let child: ObservedEvaluationChild;
    try {
      child = spawnProcess(input.dotnetPath, args, {
        cwd: input.projectDir,
        env: process.env,
        detached: shouldDetachForProcessGroup(process.platform),
        shell: false,
      });
    } catch {
      settle(snapshotWithoutEvaluation({ ...input, failure: "spawn-error" }));
      return;
    }

    noteProcessStart(input.signal, { pid: child.pid, kind: "msbuild-evaluate" });
    disposeWatchdog = startAbortKillWatchdog(
      () => child.pid,
      childAbort.signal,
      {
        onForce: () => undefined,
        onGiveUp: () => {
          noteProcessUnobserved(input.signal, timedOut ? "acquisition-timeout" : "acquisition-canceled");
          settle(snapshotWithoutEvaluation({ ...input, failure: timedOut ? "timeout" : "canceled" }));
        },
      },
      {
        graceMs: input.graceMs ?? ABORT_KILL_GRACE_MS,
        forceWaitMs: input.forceWaitMs ?? ABORT_KILL_FORCE_WAIT_MS,
        ...(input.killProcess
          ? { execute: (plan: ProcessTreeKillPlan) => forwardKill(plan, child.pid, input.killProcess) }
          : {}),
      },
    );

    timer.id = setTimeout(() => {
      timedOut = true;
      childAbort.abort();
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stdoutBytes += buffer.length;
      if (stdoutBytes > outputLimit) {
        overflow = true;
        stdoutChunks.length = 0;
        childAbort.abort();
        return;
      }
      stdoutChunks.push(buffer);
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      if (stderrText.length >= 4096) {
        return;
      }
      stderrText += chunk.toString();
      if (stderrText.length > 4096) {
        stderrText = stderrText.slice(0, 4096);
      }
    });

    child.on("error", () => {
      noteProcessUnobserved(input.signal, "spawn-error");
      settle(snapshotWithoutEvaluation({ ...input, failure: "spawn-error" }));
    });

    child.on("close", (code) => {
      noteProcessExit(input.signal, { exitCode: code, forced: timedOut || overflow });
      if (input.signal.aborted && !timedOut) {
        settle(snapshotWithoutEvaluation({ ...input, failure: "canceled" }));
        return;
      }
      if (timedOut) {
        settle(snapshotWithoutEvaluation({ ...input, failure: "timeout" }));
        return;
      }
      if (overflow) {
        settle(snapshotWithoutEvaluation({ ...input, failure: "invalid-output" }));
        return;
      }
      if (code !== 0) {
        const failure = sdkSwitchUnsupported(stderrText) ? "sdk-unsupported" : "failed";
        settle(snapshotWithoutEvaluation({ ...input, failure }));
        return;
      }
      const parsed = parseMsbuildEvaluation(Buffer.concat(stdoutChunks).toString("utf8"));
      if (!parsed) {
        settle(snapshotWithoutEvaluation({ ...input, failure: "invalid-output" }));
        return;
      }
      settle(snapshotFromEvaluation({ ...input, evaluation: parsed }));
    });

  });
}

function forwardKill(
  plan: ProcessTreeKillPlan,
  pid: number | undefined,
  kill: ((pid: number | undefined, phase: "term" | "kill") => void) | undefined,
): void {
  if (!kill || plan.kind === "skip") {
    return;
  }
  if (plan.kind === "posix-group") {
    kill(pid, plan.signal === "SIGKILL" ? "kill" : "term");
    return;
  }
  kill(pid, plan.args.includes("/F") ? "kill" : "term");
}

function defaultSpawn(
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; detached?: boolean; shell: false },
): ObservedEvaluationChild {
  return spawn(command, args, options);
}
