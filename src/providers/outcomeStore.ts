import { DomainGroup } from "../core/gherkin/model";
import { sanitizeErrorForStore } from "../core/results/outcomeFeedback";
import { SkipReason } from "../core/results/skipReason";
import { StoreEvidence } from "../core/results/resultEvidence";
import { collectOutcomeKeysForTargets } from "../core/runner/runScope";
import { RunTarget } from "../core/runner/runTarget";
import { TestOutcome } from "../core/results/trxParser";

interface EvidenceBinding {
  token: number;
  evidence: StoreEvidence;
  keys: ReadonlySet<string>;
  passed: number;
  failed: number;
  skipped: number;
  /** Set only when this binding is the run that painted the current keys. */
  executionId?: string;
}

/** Shared pass/fail decorations for the BDD tree and native Test Explorer. */
export class OutcomeStore {
  private outcomes = new Map<string, TestOutcome>();
  private durations = new Map<string, number>();
  private errors = new Map<string, string>();
  private skipReasons = new Map<string, SkipReason>();
  private attributionNotes = new Map<string, string>();
  private writeSerial = 0;
  private openToken = 0;
  private openKeys: Set<string> | undefined;
  private binding: EvidenceBinding | undefined;

  /**
   * Opens the write that may later own the evidence note.
   * A newer open invalidates the previous note and any older token.
   */
  beginExclusiveWrite(): number {
    this.binding = undefined;
    this.writeSerial += 1;
    this.openToken = this.writeSerial;
    this.openKeys = new Set();
    return this.openToken;
  }

  hasOpenExclusiveWrite(): boolean {
    return this.openKeys !== undefined;
  }

  /**
   * Binds `evidence` to the keys this token wrote.
   * Retained keys from another operation refuse the bind, even when the counts match.
   * A stale token is a no-op and leaves the current note in place.
   */
  commitExclusiveEvidence(token: number, evidence: StoreEvidence, executionId?: string): boolean {
    if (this.openKeys === undefined || token !== this.openToken) {
      return false;
    }
    const written = this.openKeys;
    this.openKeys = undefined;
    this.openToken = 0;
    for (const key of this.outcomes.keys()) {
      if (!written.has(key)) {
        this.binding = undefined;
        return false;
      }
    }
    const counts = this.countOutcomes();
    this.binding = {
      token,
      evidence,
      keys: new Set(this.outcomes.keys()),
      ...counts,
      ...(evidence.kind === "run" && executionId ? { executionId } : {}),
    };
    return true;
  }

  /** Closes this token without a note. A newer token is left alone. */
  abandonExclusiveWrite(token: number): void {
    if (this.openKeys === undefined || token !== this.openToken) {
      return;
    }
    this.openKeys = undefined;
    this.openToken = 0;
    this.binding = undefined;
  }

  /**
   * The note of the operation that still accounts for every current key.
   * Equal counts are not enough: the key set and the outcome counts must still match.
   */
  evidence(): StoreEvidence | undefined {
    const binding = this.binding;
    if (!binding) {
      return undefined;
    }
    if (binding.keys.size !== this.outcomes.size) {
      return undefined;
    }
    for (const key of this.outcomes.keys()) {
      if (!binding.keys.has(key)) {
        return undefined;
      }
    }
    const counts = this.countOutcomes();
    if (
      counts.passed !== binding.passed ||
      counts.failed !== binding.failed ||
      counts.skipped !== binding.skipped
    ) {
      return undefined;
    }
    return binding.evidence;
  }

  /**
   * Execution id of the run that still owns the visible evidence.
   * Empty when the note is restored, stale, or was not given an id.
   */
  paintedExecutionId(): string | undefined {
    if (this.evidence()?.kind !== "run") {
      return undefined;
    }
    return this.binding?.executionId;
  }

  set(key: string, outcome: TestOutcome, durationMs?: number, errorMessage?: string): void {
    this.outcomes.set(key, outcome);
    if (this.openKeys) {
      this.openKeys.add(key);
    } else {
      this.invalidateEvidence();
    }
    if (durationMs !== undefined) {
      this.durations.set(key, durationMs);
    }
    if (errorMessage !== undefined) {
      const clean = sanitizeErrorForStore(errorMessage);
      if (clean) {
        this.errors.set(key, clean);
      } else {
        this.errors.delete(key);
      }
    } else if (outcome !== "failed") {
      this.errors.delete(key);
    }
    if (isMappedOutcome(outcome)) {
      this.skipReasons.delete(key);
      this.attributionNotes.delete(key);
    }
  }

  setAttributionNote(key: string, note: string): void {
    this.attributionNotes.set(key, note);
  }

  getAttributionNote(key: string): string | undefined {
    return this.attributionNotes.get(key);
  }

  get(key: string): TestOutcome | undefined {
    return this.outcomes.get(key);
  }

  getSkipReason(key: string): SkipReason | undefined {
    return this.skipReasons.get(key);
  }

  setSkipReason(key: string, reason: SkipReason): void {
    this.skipReasons.set(key, reason);
    if (!this.openKeys) {
      this.invalidateEvidence();
    }
  }

  clearSkipReason(key: string): void {
    this.skipReasons.delete(key);
    if (!this.openKeys) {
      this.invalidateEvidence();
    }
  }

  getDuration(key: string): number | undefined {
    return this.durations.get(key);
  }

  getErrorMessage(key: string): string | undefined {
    return this.errors.get(key);
  }

  isEmpty(): boolean {
    return this.outcomes.size === 0;
  }

  clearAll(): void {
    this.outcomes.clear();
    this.durations.clear();
    this.errors.clear();
    this.skipReasons.clear();
    this.attributionNotes.clear();
    this.dropOpenWrite();
  }

  clearForRunScope(targets: RunTarget[], domains: DomainGroup[]): void {
    const scope = collectOutcomeKeysForTargets(targets, domains);
    if (scope === "all") {
      this.clearAll();
      return;
    }
    if (scope.size === 0) {
      return;
    }
    for (const key of scope) {
      this.outcomes.delete(key);
      this.durations.delete(key);
      this.errors.delete(key);
      this.skipReasons.delete(key);
      this.attributionNotes.delete(key);
    }
    this.dropOpenWrite();
  }

  private invalidateEvidence(): void {
    this.binding = undefined;
  }

  private dropOpenWrite(): void {
    this.openKeys = undefined;
    this.openToken = 0;
    this.writeSerial += 1;
    this.binding = undefined;
  }

  private countOutcomes(): { passed: number; failed: number; skipped: number } {
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    for (const outcome of this.outcomes.values()) {
      if (outcome === "passed") {
        passed += 1;
      } else if (outcome === "failed") {
        failed += 1;
      } else if (outcome === "skipped") {
        skipped += 1;
      }
    }
    return { passed, failed, skipped };
  }
}

function isMappedOutcome(outcome: TestOutcome): boolean {
  return outcome === "passed" || outcome === "failed" || outcome === "skipped";
}

export function outcomeDescription(outcome: TestOutcome | undefined): string | undefined {
  switch (outcome) {
    case "passed":
      return "passed";
    case "failed":
      return "failed";
    case "skipped":
      return "skipped";
    default:
      return undefined;
  }
}
