import * as assert from "assert";
import * as path from "path";
import { describe, it } from "node:test";
import { selectContextualTrx, selectHistorySlice, latestKeyedEntry } from "../core/results/historyContext";
import { PilotTrxCandidate } from "../core/results/pilotTrxDiscovery";
import { RunHistoryEntry } from "../core/results/runHistory";

const active = "aaaaaaaaaaaaaaaa/A.csproj";
const other = "bbbbbbbbbbbbbbbb/B.csproj";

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
    ...partial,
  };
}

function accepted(id: string, trxPath: string, projectKey?: string): RunHistoryEntry {
  return entry({
    id,
    projectKey,
    trxPath,
    publication: "accepted",
    source: "trx",
    authority: "trx",
    acceptanceReason: "trx-usable",
  });
}

function file(dir: string, name: string, mtimeMs: number): PilotTrxCandidate {
  return { absolutePath: path.join(dir, name), fileName: name, mtimeMs };
}

describe("historyContext", () => {
  it("slices by project without treating a different key as unknown", () => {
    const history = [
      accepted("legacy", "/shared/bdd-pilot-1.trx"),
      accepted("a", "/shared/bdd-pilot-2.trx", active),
      accepted("b", "/shared/bdd-pilot-3.trx", other),
    ];
    assert.deepStrictEqual(selectHistorySlice(history, active, "active").map((item) => item.id), ["a"]);
    assert.deepStrictEqual(selectHistorySlice(history, undefined, "active"), []);
    assert.deepStrictEqual(selectHistorySlice(history, active, "unknown").map((item) => item.id), ["legacy"]);
    assert.strictEqual(selectHistorySlice(history, active, "all").length, 3);
    assert.strictEqual(latestKeyedEntry(history, active)?.id, "a");
    assert.strictEqual(latestKeyedEntry(history, undefined), undefined);
  });

  it("restores only the designated file of the active project", () => {
    const dir = "/shared/TestResults";
    const ours = path.join(dir, "bdd-pilot-eaaaaaaaaaaaaaaaa.trx");
    const theirs = path.join(dir, "bdd-pilot-ebbbbbbbbbbbbbbbb.trx");
    const unverified = path.join(dir, "bdd-pilot-1000.trx");
    const history = [
      accepted("a", ours, active),
      accepted("b", theirs, other),
    ];

    const selected = selectContextualTrx({
      activeKey: active,
      history,
      candidates: [file(dir, "bdd-pilot-eaaaaaaaaaaaaaaaa.trx", 10), file(dir, "bdd-pilot-ebbbbbbbbbbbbbbbb.trx", 20)],
    });
    assert.strictEqual(selected?.candidate.absolutePath, ours);

    const blocked = selectContextualTrx({
      activeKey: active,
      history,
      candidates: [
        file(dir, "bdd-pilot-eaaaaaaaaaaaaaaaa.trx", 10),
        file(dir, "bdd-pilot-1000.trx", 30),
      ],
    });
    assert.strictEqual(blocked, undefined);
    assert.ok(unverified);

    const noAssociation = selectContextualTrx({
      activeKey: active,
      history: [accepted("b", theirs, other)],
      candidates: [file(dir, "bdd-pilot-ebbbbbbbbbbbbbbbb.trx", 20)],
    });
    assert.strictEqual(noAssociation, undefined);

    const legacyOnly = selectContextualTrx({
      activeKey: active,
      history: [accepted("legacy", unverified)],
      candidates: [file(dir, "bdd-pilot-1000.trx", 30)],
    });
    assert.strictEqual(legacyOnly, undefined);

    const otherDirectory = selectContextualTrx({
      activeKey: active,
      history: [
        accepted("foreign", "/elsewhere/bdd-pilot-9.trx", other),
        accepted("a", ours, active),
      ],
      candidates: [file(dir, "bdd-pilot-eaaaaaaaaaaaaaaaa.trx", 10)],
    });
    assert.strictEqual(otherDirectory?.candidate.absolutePath, ours);

    const cucumber = selectContextualTrx({
      activeKey: active,
      history: [
        entry({
          id: "cucumber",
          projectKey: active,
          trxPath: ours,
          publication: "accepted",
          source: "cucumber",
          authority: "cucumber",
          acceptanceReason: "cucumber-during-run",
        }),
      ],
      candidates: [file(dir, "bdd-pilot-eaaaaaaaaaaaaaaaa.trx", 10)],
    });
    assert.strictEqual(cucumber, undefined);

    const approximate = selectContextualTrx({
      activeKey: active,
      history: [
        entry({
          id: "approx",
          projectKey: active,
          trxPath: ours,
          publication: "accepted",
          source: "trx",
          authority: "trx",
          acceptanceReason: "trx-usable",
          reason: "row-unmodified",
          precision: "approximate",
        }),
      ],
      candidates: [file(dir, "bdd-pilot-eaaaaaaaaaaaaaaaa.trx", 10)],
    });
    assert.strictEqual(approximate?.candidate.absolutePath, ours);

    const partial = selectContextualTrx({
      activeKey: active,
      history: [
        accepted("older", ours, active),
        entry({ id: "live", projectKey: active, publication: "partial-live", trxPath: theirs }),
      ],
      candidates: [file(dir, "bdd-pilot-eaaaaaaaaaaaaaaaa.trx", 10)],
    });
    assert.strictEqual(partial, undefined);

    assert.strictEqual(
      selectContextualTrx({ activeKey: undefined, history, candidates: [file(dir, "bdd-pilot-eaaaaaaaaaaaaaaaa.trx", 10)] }),
      undefined,
    );
  });
});
