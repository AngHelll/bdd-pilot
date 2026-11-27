import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { after, before, describe, it } from "node:test";
import { MODE_PROFILES } from "../../core/config/types";
import { runDotnetTest, type RunResult } from "../../core/runner/dotnetTest";
import {
  resetTraceState,
  startTraceSession,
  trackController,
} from "../../core/observability/lifecycleTrace";

/**
 * Real child process that ignores SIGTERM, driven through the production
 * `runDotnetTest` + kill watchdog. Not part of `npm run test:unit`.
 *
 * Run: npm run test:unit && node --test out-test/test/integration/
 *
 * The child is a throwaway shell script in a temp dir. It is spawned detached,
 * so the watchdog's `kill(-pid)` reaches only its own process group. The script
 * exits on its own after ~10 s if nothing kills it.
 */

const FAKE_DOTNET = `#!/bin/sh
trap '' TERM
echo ready
i=0
while [ "$i" -lt 40 ]; do
  sleep 0.25
  i=$((i+1))
done
echo finished-without-signal
`;

interface TraceEvent {
  event: string;
  pid?: number;
  phase?: string;
  osSignal?: string;
  forced?: boolean;
  controllerId?: string;
  kind?: string;
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("cancel escalation with a SIGTERM-ignoring child", { skip: process.platform === "win32" }, () => {
  let tempDir = "";
  let childPid: number | undefined;
  const events: TraceEvent[] = [];

  before(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-pilot-cancel-"));
    const script = path.join(tempDir, "fake-dotnet.sh");
    fs.writeFileSync(script, FAKE_DOTNET, { mode: 0o755 });
    startTraceSession((line) => events.push(JSON.parse(line) as TraceEvent));
  });

  after(() => {
    if (childPid !== undefined && groupAlive(childPid)) {
      try {
        process.kill(-childPid, "SIGKILL");
      } catch {
        // already gone
      }
    }
    resetTraceState();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("escalates to SIGKILL on the owned group and reports a forced, canceled exit", { timeout: 15000 }, async () => {
    const controller = new AbortController();
    const controllerId = trackController(controller, { operationId: "it01", role: "run" });
    let markReady: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      markReady = resolve;
    });

    const pending: Promise<RunResult> = runDotnetTest(
      {
        dotnetPath: path.join(tempDir, "fake-dotnet.sh"),
        projectDir: tempDir,
        stage: "dev",
        mode: MODE_PROFILES.debug,
        resultsDir: "TestResults",
        trxFileName: "cancel-escalation.trx",
      },
      {
        onStdout: (chunk) => {
          if (chunk.includes("ready")) {
            markReady();
          }
        },
      },
      controller.signal,
    );

    await ready;
    const started = events.find((e) => e.event === "process.started");
    childPid = started?.pid;
    assert.ok(childPid, "process.started carries the child pid");
    assert.strictEqual(started?.controllerId, controllerId);

    controller.abort();
    const result = await pending;

    assert.strictEqual(result.canceled, true);
    assert.strictEqual(result.forced, true);
    assert.strictEqual(result.exitCode, null);

    const sequence = events
      .filter((e) => e.event.startsWith("process."))
      .map((e) => (e.event === "process.signal.requested" ? `signal:${e.phase}` : e.event));
    assert.deepStrictEqual(sequence, [
      "process.started",
      "signal:SIGTERM",
      "signal:SIGKILL",
      "process.exited",
    ]);

    const signals = events.filter((e) => e.event === "process.signal.requested");
    assert.ok(signals.every((e) => e.pid === childPid && e.controllerId === controllerId));

    const exited = events.find((e) => e.event === "process.exited");
    assert.strictEqual(exited?.osSignal, "SIGKILL");
    assert.strictEqual(exited?.forced, true);
    assert.strictEqual(groupAlive(childPid), false, "no member of the child's process group survives");
  });
});
