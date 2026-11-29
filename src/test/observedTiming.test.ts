import * as assert from "assert";
import { describe, it } from "node:test";
import { EventEmitter } from "events";
import { durationFromInvocation } from "../core/results/resultEvidence";
import { RunHistoryEntry } from "../core/results/runHistory";
import {
  copyInvocationTiming,
  createInvocationTiming,
  ensureListTestsRecorded,
  heroTimingSentence,
  intervalFromMonotonicWait,
  measureAwaitedListTests,
  projectTimingDisclosure,
  readObservedTiming,
  sanitizePersistedTiming,
  sealObservedTiming,
  selectHeroTimingEntry,
  watchChildProcess,
  type InvocationTiming,
  type ObservedInterval,
} from "../core/results/observedTiming";

function measured(kind: ObservedInterval["kind"], durationMs: number): ObservedInterval {
  return { kind, status: "measured", durationMs };
}

function measuredProcess(durationMs: number, closedAfterCancel?: true): ObservedInterval {
  return closedAfterCancel
    ? { kind: "test-process", status: "measured", durationMs, closedAfterCancel }
    : { kind: "test-process", status: "measured", durationMs };
}

function bag(partial: Partial<InvocationTiming> = {}): InvocationTiming {
  return { listTests: [], ...partial };
}

function entry(partial: Partial<RunHistoryEntry> & Pick<RunHistoryEntry, "id">): RunHistoryEntry {
  return {
    timestamp: 1,
    stage: "test",
    mode: "parallel",
    passed: 1,
    failed: 0,
    skipped: 0,
    total: 1,
    scenarios: [],
    durationMs: 100,
    ...partial,
  };
}

describe("observed timing", () => {
  it("keeps the wall-clock clamp and does not reuse it for a monotonic wait", () => {
    assert.strictEqual(durationFromInvocation(5000, 1000), 4000);
    assert.strictEqual(durationFromInvocation(1000, 5000), 0);
    assert.strictEqual(durationFromInvocation(1, undefined), undefined);
    assert.deepStrictEqual(intervalFromMonotonicWait("list-tests", 5, 4), {
      kind: "list-tests",
      status: "incomplete",
    });
    assert.deepStrictEqual(intervalFromMonotonicWait("list-tests", 5, 5), {
      kind: "list-tests",
      status: "measured",
      durationMs: 0,
    });
  });

  it("records an awaited rejection and does not record a skipped wait as zero", async () => {
    const waited = createInvocationTiming();
    await assert.rejects(measureAwaitedListTests(waited, async () => {
      throw new Error("timeout");
    }, () => 0));
    assert.strictEqual(waited.listTests.length, 1);
    assert.strictEqual(waited.listTests[0]?.status, "measured");

    const skipped = createInvocationTiming();
    ensureListTestsRecorded(skipped);
    assert.deepStrictEqual(skipped.listTests, [{ kind: "list-tests", status: "not-applicable" }]);
  });

  it("seals a zero residue and omits a positive remainder when the intervals overlap", () => {
    const exact = sealObservedTiming(
      bag({
        listTests: [measured("list-tests", 800)],
        bracketStart: 10,
        processStatus: "measured",
        spawnAt: 10,
        closeAt: 40,
        readStartAt: 40,
        readEndAt: 45,
      }),
      45,
    );
    assert.strictEqual(exact.unattributedMs, 0);
    assert.strictEqual(exact.intervals?.find((item) => item.kind === "list-tests")?.status, "measured");

    const gap = sealObservedTiming(
      bag({
        bracketStart: 0,
        processStatus: "measured",
        spawnAt: 0,
        closeAt: 10,
        readStartAt: 15,
        readEndAt: 20,
      }),
      30,
    );
    assert.strictEqual(gap.unattributedMs, 15);

    const overlap = sealObservedTiming(
      bag({
        bracketStart: 0,
        processStatus: "measured",
        spawnAt: 0,
        closeAt: 10,
        readStartAt: 4,
        readEndAt: 8,
      }),
      20,
    );
    assert.strictEqual(overlap.unattributedMs, undefined);
    assert.ok((overlap.intervals ?? []).some((item) => item.kind === "test-process" && item.status === "measured"));
  });

  it("omits residue for debug, an incomplete read, and a read that ends after the bracket", () => {
    const debug = sealObservedTiming(
      bag({
        bracketStart: 0,
        processStatus: "not-applicable",
        readStartAt: 5,
        readEndAt: 8,
      }),
      20,
    );
    assert.strictEqual(debug.unattributedMs, undefined);
    assert.deepStrictEqual(
      debug.intervals?.find((item) => item.kind === "test-process"),
      { kind: "test-process", status: "not-applicable" },
    );

    const incomplete = sealObservedTiming(
      bag({
        bracketStart: 0,
        processStatus: "measured",
        spawnAt: 1,
        closeAt: 4,
        readStartAt: 4,
      }),
      9,
    );
    assert.strictEqual(incomplete.unattributedMs, undefined);

    const roundedNegative = sealObservedTiming(
      bag({
        bracketStart: 0,
        processStatus: "measured",
        spawnAt: 0,
        closeAt: 0.6,
        readStartAt: 0.6,
        readEndAt: 1.2,
      }),
      1.1,
    );
    assert.strictEqual(roundedNegative.unattributedMs, undefined);
  });

  it("copies the bag so a later invocation cannot rewrite a pending one", () => {
    const original = createInvocationTiming();
    original.listTests.push(measured("list-tests", 111));
    const copy = copyInvocationTiming(original);
    original.listTests[0] = measured("list-tests", 999);
    assert.strictEqual(copy.listTests[0]?.status === "measured" && copy.listTests[0].durationMs, 111);
  });

  it("drops contradictory persisted classes and keeps list-tests order", () => {
    const raw = {
      intervals: [
        measured("list-tests", 10),
        { kind: "list-tests", status: "incomplete", durationMs: 4 },
        { kind: "test-process", status: "measured", durationMs: 5 },
        { kind: "test-process", status: "incomplete" },
        { kind: "result-read", status: "measured", durationMs: 1 },
        { kind: "result-read", status: "not-observed" },
        { kind: "mystery", status: "measured", durationMs: 9 },
        { kind: "list-tests", status: "measured" },
        measured("list-tests", 12),
      ],
      unattributedMs: 7,
    };
    const read = readObservedTiming(raw);
    assert.deepStrictEqual(
      read.intervals?.filter((item) => item.kind === "list-tests"),
      [measured("list-tests", 10), { kind: "list-tests", status: "incomplete" }, measured("list-tests", 12)],
    );
    assert.strictEqual(read.intervals?.some((item) => item.kind === "test-process"), false);
    assert.strictEqual(read.intervals?.some((item) => item.kind === "result-read"), false);
    assert.strictEqual(read.unattributedMs, undefined);
    assert.strictEqual(raw.unattributedMs, 7);
    assert.strictEqual(raw.intervals.length, 9);
  });

  it("drops residue that is not backed by one measured process and one measured read", () => {
    const absent = readObservedTiming({ unattributedMs: 4, intervals: [measured("list-tests", 1)] });
    assert.strictEqual(absent.unattributedMs, undefined);

    const incomplete = readObservedTiming({
      unattributedMs: 4,
      intervals: [
        { kind: "test-process", status: "incomplete" },
        measured("result-read", 2),
      ],
    });
    assert.strictEqual(incomplete.unattributedMs, undefined);
    assert.strictEqual(incomplete.intervals?.length, 2);

    const kept = readObservedTiming({
      unattributedMs: 0,
      intervals: [
        { kind: "list-tests", status: "incomplete" },
        measuredProcess(5, true),
        measured("result-read", 1),
      ],
    });
    assert.strictEqual(kept.unattributedMs, 0);
    const process = kept.intervals?.find((item) => item.kind === "test-process");
    assert.strictEqual(process?.status === "measured" && process.closedAfterCancel, true);

    const legacy = sanitizePersistedTiming(entry({ id: "legacy" }));
    assert.strictEqual(legacy.intervals, undefined);
    assert.strictEqual(legacy.unattributedMs, undefined);
  });

  it("uses the cancellation sentence only when the producer marked the close", () => {
    const neutral = projectTimingDisclosure(
      entry({
        id: "c",
        status: "canceled",
        intervals: [measured("test-process", 40), measured("result-read", 2)],
      }),
      "en",
    );
    const neutralText = JSON.stringify(neutral);
    assert.strictEqual(neutralText.includes("after cancellation"), false);
    assert.strictEqual(neutralText.includes("monotonic"), false);
    assert.deepStrictEqual(
      neutral?.facts.filter((fact) => fact.label === "test process").map((fact) => fact.value),
      ["40 ms"],
    );

    const ordered = projectTimingDisclosure(
      entry({
        id: "c2",
        status: "canceled",
        intervals: [measuredProcess(40, true), measured("result-read", 2)],
      }),
      "en",
    );
    const process = ordered?.facts.find((fact) => fact.label === "test process");
    assert.strictEqual(process?.value, "40 ms · after cancel");
    assert.match(process?.title ?? "", /ended after cancellation/);

    const completed = projectTimingDisclosure(
      entry({
        id: "c3",
        status: "completed",
        intervals: [measuredProcess(40, true)],
      }),
      "en",
    );
    assert.strictEqual(JSON.stringify(completed).includes("after cancel"), false);
  });

  it("keeps repeated list-tests in order and totals them once", () => {
    const view = projectTimingDisclosure(
      entry({
        id: "two",
        intervals: [measured("list-tests", 100), measured("list-tests", 20), measured("test-process", 30)],
      }),
      "en",
    );
    assert.deepStrictEqual(
      view?.facts.slice(0, 3).map((fact) => `${fact.label}=${fact.value}`),
      ["list-tests wait=100 ms", "list-tests wait=20 ms", "list-tests, total=120 ms"],
    );
    assert.strictEqual(view?.facts.filter((fact) => fact.label === "Recorded").length, 0);
  });

  it("names the residue in the notes and does not invent a hero without a duration", () => {
    const view = projectTimingDisclosure(
      entry({
        id: "r",
        durationMs: 90,
        unattributedMs: 15,
        intervals: [measured("test-process", 70), measured("result-read", 5)],
        scenarios: [{ featurePath: "a", scenarioLine: 1, scenarioName: "A", outcome: "passed", durationMs: 200 }],
      }),
      "en",
    );
    assert.ok(view?.notes.some((line) => line.includes("monotonic bracket")));
    assert.ok(view?.notes.some((line) => line.includes("not overhead")));
    assert.strictEqual(view?.facts.some((fact) => fact.label === "Unattributed" && fact.value === "15 ms"), true);
    assert.strictEqual(heroTimingSentence(entry({ id: "missing", durationMs: undefined, intervals: [measured("test-process", 10)] }), "en"), undefined);
    const debug = heroTimingSentence(
      entry({
        id: "debug",
        runKind: "debug",
        durationMs: 4000,
        intervals: [measured("result-read", 8), { kind: "test-process", status: "not-applicable" }],
      }),
      "en",
    );
    assert.strictEqual(debug, "Debug session, including pauses.");
    assert.doesNotMatch(debug ?? "", /Longest observed/);
    const partial = projectTimingDisclosure(
      entry({
        id: "partial",
        intervals: [measured("test-process", 30)],
        scenarios: [
          { featurePath: "a", scenarioLine: 1, scenarioName: "A", outcome: "passed", durationMs: 10 },
          { featurePath: "a", scenarioLine: 2, scenarioName: "B", outcome: "passed" },
        ],
      }),
      "en",
    );
    assert.strictEqual(partial?.facts.find((fact) => fact.label === "Scenarios")?.value, "10 ms · 1, 1 missing");
    assert.ok(partial?.notes.some((line) => line.includes("not zero")));
    const absent = projectTimingDisclosure(
      entry({ id: "missing", durationMs: undefined, intervals: [measured("test-process", 10)] }),
      "es",
    );
    assert.strictEqual(absent?.facts.find((fact) => fact.label === "Registrada")?.title, "La duración registrada no se observó.");
  });

  it("selects the hero subject without comparing counts or durations", () => {
    assert.strictEqual(
      selectHeroTimingEntry({ provenance: "fromLiveSession", entryId: "a", paintedExecutionId: "b" }),
      false,
    );
    assert.strictEqual(
      selectHeroTimingEntry({ provenance: "fromLiveSession", entryId: "b", paintedExecutionId: "b" }),
      true,
    );
    assert.strictEqual(
      selectHeroTimingEntry({ provenance: "fromHistory", entryId: "a", paintedExecutionId: undefined }),
      true,
    );
    assert.strictEqual(
      selectHeroTimingEntry({ provenance: "fromRehydrate", entryId: "a", paintedExecutionId: "a" }),
      false,
    );
    assert.strictEqual(
      selectHeroTimingEntry({ provenance: "fromLiveSession", entryId: undefined, paintedExecutionId: undefined }),
      false,
    );
  });

  it("freezes a process watch when close is unobserved", () => {
    const child = new EventEmitter();
    const signal = new AbortController().signal;
    let now = 0;
    const watch = watchChildProcess(child, signal, () => now);
    now = 3;
    child.emit("spawn");
    watch.markCloseUnobserved();
    now = 30;
    child.emit("close", 0, null);
    const shot = watch.snapshot();
    assert.deepStrictEqual(shot.interval, { kind: "test-process", status: "incomplete" });
    assert.strictEqual(shot.closedAfterCancel, false);
  });
});
