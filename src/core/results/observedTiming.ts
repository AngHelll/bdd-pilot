import type { LastKnownProvenance } from "./dashboardLastKnown";
import { reliableRunDurationMs } from "./dashboardLatestRun";
import { formatDuration } from "./durationFormat";
import type { PilotLocale } from "../i18n/locale";
import { t } from "../i18n/messages";
import { effectiveRunKind, type RunHistoryEntry } from "./runHistory";

/**
 * One observed interval. Only `measured` carries a duration.
 * `closedAfterCancel` is a producer mark on a measured test process:
 * the close event ran while the invocation signal was already aborted.
 * Entry status `canceled` does not set it.
 */
export type ObservedInterval =
  | {
      kind: IntervalKind;
      status: "measured";
      durationMs: number;
      closedAfterCancel?: true;
    }
  | {
      kind: IntervalKind;
      status: "not-applicable" | "not-observed" | "incomplete";
    };

export type IntervalKind = "list-tests" | "test-process" | "result-read";

export type IntervalStatus = ObservedInterval["status"];

/**
 * Local to one invocation. Not a field on RunService.
 * Absolute monotonic marks stay here and are not persisted.
 */
export interface InvocationTiming {
  listTests: ObservedInterval[];
  bracketStart?: number;
  processStatus?: IntervalStatus;
  spawnAt?: number;
  closeAt?: number;
  closedAfterCancel?: boolean;
  readStartAt?: number;
  readEndAt?: number;
}

export interface ProcessObservation {
  interval: ObservedInterval;
  spawnAt?: number;
  closeAt?: number;
  closedAfterCancel: boolean;
}

const KINDS: readonly IntervalKind[] = ["list-tests", "test-process", "result-read"];
const STATUSES: readonly IntervalStatus[] = ["measured", "not-applicable", "not-observed", "incomplete"];

export function createInvocationTiming(): InvocationTiming {
  return { listTests: [] };
}

export function copyInvocationTiming(source: InvocationTiming | undefined): InvocationTiming {
  return { listTests: (source?.listTests ?? []).map(copyObservedInterval) };
}

export function copyObservedInterval(interval: ObservedInterval): ObservedInterval {
  if (interval.status === "measured") {
    return interval.closedAfterCancel === true
      ? {
          kind: interval.kind,
          status: "measured",
          durationMs: interval.durationMs,
          closedAfterCancel: true,
        }
      : { kind: interval.kind, status: "measured", durationMs: interval.durationMs };
  }
  return { kind: interval.kind, status: interval.status };
}

/** A negative or non-finite monotonic delta is incomplete. It is not clamped to zero. */
export function intervalFromMonotonicWait(kind: IntervalKind, start: number, end: number): ObservedInterval {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return { kind, status: "incomplete" };
  }
  return { kind, status: "measured", durationMs: Math.round(end - start) };
}

export async function measureAwaitedListTests(
  bag: InvocationTiming,
  run: () => Promise<unknown>,
  now: () => number = () => performance.now(),
): Promise<void> {
  const start = now();
  try {
    await run();
  } finally {
    bag.listTests.push(intervalFromMonotonicWait("list-tests", start, now()));
  }
}

/** Records that this invocation did not await list-tests. Does not invent a measured zero. */
export function ensureListTestsRecorded(bag: InvocationTiming): void {
  if (!bag.listTests.some((interval) => interval.kind === "list-tests")) {
    bag.listTests.push({ kind: "list-tests", status: "not-applicable" });
  }
}

export function beginResultRead(bag: InvocationTiming, at: number = performance.now()): void {
  bag.readStartAt = at;
}

export function finishResultRead(bag: InvocationTiming, at: number = performance.now()): void {
  bag.readEndAt = at;
}

export function noteProcessObservation(
  bag: InvocationTiming,
  observed: {
    interval?: ObservedInterval;
    spawnAt?: number;
    closeAt?: number;
    closedAfterCancel?: boolean;
  } | undefined,
): void {
  const interval = observed?.interval;
  if (!interval) {
    bag.processStatus = "not-observed";
    bag.spawnAt = undefined;
    bag.closeAt = undefined;
    bag.closedAfterCancel = false;
    return;
  }
  if (interval.status !== "measured") {
    bag.processStatus = interval.status;
    bag.spawnAt = undefined;
    bag.closeAt = undefined;
    bag.closedAfterCancel = false;
    return;
  }
  const spawnAt = observed?.spawnAt;
  const closeAt = observed?.closeAt;
  if (
    typeof spawnAt === "number" &&
    typeof closeAt === "number" &&
    Number.isFinite(spawnAt) &&
    Number.isFinite(closeAt) &&
    closeAt >= spawnAt
  ) {
    bag.processStatus = "measured";
    bag.spawnAt = spawnAt;
    bag.closeAt = closeAt;
    bag.closedAfterCancel = observed?.closedAfterCancel === true;
    return;
  }
  bag.processStatus = "incomplete";
  bag.spawnAt = undefined;
  bag.closeAt = undefined;
  bag.closedAfterCancel = false;
}

/**
 * Listeners for the child Pilot launched.
 * The spawn event is the start. The close event is the end.
 * `markCloseUnobserved` freezes the watch so a later close cannot fill a duration.
 */
export function watchChildProcess(
  child: {
    on(event: "spawn", listener: () => void): void;
    on(event: "close", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
    on(event: "error", listener: (err: Error) => void): void;
  },
  signal: AbortSignal,
  now: () => number,
): { snapshot: () => ProcessObservation; markCloseUnobserved: () => void } {
  let spawned = false;
  let spawnAt: number | undefined;
  let closeAt: number | undefined;
  let closed = false;
  let closedAfterCancel = false;
  let startupFailed = false;
  let closeUnobserved = false;
  let frozen = false;

  const freezeIncomplete = (startup: boolean): void => {
    if (frozen || closed) {
      return;
    }
    if (startup) {
      startupFailed = true;
    } else {
      closeUnobserved = true;
    }
    frozen = true;
  };

  child.on("spawn", () => {
    if (frozen || spawned) {
      return;
    }
    const at = now();
    if (!Number.isFinite(at)) {
      return;
    }
    spawned = true;
    spawnAt = at;
  });

  child.on("close", () => {
    if (frozen || closed || closeUnobserved || startupFailed) {
      return;
    }
    const at = now();
    if (!spawned || spawnAt === undefined || !Number.isFinite(at) || at < spawnAt) {
      freezeIncomplete(true);
      return;
    }
    closed = true;
    closeAt = at;
    closedAfterCancel = signal.aborted;
    frozen = true;
  });

  child.on("error", () => {
    if (frozen || closed) {
      return;
    }
    freezeIncomplete(!spawned);
  });

  const snapshot = (): ProcessObservation => {
    if (
      spawned &&
      closed &&
      spawnAt !== undefined &&
      closeAt !== undefined &&
      closeAt >= spawnAt &&
      !closeUnobserved &&
      !startupFailed
    ) {
      return {
        interval: {
          kind: "test-process",
          status: "measured",
          durationMs: Math.round(closeAt - spawnAt),
        },
        spawnAt,
        closeAt,
        closedAfterCancel,
      };
    }
    if (startupFailed || closeUnobserved || spawned) {
      return { interval: { kind: "test-process", status: "incomplete" }, closedAfterCancel: false };
    }
    return { interval: { kind: "test-process", status: "not-observed" }, closedAfterCancel: false };
  };

  return {
    snapshot,
    markCloseUnobserved: () => freezeIncomplete(false),
  };
}

export interface SealedTiming {
  intervals?: ObservedInterval[];
  unattributedMs?: number;
}

/**
 * Copies this invocation's intervals. Residue is kept only when the monotonic
 * chain holds: bracket start, spawn, close, read start, read end, bracket end.
 * list-tests is outside that bracket and is not subtracted.
 * A positive remainder with overlapping marks is not residue.
 */
export function sealObservedTiming(bag: InvocationTiming, bracketEnd: number): SealedTiming {
  const intervals: ObservedInterval[] = bag.listTests.map(copyObservedInterval);
  const process = sealProcess(bag);
  if (process) {
    intervals.push(process);
  }
  const read = sealRead(bag);
  if (read) {
    intervals.push(read);
  }
  const sealed: SealedTiming = {};
  if (intervals.length > 0) {
    sealed.intervals = intervals;
  }
  const residue = residueMs(bag, bracketEnd, process, read);
  if (residue !== undefined) {
    sealed.unattributedMs = residue;
  }
  return sealed;
}

function sealProcess(bag: InvocationTiming): ObservedInterval | undefined {
  if (bag.processStatus === undefined) {
    return undefined;
  }
  if (bag.processStatus === "measured") {
    if (
      typeof bag.spawnAt === "number" &&
      typeof bag.closeAt === "number" &&
      Number.isFinite(bag.spawnAt) &&
      Number.isFinite(bag.closeAt) &&
      bag.closeAt >= bag.spawnAt
    ) {
      const interval: ObservedInterval = {
        kind: "test-process",
        status: "measured",
        durationMs: Math.round(bag.closeAt - bag.spawnAt),
      };
      if (bag.closedAfterCancel === true) {
        return { ...interval, closedAfterCancel: true };
      }
      return interval;
    }
    return { kind: "test-process", status: "incomplete" };
  }
  return { kind: "test-process", status: bag.processStatus };
}

function sealRead(bag: InvocationTiming): ObservedInterval | undefined {
  const start = bag.readStartAt;
  const end = bag.readEndAt;
  const started = typeof start === "number";
  const ended = typeof end === "number";
  if (!started && !ended) {
    return bag.processStatus === undefined && bag.listTests.length === 0
      ? undefined
      : { kind: "result-read", status: "not-observed" };
  }
  if (
    started &&
    ended &&
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    end >= start
  ) {
    return {
      kind: "result-read",
      status: "measured",
      durationMs: Math.round(end - start),
    };
  }
  return { kind: "result-read", status: "incomplete" };
}

function residueMs(
  bag: InvocationTiming,
  bracketEnd: number,
  process: ObservedInterval | undefined,
  read: ObservedInterval | undefined,
): number | undefined {
  if (process?.status !== "measured" || read?.status !== "measured") {
    return undefined;
  }
  const bracketStart = bag.bracketStart;
  const spawnAt = bag.spawnAt;
  const closeAt = bag.closeAt;
  const readStartAt = bag.readStartAt;
  const readEndAt = bag.readEndAt;
  if (
    !finite(bracketStart) ||
    !finite(spawnAt) ||
    !finite(closeAt) ||
    !finite(readStartAt) ||
    !finite(readEndAt) ||
    !finite(bracketEnd)
  ) {
    return undefined;
  }
  if (
    !(
      bracketStart <= spawnAt &&
      spawnAt <= closeAt &&
      closeAt <= readStartAt &&
      readStartAt <= readEndAt &&
      readEndAt <= bracketEnd
    )
  ) {
    return undefined;
  }
  const residue = Math.round(bracketEnd - bracketStart - (closeAt - spawnAt) - (readEndAt - readStartAt));
  if (!Number.isFinite(residue) || residue < 0) {
    return undefined;
  }
  return residue;
}

function finite(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Defensive read. Does not mutate `raw`.
 * Drops unknown elements. Keeps every valid list-tests interval, in order.
 * More than one test-process, or more than one result-read, drops that whole class.
 * Residue survives only beside one measured process and one measured result read.
 */
export function readObservedTiming(raw: unknown): SealedTiming {
  if (!raw || typeof raw !== "object") {
    return {};
  }
  const record = raw as { intervals?: unknown; unattributedMs?: unknown };
  if (!Array.isArray(record.intervals)) {
    return {};
  }
  const cleaned = record.intervals.flatMap((item) => {
    const interval = readOneInterval(item);
    return interval ? [interval] : [];
  });
  const listTests = cleaned.filter((interval) => interval.kind === "list-tests");
  const processes = cleaned.filter((interval) => interval.kind === "test-process");
  const reads = cleaned.filter((interval) => interval.kind === "result-read");
  const intervals: ObservedInterval[] = [...listTests];
  const processOk = processes.length <= 1;
  const readOk = reads.length <= 1;
  if (processes.length === 1) {
    intervals.push(processes[0]);
  }
  if (reads.length === 1) {
    intervals.push(reads[0]);
  }
  const sealed: SealedTiming = {};
  if (intervals.length > 0) {
    sealed.intervals = intervals;
  }
  const process = processOk ? processes[0] : undefined;
  const read = readOk ? reads[0] : undefined;
  const residue =
    typeof record.unattributedMs === "number" ? reliableRunDurationMs(record.unattributedMs) : undefined;
  if (process?.status === "measured" && read?.status === "measured" && residue !== undefined) {
    sealed.unattributedMs = residue;
  }
  return sealed;
}

function readOneInterval(item: unknown): ObservedInterval | undefined {
  if (!item || typeof item !== "object") {
    return undefined;
  }
  const record = item as { kind?: unknown; status?: unknown; durationMs?: unknown; closedAfterCancel?: unknown };
  if (!isKind(record.kind) || !isStatus(record.status)) {
    return undefined;
  }
  if (record.status === "measured") {
    const durationMs = typeof record.durationMs === "number" ? reliableRunDurationMs(record.durationMs) : undefined;
    if (durationMs === undefined) {
      return undefined;
    }
    const interval: ObservedInterval = {
      kind: record.kind,
      status: "measured",
      durationMs,
    };
    if (record.kind === "test-process" && record.closedAfterCancel === true) {
      return { ...interval, closedAfterCancel: true };
    }
    return interval;
  }
  return { kind: record.kind, status: record.status };
}

function isKind(value: unknown): value is IntervalKind {
  return typeof value === "string" && (KINDS as readonly string[]).includes(value);
}

function isStatus(value: unknown): value is IntervalStatus {
  return typeof value === "string" && (STATUSES as readonly string[]).includes(value);
}

export function sanitizePersistedTiming<T extends { intervals?: unknown; unattributedMs?: unknown }>(
  entry: T,
): T {
  const timing = readObservedTiming(entry);
  const next = { ...entry };
  if (timing.intervals) {
    next.intervals = timing.intervals;
  } else {
    delete next.intervals;
  }
  if (timing.unattributedMs !== undefined) {
    next.unattributedMs = timing.unattributedMs;
  } else {
    delete next.unattributedMs;
  }
  return next;
}

export interface HeroTimingSelection {
  provenance: LastKnownProvenance;
  entryId: string | undefined;
  paintedExecutionId: string | undefined;
}

/**
 * The new hero sentence follows the same history entry that already supplies
 * the recorded duration, and only when that entry is the painted run.
 * Count or duration equality is not an identity.
 */
export function selectHeroTimingEntry(input: HeroTimingSelection): boolean {
  if (!input.entryId) {
    return false;
  }
  if (input.provenance === "fromRehydrate") {
    return false;
  }
  if (input.provenance === "fromHistory") {
    return true;
  }
  return input.paintedExecutionId !== undefined && input.paintedExecutionId === input.entryId;
}

export function heroTimingSentence(
  entry: Pick<RunHistoryEntry, "durationMs" | "runKind" | "intervals">,
  locale: PilotLocale,
): string | undefined {
  return subjectSentence(entry, locale);
}

/** Hover text for the hero line. The sentence stays short; this holds the clock distinction. */
export function heroTimingTitle(
  entry: Pick<RunHistoryEntry, "durationMs" | "runKind" | "intervals">,
  locale: PilotLocale,
): string | undefined {
  if (!subjectSentence(entry, locale)) {
    return undefined;
  }
  if (effectiveRunKind(entry) === "debug") {
    return t(locale, "timing.hero.title.debug");
  }
  const winners = longestMeasured(entry.intervals ?? []);
  const kind = winners.length === 1 ? winners[0].kind : undefined;
  if (kind === "list-tests") {
    return t(locale, "timing.hero.title.listTests");
  }
  if (kind === "test-process") {
    return t(locale, "timing.hero.title.process");
  }
  if (kind === "result-read") {
    return t(locale, "timing.hero.title.resultRead");
  }
  return undefined;
}

export interface TimingFact {
  label: string;
  value: string;
  /** State or order the value itself does not state. */
  title?: string;
}

export interface TimingDisclosure {
  facts: TimingFact[];
  notes: string[];
}

/**
 * Label/value rows for one history entry, plus the clock notes kept behind a disclosure.
 * Legacy entries, and entries with nothing observed, return undefined.
 */
export function projectTimingDisclosure(
  entry: RunHistoryEntry,
  locale: PilotLocale,
): TimingDisclosure | undefined {
  const intervals = entry.intervals ?? [];
  const residue = reliableRunDurationMs(entry.unattributedMs);
  if (intervals.length === 0 && residue === undefined) {
    return undefined;
  }
  const facts: TimingFact[] = [];
  if (reliableRunDurationMs(entry.durationMs) === undefined) {
    facts.push({
      label: t(locale, "timing.row.recorded"),
      value: t(locale, "timing.value.notObserved"),
      title: t(locale, "timing.recordedAbsent"),
    });
  }
  let lastListTests = -1;
  for (const interval of intervals) {
    facts.push(intervalFact(interval, entry, locale));
    if (interval.kind === "list-tests") {
      lastListTests = facts.length;
    }
  }
  const waits = intervals.filter((interval) => interval.kind === "list-tests");
  const measuredWaits = waits.filter(
    (interval): interval is Extract<ObservedInterval, { status: "measured" }> => interval.status === "measured",
  );
  if (lastListTests >= 0 && waits.length > 1 && measuredWaits.length === waits.length) {
    const total = measuredWaits.reduce((sum, interval) => sum + interval.durationMs, 0);
    facts.splice(lastListTests, 0, {
      label: t(locale, "timing.row.listTestsTotal"),
      value: formatDuration(total, "auto"),
    });
  }
  if (residue !== undefined) {
    facts.push({
      label: t(locale, "timing.row.unattributed"),
      value: formatDuration(residue, "auto"),
    });
  }
  const scenarios = scenarioFact(entry, locale);
  facts.push(scenarios.fact);
  return { facts, notes: timingNotes(entry, locale, scenarios) };
}

function subjectSentence(
  entry: Pick<RunHistoryEntry, "durationMs" | "runKind" | "intervals">,
  locale: PilotLocale,
): string | undefined {
  if (reliableRunDurationMs(entry.durationMs) === undefined) {
    return undefined;
  }
  if (effectiveRunKind(entry) === "debug") {
    return t(locale, "timing.hero.debug");
  }
  const intervals = entry.intervals ?? [];
  const winners = longestMeasured(intervals);
  if (winners.length === 0) {
    return undefined;
  }
  const duration = formatDuration(winners[0].durationMs, "auto");
  const unfinished = intervals.some(
    (interval) => interval.status === "incomplete" || interval.status === "not-observed",
  );
  if (winners.length > 1) {
    const kinds = joinKinds(
      winners.map((interval) => t(locale, kindKey(interval.kind))),
      locale,
    );
    return t(locale, unfinished ? "timing.hero.tieUnfinished" : "timing.hero.tie", { kinds, duration });
  }
  const kind = winners[0].kind;
  if (kind === "list-tests") {
    return t(locale, unfinished ? "timing.hero.listTestsUnfinished" : "timing.hero.listTests", { duration });
  }
  if (kind === "test-process") {
    return t(locale, unfinished ? "timing.hero.processUnfinished" : "timing.hero.process", { duration });
  }
  return t(locale, unfinished ? "timing.hero.resultReadUnfinished" : "timing.hero.resultRead", { duration });
}

function longestMeasured(intervals: ObservedInterval[]): Extract<ObservedInterval, { status: "measured" }>[] {
  const measured = intervals.filter(
    (interval): interval is Extract<ObservedInterval, { status: "measured" }> => interval.status === "measured",
  );
  if (measured.length === 0) {
    return [];
  }
  const max = Math.max(...measured.map((interval) => interval.durationMs));
  return measured.filter((interval) => interval.durationMs === max);
}

function intervalFact(
  interval: ObservedInterval,
  entry: Pick<RunHistoryEntry, "status">,
  locale: PilotLocale,
): TimingFact {
  const label = t(locale, kindKey(interval.kind));
  if (interval.status !== "measured") {
    return {
      label,
      value:
        interval.status === "not-applicable"
          ? t(locale, "timing.value.notApplicable")
          : interval.status === "incomplete"
            ? t(locale, "timing.value.incomplete")
            : t(locale, "timing.value.notObserved"),
      title:
        interval.status === "incomplete"
          ? t(locale, interval.kind === "result-read" ? "timing.resultRead.incomplete" : interval.kind === "test-process" ? "timing.process.incomplete" : "timing.listTests.incomplete")
          : undefined,
    };
  }
  const duration = formatDuration(interval.durationMs, "auto");
  if (
    interval.kind === "test-process" &&
    entry.status === "canceled" &&
    interval.closedAfterCancel === true
  ) {
    return {
      label,
      value: t(locale, "timing.value.afterCancel", { duration }),
      title: t(locale, "timing.process.canceled"),
    };
  }
  return { label, value: duration };
}

function scenarioFact(
  entry: Pick<RunHistoryEntry, "scenarios" | "intervals">,
  locale: PilotLocale,
): { fact: TimingFact; present: number; sum: number; exceeds: boolean } {
  let sum = 0;
  let present = 0;
  let missing = 0;
  for (const row of entry.scenarios ?? []) {
    if (typeof row.durationMs === "number" && Number.isFinite(row.durationMs) && row.durationMs >= 0) {
      sum += row.durationMs;
      present += 1;
    } else {
      missing += 1;
    }
  }
  const processes = (entry.intervals ?? []).filter((interval) => interval.kind === "test-process");
  const process = processes.length === 1 ? processes[0] : undefined;
  const exceeds = present > 0 && process?.status === "measured" && sum > process.durationMs;
  const fact: TimingFact =
    present === 0
      ? { label: t(locale, "timing.row.scenarios"), value: t(locale, "timing.value.scenariosNone") }
      : missing > 0
        ? {
            label: t(locale, "timing.row.scenarios"),
            value: t(locale, "timing.value.scenariosPartial", {
              duration: formatDuration(sum, "auto"),
              count: present,
              missing,
            }),
          }
        : {
            label: t(locale, "timing.row.scenarios"),
            value: t(locale, "timing.value.scenarios", {
              duration: formatDuration(sum, "auto"),
              count: present,
            }),
          };
  return { fact, present, sum, exceeds };
}

function timingNotes(
  entry: RunHistoryEntry,
  locale: PilotLocale,
  scenarios: { present: number; exceeds: boolean },
): string[] {
  const notes: string[] = [];
  const intervals = entry.intervals ?? [];
  if (effectiveRunKind(entry) === "debug") {
    notes.push(t(locale, "timing.notes.debug"));
  }
  const waits = intervals.filter((interval) => interval.kind === "list-tests");
  if (waits.some((interval) => interval.status === "measured")) {
    notes.push(t(locale, "timing.notes.clocks"));
  }
  if (waits.some((interval) => interval.status === "incomplete" || interval.status === "not-observed")) {
    notes.push(t(locale, "timing.notes.noTotal"));
  }
  if (intervals.some((interval) => interval.kind === "test-process" && interval.status === "measured")) {
    notes.push(t(locale, "timing.notes.process"));
  }
  if (scenarios.present > 0) {
    notes.push(t(locale, "timing.notes.scenarios"));
  }
  if (scenarios.exceeds) {
    notes.push(t(locale, "timing.notes.exceeds"));
  }
  if (reliableRunDurationMs(entry.unattributedMs) !== undefined) {
    notes.push(t(locale, "timing.notes.unattributed"));
  }
  return notes;
}

function kindKey(kind: IntervalKind): "timing.kind.listTests" | "timing.kind.process" | "timing.kind.resultRead" {
  if (kind === "list-tests") {
    return "timing.kind.listTests";
  }
  if (kind === "test-process") {
    return "timing.kind.process";
  }
  return "timing.kind.resultRead";
}

function joinKinds(labels: string[], locale: PilotLocale): string {
  if (labels.length <= 1) {
    return labels[0] ?? "";
  }
  const conjunction = locale === "es" ? " y " : " and ";
  return `${labels.slice(0, -1).join(", ")}${conjunction}${labels[labels.length - 1]}`;
}
