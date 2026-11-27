import * as assert from "assert";
import { describe, it } from "node:test";
import {
  resolveCancelIntent,
  startAbortKillWatchdog,
  type ProcessTreeKillPlan,
} from "../core/runner/processTree";
import {
  abortOwnedRun,
  acquireManagedRunLock,
  createRunOwnershipState,
  forceReleaseOwnedRun,
  ownsRun,
  releaseManagedRunLock,
  type RunOwnershipState,
} from "../core/runner/runOwnership";

/** Manual timer queue: tests fire callbacks explicitly, no wall-clock waits. */
function createTimerQueue() {
  const pending: Array<{ ms: number; fn: () => void; cleared: boolean }> = [];
  const setTimeoutFn = ((fn: () => void, ms: number) => {
    pending.push({ ms, fn, cleared: false });
    return pending.length as unknown as NodeJS.Timeout;
  }) as typeof setTimeout;
  const clearTimeoutFn = ((handle: NodeJS.Timeout) => {
    const entry = pending[(handle as unknown as number) - 1];
    if (entry) {
      entry.cleared = true;
    }
  }) as typeof clearTimeout;
  const fireNext = (): number | undefined => {
    const entry = pending.find((p) => !p.cleared);
    if (!entry) {
      return undefined;
    }
    entry.cleared = true;
    entry.fn();
    return entry.ms;
  };
  const live = (): number => pending.filter((p) => !p.cleared).length;
  return { setTimeoutFn, clearTimeoutFn, fireNext, live };
}

/** Mirrors how `runDotnetTest` binds the kill watchdog to the run signal. */
function watchProcess(controller: AbortController, pid: number) {
  const timers = createTimerQueue();
  const plans: ProcessTreeKillPlan[] = [];
  let gaveUp = 0;
  const dispose = startAbortKillWatchdog(
    () => pid,
    controller.signal,
    { onForce: () => undefined, onGiveUp: () => (gaveUp += 1) },
    {
      platform: "darwin",
      execute: (plan) => plans.push(plan),
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
    },
  );
  return { plans, timers, dispose, gaveUp: () => gaveUp };
}

/** `bddPilot.cancel` decision, read from the same state the extension uses. */
function cancelIntentFor(state: RunOwnershipState) {
  return resolveCancelIntent({
    hasActiveRun: !!state.activeRun,
    runAlreadyAborted: state.activeRun?.signal.aborted === true,
    debugActive: false,
  });
}

describe("runOwnership — command path", () => {
  // The command path claims via setActiveRun(controller); modeled as direct assignment.
  it("Run by command + Cancel of Pilot aborts the process controller", () => {
    const state = createRunOwnershipState();
    const controller = new AbortController();
    state.activeRun = controller;
    const proc = watchProcess(controller, 4242);

    assert.strictEqual(abortOwnedRun(state), controller);
    assert.ok(controller.signal.aborted);
    assert.deepStrictEqual(proc.plans, [{ kind: "posix-group", targetPid: -4242, signal: "SIGTERM" }]);
  });

  it("Cancel during preflight aborts the claimed controller before any process exists", () => {
    const state = createRunOwnershipState();
    const controller = new AbortController();
    state.activeRun = controller;

    abortOwnedRun(state);
    assert.ok(controller.signal.aborted);
    // A process spawned later on this signal starts its kill sequence immediately.
    const proc = watchProcess(controller, 77);
    assert.strictEqual(proc.plans[0]?.kind, "posix-group");
  });

  it("Force-unlock on a command run aborts and clears the same controller", () => {
    const state = createRunOwnershipState();
    const controller = new AbortController();
    state.activeRun = controller;

    assert.strictEqual(forceReleaseOwnedRun(state), controller);
    assert.ok(controller.signal.aborted);
    assert.strictEqual(state.activeRun, undefined);
  });
});

describe("runOwnership — Test Explorer path", () => {
  it("Run from Test Explorer + Cancel of Pilot aborts the process controller", () => {
    const state = createRunOwnershipState();
    const lock = acquireManagedRunLock(state);
    assert.ok(lock);
    const proc = watchProcess(lock, 5150);

    abortOwnedRun(state);

    assert.ok(lock.signal.aborted);
    assert.deepStrictEqual(proc.plans, [{ kind: "posix-group", targetPid: -5150, signal: "SIGTERM" }]);
  });

  it("Run from Test Explorer + native Stop aborts the same process controller", () => {
    const state = createRunOwnershipState();
    const lock = acquireManagedRunLock(state);
    assert.ok(lock);
    const proc = watchProcess(lock, 5151);

    // The token handler aborts its own signal, which is the lock.
    lock.abort();

    assert.strictEqual(proc.plans.length, 1);
    proc.dispose(); // child close
    const { matched } = releaseManagedRunLock(state, lock);
    assert.strictEqual(matched, true);
    assert.strictEqual(state.activeRun, undefined);
    assert.strictEqual(state.managedLockOwner, undefined);
  });
});

describe("runOwnership — E4a repeated cancel after the run finished", () => {
  it("is a no-op: nothing is aborted and the intent is none", () => {
    const state = createRunOwnershipState();
    const lock = acquireManagedRunLock(state);
    assert.ok(lock);
    releaseManagedRunLock(state, lock);

    assert.strictEqual(cancelIntentFor(state), "none");
    assert.strictEqual(abortOwnedRun(state), undefined);
    assert.strictEqual(forceReleaseOwnedRun(state), undefined);
    assert.strictEqual(lock.signal.aborted, false);
  });

  it("a second release by the same owner changes nothing", () => {
    const state = createRunOwnershipState();
    const lock = acquireManagedRunLock(state);
    assert.ok(lock);

    assert.strictEqual(releaseManagedRunLock(state, lock).matched, true);
    assert.strictEqual(releaseManagedRunLock(state, lock).matched, false);
    assert.strictEqual(state.activeRun, undefined);
    assert.strictEqual(state.managedLockOwner, undefined);
  });
});

describe("runOwnership — E4b repeated cancel while the process is alive", () => {
  it("first cancel sends one SIGTERM, second force-unlocks without a second SIGTERM", () => {
    const state = createRunOwnershipState();
    const lock = acquireManagedRunLock(state);
    assert.ok(lock);
    const proc = watchProcess(lock, 9001);

    assert.strictEqual(cancelIntentFor(state), "abort");
    abortOwnedRun(state);
    assert.strictEqual(proc.plans.length, 1);

    assert.strictEqual(cancelIntentFor(state), "forceUnlock");
    assert.strictEqual(forceReleaseOwnedRun(state), lock);
    assert.strictEqual(proc.plans.length, 1);
    assert.strictEqual(state.activeRun, undefined);
    assert.strictEqual(state.managedLockOwner, undefined);

    // Force-unlock does not stop the escalation already owned by the process.
    assert.strictEqual(proc.timers.fireNext(), 3000);
    assert.deepStrictEqual(proc.plans[1], { kind: "posix-group", targetPid: -9001, signal: "SIGKILL" });
  });

  it("a third cancel after force-unlock is a no-op", () => {
    const state = createRunOwnershipState();
    const lock = acquireManagedRunLock(state);
    assert.ok(lock);
    abortOwnedRun(state);
    forceReleaseOwnedRun(state);

    assert.strictEqual(cancelIntentFor(state), "none");
    assert.strictEqual(abortOwnedRun(state), undefined);
  });
});

describe("runOwnership — E4c escalation when SIGTERM does not end the process", () => {
  it("SIGTERM, then SIGKILL after grace, then give up — all on the owned pid", () => {
    const state = createRunOwnershipState();
    const lock = acquireManagedRunLock(state);
    assert.ok(lock);
    const proc = watchProcess(lock, 31337);

    abortOwnedRun(state);
    assert.strictEqual(proc.timers.fireNext(), 3000);
    assert.strictEqual(proc.timers.fireNext(), 1000);

    assert.deepStrictEqual(
      proc.plans.map((p) => (p.kind === "posix-group" ? `${p.signal}:${p.targetPid}` : p.kind)),
      ["SIGTERM:-31337", "SIGKILL:-31337"],
    );
    assert.strictEqual(proc.gaveUp(), 1);
    assert.strictEqual(proc.timers.live(), 0);
  });

  it("close before the grace period cancels the pending SIGKILL", () => {
    const lock = new AbortController();
    const proc = watchProcess(lock, 31338);

    lock.abort();
    assert.strictEqual(proc.timers.live(), 1);
    proc.dispose();

    assert.strictEqual(proc.timers.live(), 0);
    assert.strictEqual(proc.timers.fireNext(), undefined);
    assert.strictEqual(proc.plans.length, 1);
  });

  it("close before any cancel removes the abort listener", () => {
    const lock = new AbortController();
    const proc = watchProcess(lock, 31339);

    proc.dispose();
    lock.abort();

    assert.deepStrictEqual(proc.plans, []);
    assert.strictEqual(proc.timers.live(), 0);
  });
});

describe("runOwnership — E4d late finish of an older run", () => {
  it("older escalation and release do not touch the newer run", () => {
    const state = createRunOwnershipState();
    const older = acquireManagedRunLock(state);
    assert.ok(older);
    const olderProc = watchProcess(older, 1001);

    abortOwnedRun(state);
    forceReleaseOwnedRun(state);
    const newer = acquireManagedRunLock(state);
    assert.ok(newer);
    const newerProc = watchProcess(newer, 2002);

    olderProc.timers.fireNext();
    olderProc.timers.fireNext();
    olderProc.dispose();
    const { matched } = releaseManagedRunLock(state, older);

    assert.strictEqual(matched, false);
    assert.strictEqual(state.activeRun, newer);
    assert.strictEqual(state.managedLockOwner, newer);
    assert.strictEqual(newer.signal.aborted, false);
    assert.deepStrictEqual(newerProc.plans, []);
    assert.ok(olderProc.plans.every((p) => p.kind === "posix-group" && p.targetPid === -1001));
  });

  it("release by an unrelated controller leaves the current lock intact", () => {
    const state = createRunOwnershipState();
    const owner = acquireManagedRunLock(state);
    assert.ok(owner);

    assert.strictEqual(releaseManagedRunLock(state, new AbortController()).matched, false);
    assert.strictEqual(state.activeRun, owner);
    assert.strictEqual(state.managedLockOwner, owner);
  });
});

describe("runOwnership — E4e new lock while a cancellation is pending", () => {
  it("is rejected after the first cancel until the owner releases", () => {
    const state = createRunOwnershipState();
    const lock = acquireManagedRunLock(state);
    assert.ok(lock);
    watchProcess(lock, 4040);

    abortOwnedRun(state);
    assert.strictEqual(acquireManagedRunLock(state), undefined);
    assert.strictEqual(state.activeRun, lock);

    releaseManagedRunLock(state, lock);
    assert.ok(acquireManagedRunLock(state));
  });

  it("is accepted after force-unlock with a fresh, unaborted controller", () => {
    const state = createRunOwnershipState();
    const older = acquireManagedRunLock(state);
    assert.ok(older);
    const olderProc = watchProcess(older, 4041);

    abortOwnedRun(state);
    forceReleaseOwnedRun(state);
    const newer = acquireManagedRunLock(state);

    assert.ok(newer);
    assert.notStrictEqual(newer, older);
    assert.strictEqual(newer.signal.aborted, false);
    // The older process is still in its kill sequence.
    assert.strictEqual(olderProc.timers.live(), 1);
  });
});

describe("runOwnership — Hardening 002 late run after force-unlock", () => {
  it("ownership follows the lock through cancel, force-unlock, new run and late release", () => {
    const state = createRunOwnershipState();
    const older = acquireManagedRunLock(state);
    assert.ok(older);
    assert.strictEqual(ownsRun(state, older), true);

    abortOwnedRun(state);
    // Still the owner while the first cancel waits for the process.
    assert.strictEqual(ownsRun(state, older), true);

    forceReleaseOwnedRun(state);
    assert.strictEqual(ownsRun(state, older), false);

    const newer = acquireManagedRunLock(state);
    assert.ok(newer);
    assert.strictEqual(ownsRun(state, older), false);
    assert.strictEqual(ownsRun(state, newer), true);

    releaseManagedRunLock(state, older);
    assert.strictEqual(ownsRun(state, older), false);
    assert.strictEqual(ownsRun(state, newer), true);

    releaseManagedRunLock(state, newer);
    assert.strictEqual(ownsRun(state, newer), false);
  });

  it("native Stop on the older TestRun aborts only its own controller", () => {
    const state = createRunOwnershipState();
    const older = acquireManagedRunLock(state);
    assert.ok(older);
    abortOwnedRun(state);
    forceReleaseOwnedRun(state);
    const newer = acquireManagedRunLock(state);
    assert.ok(newer);
    const newerProc = watchProcess(newer, 6060);

    // Token handler of the older run: aborts its own signal only.
    older.abort();

    assert.strictEqual(newer.signal.aborted, false);
    assert.deepStrictEqual(newerProc.plans, []);
    assert.strictEqual(state.activeRun, newer);
    assert.strictEqual(cancelIntentFor(state), "abort");
  });
});
