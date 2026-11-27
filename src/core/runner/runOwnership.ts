/**
 * Run lock / process ownership for Pilot and Test Explorer.
 *
 * Test Explorer and the command path both bind the active lock controller to the
 * AbortSignal passed into `runDotnetTest`. Cancel and force-unlock therefore reach
 * the same controller that owns the external process.
 */

export interface RunOwnershipState {
  activeRun: AbortController | undefined;
  /** Controller claimed by the current managed (Test Explorer) lock, if any. */
  managedLockOwner: AbortController | undefined;
}

export function createRunOwnershipState(): RunOwnershipState {
  return { activeRun: undefined, managedLockOwner: undefined };
}

/**
 * Claim the busy lock for a Test Explorer (or other managed) run.
 * Returns the controller that must also be passed to `runDotnetTest`.
 */
export function acquireManagedRunLock(state: RunOwnershipState): AbortController | undefined {
  if (state.activeRun) {
    return undefined;
  }
  const controller = new AbortController();
  state.managedLockOwner = controller;
  state.activeRun = controller;
  return controller;
}

/**
 * Release only when `owner` still holds `activeRun`.
 * A stale finally from an older run cannot clear a newer lock.
 */
export function releaseManagedRunLock(
  state: RunOwnershipState,
  owner: AbortController,
): { matched: boolean } {
  const matched = state.activeRun === owner;
  if (matched) {
    state.activeRun = undefined;
  }
  if (state.managedLockOwner === owner) {
    state.managedLockOwner = undefined;
  }
  return { matched };
}

/**
 * True while `owner` still holds the busy lock. After force-unlock the old run
 * keeps settling but must not write shared progress, results or feedback.
 */
export function ownsRun(state: RunOwnershipState, owner: AbortController): boolean {
  return state.activeRun === owner;
}

/** Abort the active lock/process controller. Idempotent on the signal. */
export function abortOwnedRun(state: RunOwnershipState): AbortController | undefined {
  const current = state.activeRun;
  current?.abort();
  return current;
}

/**
 * Second-cancel recovery: abort the active controller (process signal included)
 * and clear ownership only for that controller.
 *
 * Does not wait for process exit. A later `process.exited` may still arrive.
 * Must not clear a newer `activeRun` that replaced the forced one.
 */
export function forceReleaseOwnedRun(state: RunOwnershipState): AbortController | undefined {
  const current = state.activeRun;
  if (!current) {
    return undefined;
  }
  current.abort();
  if (state.activeRun === current) {
    state.activeRun = undefined;
  }
  if (state.managedLockOwner === current) {
    state.managedLockOwner = undefined;
  }
  return current;
}
