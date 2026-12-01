import { PilotLocale, t } from "../i18n";
import { ResultAcceptance } from "./resultAcceptance";
import { RunHistoryEntry } from "./runHistory";

/**
 * Valid publication only. Impossible pairs (merged + cucumber, trx + cucumber-during-run)
 * are not representable.
 */
export type TrxPublication = {
  publication: "accepted";
  authority: "trx";
  source: "trx" | "merged";
  reason: "trx-usable";
  authorityPath?: string;
};

export type CucumberPublication = {
  publication: "accepted";
  authority: "cucumber";
  source: "cucumber";
  reason: "cucumber-during-run";
  authorityPath?: string;
};

export type PartialLivePublication = {
  publication: "partial-live";
};

export type PublicationRecord = TrxPublication | CucumberPublication | PartialLivePublication;

/** Note stored with the outcomes an operation just wrote. Not a second result store. */
export type StoreEvidence =
  | { kind: "run"; status: "completed" | "canceled"; publication: PublicationRecord }
  | { kind: "restored"; publication: TrxPublication };

export type EvidenceCode =
  | "unspecified"
  | "current-trx"
  | "current-cucumber"
  | "canceled-with-trx"
  | "canceled-with-cucumber"
  | "partial-live"
  | "restored-trx"
  | "no-evidence";

export interface EvidenceFieldSource {
  publication?: unknown;
  authority?: unknown;
  source?: unknown;
  /**
   * Approximation reason on a history entry, or the acceptance reason on a PublicationRecord.
   * An approximation value is never acceptance.
   */
  reason?: unknown;
  /** Persisted acceptance reason. It wins when both fields are present. */
  acceptanceReason?: unknown;
  authorityPath?: unknown;
}

/**
 * Copies an acceptance decision into a publication.
 * Partial live is the only case added here: the policy does not see stdout.
 */
export function buildPublication(input: {
  acceptance: ResultAcceptance;
  canceled: boolean;
  liveCompleted: number;
}): PublicationRecord | undefined {
  const acceptance = input.acceptance;
  if (acceptance.decision === "accept") {
    if (acceptance.reason === "trx-usable") {
      return {
        publication: "accepted",
        authority: "trx",
        source: acceptance.source,
        reason: "trx-usable",
        ...optionalPath(acceptance.authorityPath),
      };
    }
    return {
      publication: "accepted",
      authority: "cucumber",
      source: "cucumber",
      reason: "cucumber-during-run",
      ...optionalPath(acceptance.authorityPath),
    };
  }
  if (input.canceled && input.liveCompleted > 0) {
    return { publication: "partial-live" };
  }
  return undefined;
}

type AcceptanceReason = "trx-usable" | "cucumber-during-run";

function isAcceptanceReason(value: unknown): value is AcceptanceReason {
  return value === "trx-usable" || value === "cucumber-during-run";
}

/**
 * Acceptance wins over an approximation reason on the same object.
 * `reason` counts only when it is itself an acceptance reason, as on a PublicationRecord.
 */
function readAcceptanceReason(fields: EvidenceFieldSource): AcceptanceReason | undefined {
  if (isAcceptanceReason(fields.acceptanceReason)) {
    return fields.acceptanceReason;
  }
  if (isAcceptanceReason(fields.reason)) {
    return fields.reason;
  }
  return undefined;
}

/** Reads persisted or external fields. Incomplete or contradictory input is dropped. */
export function publicationFromFields(fields: EvidenceFieldSource): PublicationRecord | undefined {
  if (fields.publication === "partial-live") {
    return { publication: "partial-live" };
  }
  if (fields.publication !== "accepted") {
    return undefined;
  }
  const authorityPath = typeof fields.authorityPath === "string" && fields.authorityPath.length > 0
    ? fields.authorityPath
    : undefined;
  const reason = readAcceptanceReason(fields);
  if (
    fields.authority === "trx" &&
    reason === "trx-usable" &&
    (fields.source === "trx" || fields.source === "merged")
  ) {
    return {
      publication: "accepted",
      authority: "trx",
      source: fields.source,
      reason: "trx-usable",
      ...optionalPath(authorityPath),
    };
  }
  if (
    fields.authority === "cucumber" &&
    reason === "cucumber-during-run" &&
    fields.source === "cucumber"
  ) {
    return {
      publication: "accepted",
      authority: "cucumber",
      source: "cucumber",
      reason: "cucumber-during-run",
      ...optionalPath(authorityPath),
    };
  }
  return undefined;
}

export function projectResultEvidence(input: EvidenceFieldSource & {
  status?: unknown;
  restored?: boolean;
  unrecorded?: boolean;
}): EvidenceCode {
  if (input.restored) {
    const parsed = publicationFromFields(input);
    if (parsed?.publication === "accepted" && parsed.authority === "trx") {
      return "restored-trx";
    }
    return "unspecified";
  }
  if (input.unrecorded) {
    return "no-evidence";
  }
  const parsed = publicationFromFields(input);
  if (!parsed) {
    return "unspecified";
  }
  if (parsed.publication === "partial-live") {
    return input.status === "completed" ? "unspecified" : "partial-live";
  }
  const canceled = input.status === "canceled";
  if (parsed.authority === "trx") {
    return canceled ? "canceled-with-trx" : "current-trx";
  }
  return canceled ? "canceled-with-cucumber" : "current-cucumber";
}

/**
 * Picks the subject whose counts are on screen.
 * A non-empty store without a note is unspecified even when history counts match.
 */
export function selectVisibleEvidence(input: {
  storeNonEmpty: boolean;
  storeEvidence?: StoreEvidence;
  history?: EvidenceFieldSource & { status?: unknown };
  unrecordedFinish?: boolean;
}): EvidenceCode {
  if (input.storeNonEmpty) {
    if (!input.storeEvidence) {
      return "unspecified";
    }
    if (input.storeEvidence.kind === "restored") {
      return projectResultEvidence({ restored: true, ...input.storeEvidence.publication });
    }
    return projectResultEvidence({
      status: input.storeEvidence.status,
      ...input.storeEvidence.publication,
    });
  }
  if (input.history) {
    return projectResultEvidence(input.history);
  }
  if (input.unrecordedFinish) {
    return "no-evidence";
  }
  return "unspecified";
}

export function evidencePhrase(code: EvidenceCode, locale: PilotLocale): string | undefined {
  switch (code) {
    case "current-trx":
      return t(locale, "evidence.currentTrx");
    case "current-cucumber":
      return t(locale, "evidence.currentCucumber");
    case "canceled-with-trx":
      return t(locale, "evidence.canceledTrx");
    case "canceled-with-cucumber":
      return t(locale, "evidence.canceledCucumber");
    case "partial-live":
      return t(locale, "evidence.partialLive");
    case "restored-trx":
      return t(locale, "evidence.restoredTrx");
    case "no-evidence":
      return t(locale, "evidence.noEvidence");
    default:
      return undefined;
  }
}

export function cucumberClockPhrase(locale: PilotLocale): string {
  return t(locale, "evidence.cucumberClock");
}

/** Terminal line for a finish that did not create a history entry. */
export function formatNoEvidenceLine(reason: string | undefined, locale: PilotLocale): string {
  const lead = t(locale, "evidence.noEvidence");
  const detail = noEvidenceDetail(reason, locale);
  return `[bdd-pilot] ${lead}. ${detail}`;
}

export function noEvidenceDetail(reason: string | undefined, locale: PilotLocale): string {
  switch (reason) {
    case "stale-cucumber":
      return t(locale, "evidence.staleCucumber");
    case "trx-empty":
    case "trx-unreadable":
      return t(locale, "evidence.trxUnusable");
    case "cucumber-without-clock":
    case "cucumber-mtime-unavailable":
      return t(locale, "evidence.cucumberUntied");
    default:
      return t(locale, "evidence.noEvidenceDetail");
  }
}

/** Duration of this invocation. A missing clock does not fall back to another run. */
export function durationFromInvocation(
  finishedAt: number,
  startedAt: number | undefined,
): number | undefined {
  if (!isEpoch(startedAt) || !Number.isFinite(finishedAt)) {
    return undefined;
  }
  return Math.max(0, finishedAt - startedAt);
}

/**
 * Lower bound passed to `findRecentEvidence`. Keeps the existing five-second slack.
 * An invalid clock returns a future cutoff so this finish does not adopt another run's files.
 */
export function evidenceNotBefore(startedAt: number | undefined, now = Date.now()): number {
  if (!isEpoch(startedAt)) {
    return now + 1;
  }
  return startedAt - 5000;
}

export function historyPublicationFields(
  publication: PublicationRecord | undefined,
  startedAt: number | undefined,
): {
  publication?: "accepted" | "partial-live";
  source?: "trx" | "merged" | "cucumber";
  acceptanceReason?: "trx-usable" | "cucumber-during-run";
  authority?: "trx" | "cucumber";
  authorityPath?: string;
  startedAt?: number;
} {
  const clock = isEpoch(startedAt) ? { startedAt } : {};
  if (!publication) {
    return clock;
  }
  if (publication.publication === "partial-live") {
    return { ...clock, publication: "partial-live" };
  }
  return {
    ...clock,
    publication: "accepted",
    source: publication.source,
    acceptanceReason: publication.reason,
    authority: publication.authority,
    ...optionalPath(publication.authorityPath),
  };
}

export function storeEvidenceFromPublication(
  publication: PublicationRecord,
  status: "completed" | "canceled",
): StoreEvidence {
  return { kind: "run", status, publication };
}

export function restoredEvidence(publication: TrxPublication): StoreEvidence {
  return { kind: "restored", publication };
}

/**
 * Whether a rehydrate paint may bind `restoredEvidence`.
 * It does not read the TRX and does not decide which leaves were compatible.
 */
export function planRestoredCommit(
  entry: Pick<RunHistoryEntry, "attribution" | "reconciliation"> & EvidenceFieldSource,
  paintLabel: string,
): TrxPublication | undefined {
  if (paintLabel !== "reconciliation-v1" || entry.attribution !== "reconciliation-v1") {
    return undefined;
  }
  if (entry.reconciliation?.sourceReview !== "unchanged") {
    return undefined;
  }
  const parsed = publicationFromFields(entry);
  if (!parsed || parsed.publication !== "accepted" || parsed.authority !== "trx") {
    return undefined;
  }
  return parsed;
}

function optionalPath(authorityPath: string | undefined): { authorityPath?: string } {
  return authorityPath ? { authorityPath } : {};
}

function isEpoch(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
