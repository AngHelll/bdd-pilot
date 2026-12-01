import { TestOutcome } from "../results/trxParser";
import { PilotLocale } from "../i18n/locale";
import { t } from "../i18n/messages";

export interface OutcomeRollup {
  passed: number;
  failed: number;
  skipped: number;
  /**
   * Painted leaves without a verified result.
   * A missing field is zero. It is not an unknown observation.
   */
  unknown?: number;
  /** Scenarios/rows that received a mapped result, including `unknown`. */
  withResults: number;
}

export function computeRollup(outcomes: Array<TestOutcome | undefined>): OutcomeRollup {
  const rollup: OutcomeRollup = { passed: 0, failed: 0, skipped: 0, unknown: 0, withResults: 0 };
  for (const outcome of outcomes) {
    if (!outcome) {
      continue;
    }
    rollup.withResults++;
    if (outcome === "unknown") {
      rollup.unknown = (rollup.unknown ?? 0) + 1;
      continue;
    }
    if (outcome === "passed") {
      rollup.passed++;
    } else if (outcome === "failed") {
      rollup.failed++;
    } else if (outcome === "skipped") {
      rollup.skipped++;
    }
  }
  return rollup;
}

function unknownCount(rollup: OutcomeRollup): number {
  return rollup.unknown ?? 0;
}

function rollupCount(
  locale: PilotLocale,
  count: number,
  one: "rollup.failedOne" | "rollup.passedOne" | "rollup.skippedOne" | "rollup.unverifiedOne",
  many: "rollup.failed" | "rollup.passed" | "rollup.skipped" | "rollup.unverified",
): string {
  return count === 1 ? t(locale, one) : t(locale, many, { count });
}

/** Summary for tree descriptions, e.g. `2 failed · 17 passed`. Failures first. */
export function formatRollupDescription(rollup: OutcomeRollup): string | undefined {
  if (rollup.withResults === 0 && unknownCount(rollup) === 0) {
    return undefined;
  }
  const parts: string[] = [];
  if (rollup.failed > 0) {
    parts.push(`${rollup.failed} failed`);
  }
  if (rollup.passed > 0) {
    parts.push(`${rollup.passed} passed`);
  }
  if (rollup.skipped > 0) {
    parts.push(`${rollup.skipped} skipped`);
  }
  const unknown = unknownCount(rollup);
  if (unknown > 0) {
    parts.push(`${unknown} unverified`);
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

export type RollupSeverity = "failed" | "unverified" | "passed" | "skipped";

/** Failures win. Unverified blocks a complete pass or a complete skip. */
export function rollupSeverity(rollup: OutcomeRollup): RollupSeverity | undefined {
  const classified = classifiedCount(rollup);
  const unknown = unknownCount(rollup);
  if (classified === 0 && unknown === 0) {
    return undefined;
  }
  if (rollup.failed > 0) {
    return "failed";
  }
  if (unknown > 0) {
    return "unverified";
  }
  if (classified === 0) {
    return undefined;
  }
  if (rollup.passed === classified) {
    return "passed";
  }
  if (rollup.skipped > 0) {
    return "skipped";
  }
  return undefined;
}

/** Watch band: a couple of leftovers in a large container, not a material fail rate. */
export const WATCH_MIN_CLASSIFIED = 10;
export const WATCH_MAX_FAILED = 2;
export const WATCH_MAX_FAIL_RATE = 0.1;

export type ContainerHealth = "watch" | "failed" | "unverified" | "passed" | "skipped";

function classifiedCount(rollup: OutcomeRollup): number {
  return rollup.passed + rollup.failed + rollup.skipped;
}

function isWatchRollup(rollup: OutcomeRollup, classified: number): boolean {
  if (rollup.failed <= 0 || classified < WATCH_MIN_CLASSIFIED) {
    return false;
  }
  if (rollup.failed > WATCH_MAX_FAILED) {
    return false;
  }
  return rollup.failed / classified <= WATCH_MAX_FAIL_RATE;
}

/**
 * Container icon health. Watch is a subset of failed > 0; {@link rollupSeverity} stays fail-first.
 */
export function containerHealth(rollup: OutcomeRollup): ContainerHealth | undefined {
  const classified = classifiedCount(rollup);
  const unknown = unknownCount(rollup);
  if (classified === 0 && unknown === 0) {
    return undefined;
  }
  if (classified > 0 && isWatchRollup(rollup, classified)) {
    return "watch";
  }
  if (rollup.failed > 0) {
    return "failed";
  }
  if (unknown > 0) {
    return "unverified";
  }
  if (classified > 0 && rollup.passed === classified) {
    return "passed";
  }
  if (rollup.skipped > 0) {
    return "skipped";
  }
  return undefined;
}

/** Testing-icon color for a container. Unverified and empty stay uncolored. */
export function containerTestingColor(
  health: ContainerHealth | undefined,
): "warning" | "failed" | "passed" | "skipped" | undefined {
  switch (health) {
    case "watch":
      return "warning";
    case "failed":
      return "failed";
    case "passed":
      return "passed";
    case "skipped":
      return "skipped";
    default:
      return undefined;
  }
}

export function prependRollup(baseDescription: string, rollup: OutcomeRollup): string {
  const summary = formatRollupDescription(rollup);
  if (!summary) {
    return baseDescription;
  }
  return baseDescription.length > 0 ? `${summary} · ${baseDescription}` : summary;
}

/** Localized roll-up summary for Test Explorer descriptions. */
export function formatRollupDescriptionLocalized(
  rollup: OutcomeRollup,
  locale: PilotLocale,
): string | undefined {
  if (rollup.withResults === 0 && unknownCount(rollup) === 0) {
    return undefined;
  }
  const sep = t(locale, "rollup.separator");
  const parts: string[] = [];
  if (rollup.failed > 0) {
    parts.push(rollupCount(locale, rollup.failed, "rollup.failedOne", "rollup.failed"));
  }
  if (rollup.passed > 0) {
    parts.push(rollupCount(locale, rollup.passed, "rollup.passedOne", "rollup.passed"));
  }
  if (rollup.skipped > 0) {
    parts.push(rollupCount(locale, rollup.skipped, "rollup.skippedOne", "rollup.skipped"));
  }
  const unknown = unknownCount(rollup);
  if (unknown > 0) {
    parts.push(rollupCount(locale, unknown, "rollup.unverifiedOne", "rollup.unverified"));
  }
  return parts.length > 0 ? parts.join(sep) : undefined;
}

export function prependRollupLocalized(
  baseDescription: string,
  rollup: OutcomeRollup,
  locale: PilotLocale,
): string {
  const summary = formatRollupDescriptionLocalized(rollup, locale);
  if (!summary) {
    return baseDescription;
  }
  const sep = t(locale, "rollup.separator");
  return baseDescription.length > 0 ? `${summary}${sep}${baseDescription}` : summary;
}
