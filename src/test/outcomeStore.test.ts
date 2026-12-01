import * as assert from "assert";
import { describe, it } from "node:test";
import { restoredEvidence, StoreEvidence } from "../core/results/resultEvidence";
import { OutcomeStore } from "../providers/outcomeStore";
import { collectOutcomeKeysForTargets } from "../core/runner/runScope";
import { DomainGroup } from "../core/gherkin/model";

describe("OutcomeStore", () => {
  const domains: DomainGroup[] = [
    {
      name: "General",
      features: [
        {
          name: "Sample",
          filePath: "/x/Sample.feature",
          tags: [],
          scenarios: [
            { name: "One", tags: [], line: 2, isOutline: false },
            {
              name: "Many",
              tags: [],
              line: 5,
              isOutline: true,
              examples: [
                { rowIndex: 0, line: 8, headers: ["x"], values: ["a"], label: "x=a" },
                { rowIndex: 1, line: 9, headers: ["x"], values: ["b"], label: "x=b" },
              ],
            },
          ],
        },
      ],
    },
  ];

  it("isEmpty reflects whether any outcomes are stored", () => {
    const store = new OutcomeStore();
    assert.strictEqual(store.isEmpty(), true);
    store.set("/x/Sample.feature::2::One", "passed");
    assert.strictEqual(store.isEmpty(), false);
    store.clearAll();
    assert.strictEqual(store.isEmpty(), true);
  });

  it("clears only in-scope keys for partial runs", () => {
    const store = new OutcomeStore();
    store.set("/x/Sample.feature::2::One", "passed");
    store.set("/x/Sample.feature::5::Many::row0", "failed", undefined, "assertion failed");
    store.set("/x/Sample.feature::5::Many::row1", "passed");

    store.clearForRunScope(
      [{ kind: "scenario", feature: domains[0].features[0], scenario: domains[0].features[0].scenarios[0] }],
      domains,
    );

    assert.strictEqual(store.get("/x/Sample.feature::2::One"), undefined);
    assert.strictEqual(store.get("/x/Sample.feature::5::Many::row0"), "failed");
    assert.strictEqual(store.getErrorMessage("/x/Sample.feature::5::Many::row0"), "assertion failed");
    assert.strictEqual(store.get("/x/Sample.feature::5::Many::row1"), "passed");
  });

  it("keeps a previous duration when a later set omits durationMs", () => {
    const store = new OutcomeStore();
    store.set("k", "passed", 1250);
    store.set("k", "failed");
    assert.strictEqual(store.get("k"), "failed");
    assert.strictEqual(store.getDuration("k"), 1250);
  });

  it("stores sanitized error messages and clears on clearAll", () => {
    const store = new OutcomeStore();
    store.set("k", "failed", 100, "password=secret");
    assert.match(store.getErrorMessage("k")!, /REDACTED/);
    store.clearAll();
    assert.strictEqual(store.getErrorMessage("k"), undefined);
  });

  it("collectOutcomeKeysForTargets matches store keys", () => {
    const keys = collectOutcomeKeysForTargets(
      [{ kind: "scenario", feature: domains[0].features[0], scenario: domains[0].features[0].scenarios[1] }],
      domains,
    );
    assert.ok(keys instanceof Set);
    assert.strictEqual(keys.size, 2);
  });

  it("replaces the note when a later write has the same counts and different evidence", () => {
    const store = new OutcomeStore();
    const first = store.beginExclusiveWrite();
    store.set("a", "passed");
    assert.strictEqual(store.commitExclusiveEvidence(first, trxEvidence), true);
    assert.strictEqual(authorityOf(store.evidence()), "trx");

    const second = store.beginExclusiveWrite();
    store.set("a", "passed");
    assert.strictEqual(store.commitExclusiveEvidence(second, cucumberEvidence), true);
    assert.strictEqual(authorityOf(store.evidence()), "cucumber");
    assert.strictEqual(store.get("a"), "passed");
  });

  it("drops the note when the same outcome is written again after the batch closes", () => {
    const store = new OutcomeStore();
    const token = store.beginExclusiveWrite();
    store.set("a", "passed");
    store.commitExclusiveEvidence(token, trxEvidence);
    store.set("a", "passed");
    assert.strictEqual(store.evidence(), undefined);
    assert.strictEqual(store.get("a"), "passed");
  });

  it("refuses one report for retained keys from another write", () => {
    const store = new OutcomeStore();
    store.set("kept", "passed");
    const token = store.beginExclusiveWrite();
    store.set("fresh", "passed");
    assert.strictEqual(store.commitExclusiveEvidence(token, trxEvidence), false);
    assert.strictEqual(store.evidence(), undefined);
    assert.strictEqual(store.get("kept"), "passed");
    assert.strictEqual(store.get("fresh"), "passed");
  });

  it("ignores a stale token after a newer write commits", () => {
    const store = new OutcomeStore();
    const older = store.beginExclusiveWrite();
    store.set("a", "passed");
    const newer = store.beginExclusiveWrite();
    store.set("a", "passed");
    assert.strictEqual(store.commitExclusiveEvidence(older, trxEvidence), false);
    assert.strictEqual(store.commitExclusiveEvidence(newer, cucumberEvidence), true);
    assert.strictEqual(store.commitExclusiveEvidence(older, trxEvidence), false);
    assert.strictEqual(authorityOf(store.evidence()), "cucumber");
  });

  it("keeps the painted execution id only while that run's evidence is current", () => {
    const store = new OutcomeStore();
    const painted = store.beginExclusiveWrite();
    store.set("a", "passed");
    assert.strictEqual(store.commitExclusiveEvidence(painted, trxEvidence, "e-painted"), true);
    assert.strictEqual(store.paintedExecutionId(), "e-painted");

    const stale = store.beginExclusiveWrite();
    store.beginExclusiveWrite();
    store.set("a", "failed");
    assert.strictEqual(store.commitExclusiveEvidence(stale, trxEvidence, "e-late"), false);
    assert.strictEqual(store.paintedExecutionId(), undefined);

    const current = store.beginExclusiveWrite();
    store.set("a", "passed");
    assert.strictEqual(store.commitExclusiveEvidence(current, trxEvidence, "e-current"), true);
    assert.strictEqual(store.paintedExecutionId(), "e-current");
    assert.strictEqual(store.commitExclusiveEvidence(painted, trxEvidence, "e-late"), false);
    assert.strictEqual(store.paintedExecutionId(), "e-current");
  });

  it("clears the note on full clear, scoped clear, and a skip reason outside the batch", () => {
    const store = new OutcomeStore();
    const token = store.beginExclusiveWrite();
    store.set("/x/Sample.feature::2::One", "skipped");
    store.setSkipReason("/x/Sample.feature::2::One", "not_in_trx");
    assert.strictEqual(store.commitExclusiveEvidence(token, trxEvidence), true);

    store.setSkipReason("/x/Sample.feature::2::One", "canceled");
    assert.strictEqual(store.evidence(), undefined);

    const again = store.beginExclusiveWrite();
    store.set("/x/Sample.feature::2::One", "passed");
    store.commitExclusiveEvidence(again, trxEvidence);
    store.clearForRunScope(
      [{ kind: "scenario", feature: domains[0].features[0], scenario: domains[0].features[0].scenarios[0] }],
      domains,
    );
    assert.strictEqual(store.evidence(), undefined);

    const restored = store.beginExclusiveWrite();
    store.set("a", "passed");
    store.commitExclusiveEvidence(restored, trxEvidence);
    store.clearAll();
    assert.strictEqual(store.evidence(), undefined);
    assert.strictEqual(store.isEmpty(), true);
  });

  it("binds restored evidence to the keys this token wrote and keeps a later write from inheriting it", () => {
    const store = new OutcomeStore();
    store.set("foreign", "passed");
    const refused = store.beginExclusiveWrite();
    store.set("painted", "failed");
    store.setAttributionNote("painted", "insufficient:not-observed");
    assert.strictEqual(store.commitExclusiveEvidence(refused, restoredEvidence(trxPublication), "live-run"), false);
    assert.strictEqual(store.get("foreign"), "passed");
    assert.strictEqual(store.get("painted"), "failed");
    assert.strictEqual(store.evidence(), undefined);

    store.clearAll();
    const token = store.beginExclusiveWrite();
    store.set("kept", "passed");
    store.set("other", "skipped");
    store.setAttributionNote("kept", "insufficient:not-observed");
    assert.strictEqual(store.commitExclusiveEvidence(token, restoredEvidence(trxPublication), "live-run"), true);
    assert.strictEqual(store.evidence()?.kind, "restored");
    assert.strictEqual(store.paintedExecutionId(), undefined);
    assert.strictEqual(store.getAttributionNote("kept"), "insufficient:not-observed");
    assert.strictEqual(store.get("absent"), undefined);

    store.set("later", "failed");
    assert.strictEqual(store.evidence(), undefined);
    assert.strictEqual(store.get("kept"), "passed");
    assert.strictEqual(store.get("later"), "failed");
  });
});

function authorityOf(evidence: StoreEvidence | undefined): string | undefined {
  if (!evidence) {
    return undefined;
  }
  return evidence.publication.publication === "accepted" ? evidence.publication.authority : undefined;
}

const trxPublication = {
  publication: "accepted" as const,
  authority: "trx" as const,
  source: "trx" as const,
  reason: "trx-usable" as const,
};

const trxEvidence: StoreEvidence = {
  kind: "run",
  status: "completed",
  publication: {
    publication: "accepted",
    authority: "trx",
    source: "trx",
    reason: "trx-usable",
  },
};

const cucumberEvidence: StoreEvidence = {
  kind: "run",
  status: "completed",
  publication: {
    publication: "accepted",
    authority: "cucumber",
    source: "cucumber",
    reason: "cucumber-during-run",
  },
};
