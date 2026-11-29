import * as path from "path";
import { publicationFromFields } from "./resultEvidence";
import { PilotTrxCandidate, selectLatestPilotTrx } from "./pilotTrxDiscovery";
import { RunHistoryEntry } from "./runHistory";

export type HistoryProjectScope = "active" | "all" | "unknown";

export function selectHistorySlice(
  entries: RunHistoryEntry[],
  activeKey: string | undefined,
  scope: HistoryProjectScope,
): RunHistoryEntry[] {
  if (scope === "all") {
    return entries;
  }
  if (scope === "unknown") {
    return entries.filter((entry) => !entry.projectKey);
  }
  if (!activeKey) {
    return [];
  }
  return entries.filter((entry) => entry.projectKey === activeKey);
}

/** Last completion for the active key. Array order is completion order. */
export function latestKeyedEntry(
  entries: RunHistoryEntry[],
  activeKey: string | undefined,
): RunHistoryEntry | undefined {
  if (!activeKey) {
    return undefined;
  }
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]?.projectKey === activeKey) {
      return entries[i];
    }
  }
  return undefined;
}

export interface ContextualTrxMatch {
  candidate: PilotTrxCandidate;
  entry: RunHistoryEntry;
}

/**
 * Picks a TRX for the active project without treating "inside projectDir" as ownership.
 * Returns nothing when the association is missing, not an accepted TRX, or blocked
 * by a newer file that this project did not designate.
 */
export function selectContextualTrx(input: {
  activeKey: string | undefined;
  history: RunHistoryEntry[];
  candidates: PilotTrxCandidate[];
  maxAgeMs?: number;
}): ContextualTrxMatch | undefined {
  if (!input.activeKey) {
    return undefined;
  }
  const latest = latestKeyedEntry(input.history, input.activeKey);
  if (!latest) {
    return undefined;
  }
  const designated = acceptedTrxDesignation(latest);
  if (!designated) {
    return undefined;
  }
  const designatedPath = path.resolve(designated);
  const foreign = new Set(
    input.history
      .filter((entry) => entry.projectKey && entry.projectKey !== input.activeKey && entry.trxPath)
      .map((entry) => path.resolve(entry.trxPath!)),
  );
  const remaining = input.candidates.filter(
    (candidate) => !foreign.has(path.resolve(candidate.absolutePath)),
  );
  const newest = selectLatestPilotTrx(remaining, { maxAgeMs: input.maxAgeMs });
  if (!newest || path.resolve(newest.absolutePath) !== designatedPath) {
    return undefined;
  }
  return { candidate: newest, entry: latest };
}

function acceptedTrxDesignation(entry: RunHistoryEntry): string | undefined {
  const publication = publicationFromFields(entry);
  if (
    publication?.publication !== "accepted" ||
    publication.authority !== "trx" ||
    (publication.source !== "trx" && publication.source !== "merged") ||
    !entry.trxPath
  ) {
    return undefined;
  }
  return entry.trxPath;
}
