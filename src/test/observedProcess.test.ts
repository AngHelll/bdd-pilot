import * as assert from "assert";
import { EventEmitter } from "events";
import { describe, it } from "node:test";
import { isTraceEnabled, resetTraceState } from "../core/observability/lifecycleTrace";
import { MODE_PROFILES } from "../core/config/types";
import { RunRequest, runDotnetTest, type ObservedChild } from "../core/runner/dotnetTest";

function fakeChild(): EventEmitter & ObservedChild {
  const child = new EventEmitter() as EventEmitter & ObservedChild;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
}

const request: RunRequest = {
  dotnetPath: "dotnet",
  projectDir: "/tmp/bdd-pilot-observed",
  stage: "test",
  mode: MODE_PROFILES.parallel,
  resultsDir: "TestResults",
  trxFileName: "observed.trx",
};

describe("runDotnetTest observed process", () => {
  it("times the spawn event rather than the spawn return, with the trace off", async () => {
    resetTraceState();
    assert.strictEqual(isTraceEnabled(), false);
    const child = fakeChild();
    child.pid = 2_000_000_001;
    let clock = 0;
    const pending = runDotnetTest(request, {}, new AbortController().signal, {}, {
      spawn: () => {
        clock = 0;
        return child;
      },
      now: () => clock,
    });
    clock = 10;
    child.emit("spawn");
    clock = 40;
    child.emit("close", 0, null);
    const result = await pending;
    assert.strictEqual(result.processInterval?.status, "measured");
    assert.strictEqual(result.processInterval?.status === "measured" ? result.processInterval.durationMs : undefined, 30);
    assert.strictEqual(result.processClosedAfterCancel, false);
    assert.strictEqual(result.canceled, false);
  });

  it("keeps a watchdog give-up incomplete after a late close", async () => {
    resetTraceState();
    const child = fakeChild();
    const abort = new AbortController();
    let clock = 0;
    const pending = runDotnetTest(request, {}, abort.signal, {}, {
      spawn: () => child,
      now: () => clock,
    });
    clock = 5;
    child.emit("spawn");
    abort.abort();
    const result = await pending;
    clock = 80;
    child.emit("close", 0, null);
    assert.deepStrictEqual(result.processInterval, { kind: "test-process", status: "incomplete" });
    assert.strictEqual(result.processClosedAfterCancel, false);
    assert.strictEqual(result.forced, true);
  });

  it("marks closedAfterCancel only when close follows the abort", async () => {
    const before = fakeChild();
    before.pid = 2_000_000_001;
    const abort = new AbortController();
    let clock = 0;
    const pending = runDotnetTest(request, {}, abort.signal, {}, {
      spawn: () => before,
      now: () => clock,
    });
    clock = 1;
    before.emit("spawn");
    abort.abort();
    clock = 9;
    before.emit("close", null, "SIGTERM");
    const canceled = await pending;
    assert.strictEqual(canceled.processInterval?.status, "measured");
    assert.strictEqual(canceled.processInterval?.status === "measured" ? canceled.processInterval.durationMs : undefined, 8);
    assert.strictEqual(canceled.processClosedAfterCancel, true);
    assert.strictEqual(canceled.canceled, true);

    const after = fakeChild();
    after.pid = 2_000_000_001;
    let later = 0;
    const finished = runDotnetTest(request, {}, new AbortController().signal, {}, {
      spawn: () => after,
      now: () => later,
    });
    later = 2;
    after.emit("spawn");
    later = 6;
    after.emit("close", 0, null);
    const completed = await finished;
    assert.strictEqual(completed.processClosedAfterCancel, false);
    assert.strictEqual(completed.canceled, false);
  });

  it("does not turn a startup error into a measured close", async () => {
    const child = fakeChild();
    const pending = runDotnetTest(request, {}, new AbortController().signal, {}, {
      spawn: () => child,
      now: () => 0,
    });
    const rejected = pending.then(
      () => false,
      () => true,
    );
    child.emit("error", new Error("spawn failed"));
    assert.strictEqual(await rejected, true);
    child.emit("close", 0, null);
    assert.strictEqual(await rejected, true);
  });
});
