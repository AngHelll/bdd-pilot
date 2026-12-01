import * as assert from "assert";
import { describe, it } from "node:test";
import { ResultAcceptance } from "../core/results/resultAcceptance";
import { PersistedReconciliation } from "../core/results/reconciliationPersist";
import { SourceReview } from "../core/results/rowIdentity";
import {
  buildPublication,
  durationFromInvocation,
  evidenceNotBefore,
  formatNoEvidenceLine,
  planRestoredCommit,
  projectResultEvidence,
  publicationFromFields,
  selectVisibleEvidence,
  StoreEvidence,
} from "../core/results/resultEvidence";

const trxAccept: ResultAcceptance = {
  decision: "accept",
  reason: "trx-usable",
  authority: "trx",
  source: "trx",
  authorityPath: "/tmp/project/TestResults/bdd-pilot-1.trx",
  summary: {
    source: "trx",
    passed: 1,
    failed: 0,
    skipped: 0,
    total: 1,
    results: [],
  },
};

const cucumberAccept: ResultAcceptance = {
  decision: "accept",
  reason: "cucumber-during-run",
  authority: "cucumber",
  source: "cucumber",
  authorityPath: "TestResults/cucumber.json",
  summary: {
    source: "cucumber",
    passed: 1,
    failed: 0,
    skipped: 0,
    total: 1,
    results: [],
  },
};

const reject: ResultAcceptance = { decision: "reject", reason: "stale-cucumber", authority: "none" };

describe("result evidence", () => {
  it("builds only the valid publication arms", () => {
    const trx = buildPublication({ acceptance: trxAccept, canceled: false, liveCompleted: 0 });
    assert.deepStrictEqual(trx, {
      publication: "accepted",
      authority: "trx",
      source: "trx",
      reason: "trx-usable",
      authorityPath: "/tmp/project/TestResults/bdd-pilot-1.trx",
    });
    const cucumber = buildPublication({ acceptance: cucumberAccept, canceled: true, liveCompleted: 3 });
    assert.strictEqual(cucumber?.publication, "accepted");
    assert.strictEqual(cucumber?.publication === "accepted" ? cucumber.source : undefined, "cucumber");
    const live = buildPublication({ acceptance: reject, canceled: true, liveCompleted: 2 });
    assert.deepStrictEqual(live, { publication: "partial-live" });
    assert.strictEqual(
      buildPublication({ acceptance: reject, canceled: true, liveCompleted: 0 }),
      undefined,
    );
    assert.strictEqual(
      buildPublication({
        acceptance: { decision: "reject", reason: "no-evidence", authority: "none" },
        canceled: false,
        liveCompleted: 4,
      }),
      undefined,
    );
  });

  it("drops contradictory and legacy fields", () => {
    assert.strictEqual(
      publicationFromFields({
        publication: "accepted",
        authority: "cucumber",
        source: "merged",
        reason: "cucumber-during-run",
      }),
      undefined,
    );
    assert.strictEqual(publicationFromFields({}), undefined);
    assert.strictEqual(publicationFromFields({ publication: "none" }), undefined);
    assert.deepStrictEqual(publicationFromFields({ publication: "partial-live", source: "trx" }), {
      publication: "partial-live",
    });
  });

  it("projects each evidence code and refuses a completed partial-live row", () => {
    assert.strictEqual(
      projectResultEvidence({
        publication: "accepted",
        authority: "trx",
        source: "merged",
        reason: "trx-usable",
      }),
      "current-trx",
    );
    assert.strictEqual(
      projectResultEvidence({
        status: "canceled",
        publication: "accepted",
        authority: "cucumber",
        source: "cucumber",
        reason: "cucumber-during-run",
      }),
      "canceled-with-cucumber",
    );
    assert.strictEqual(
      projectResultEvidence({ publication: "partial-live", status: "canceled" }),
      "partial-live",
    );
    assert.strictEqual(
      projectResultEvidence({ publication: "partial-live", status: "completed" }),
      "unspecified",
    );
    assert.strictEqual(
      projectResultEvidence({
        restored: true,
        publication: "accepted",
        authority: "trx",
        source: "trx",
        reason: "trx-usable",
      }),
      "restored-trx",
    );
    assert.strictEqual(projectResultEvidence({ unrecorded: true }), "no-evidence");
    assert.strictEqual(projectResultEvidence({}), "unspecified");
  });

  it("keeps a store note ahead of a history row with the same counts", () => {
    const cucumber: StoreEvidence = {
      kind: "run",
      status: "completed",
      publication: {
        publication: "accepted",
        authority: "cucumber",
        source: "cucumber",
        reason: "cucumber-during-run",
      },
    };
    const history = {
      status: "completed",
      publication: "accepted",
      authority: "trx",
      source: "trx",
      reason: "trx-usable",
    };
    assert.strictEqual(
      selectVisibleEvidence({ storeNonEmpty: true, storeEvidence: cucumber, history }),
      "current-cucumber",
    );
    assert.strictEqual(
      selectVisibleEvidence({ storeNonEmpty: true, history }),
      "unspecified",
    );
    assert.strictEqual(
      selectVisibleEvidence({ storeNonEmpty: false, history: {} }),
      "unspecified",
    );
    assert.strictEqual(
      selectVisibleEvidence({ storeNonEmpty: false, history }),
      "current-trx",
    );
    assert.strictEqual(
      selectVisibleEvidence({ storeNonEmpty: false, unrecordedFinish: true }),
      "no-evidence",
    );
    assert.strictEqual(
      selectVisibleEvidence({ storeNonEmpty: true, storeEvidence: cucumber, unrecordedFinish: true }),
      "current-cucumber",
    );
  });

  it("uses the invocation clock for duration and does not describe authorship", () => {
    assert.strictEqual(durationFromInvocation(5_000, 1_000), 4_000);
    assert.strictEqual(durationFromInvocation(5_000, undefined), undefined);
    assert.strictEqual(evidenceNotBefore(undefined, 10_000), 10_001);
    assert.strictEqual(evidenceNotBefore(8_000), 3_000);
    const line = formatNoEvidenceLine("stale-cucumber", "en");
    assert.match(line, /No accepted evidence/);
    assert.match(line, /older than this run/);
    assert.doesNotMatch(line, /written by|produced by|author/i);
    const clock = formatNoEvidenceLine("no-evidence", "es");
    assert.match(clock, /Sin evidencia aceptada/);
  });

  it("keeps an accepted TRX when the same entry is approximate", () => {
    const fields = {
      publication: "accepted",
      authority: "trx",
      source: "trx",
      acceptanceReason: "trx-usable",
      reason: "row-unmodified",
      authorityPath: "/tmp/project/TestResults/bdd-pilot-1.trx",
    };
    assert.deepStrictEqual(publicationFromFields(fields), {
      publication: "accepted",
      authority: "trx",
      source: "trx",
      reason: "trx-usable",
      authorityPath: "/tmp/project/TestResults/bdd-pilot-1.trx",
    });
    assert.strictEqual(projectResultEvidence(fields), "current-trx");
  });

  it("reads a PublicationRecord reason and ignores an approximation standing alone", () => {
    assert.deepStrictEqual(
      publicationFromFields({
        publication: "accepted",
        authority: "trx",
        source: "merged",
        reason: "trx-usable",
      }),
      { publication: "accepted", authority: "trx", source: "merged", reason: "trx-usable" },
    );
    assert.strictEqual(
      publicationFromFields({
        publication: "accepted",
        authority: "trx",
        source: "trx",
        reason: "row-unmodified",
      }),
      undefined,
    );
    assert.strictEqual(publicationFromFields({ publication: "accepted" }), undefined);
    assert.strictEqual(
      publicationFromFields({ publication: "accepted", reason: "namespace-unknown" }),
      undefined,
    );
  });

  it("does not let a valid acceptance reason repair an incoherent publication", () => {
    assert.strictEqual(
      publicationFromFields({
        publication: "accepted",
        authority: "trx",
        source: "trx",
        acceptanceReason: "trx-usable",
        reason: "cucumber-during-run",
      })?.publication,
      "accepted",
    );
    assert.strictEqual(
      publicationFromFields({
        publication: "accepted",
        authority: "trx",
        source: "trx",
        acceptanceReason: "cucumber-during-run",
        reason: "trx-usable",
      }),
      undefined,
    );
    assert.strictEqual(
      publicationFromFields({
        publication: "accepted",
        authority: "cucumber",
        source: "cucumber",
        acceptanceReason: "trx-usable",
      }),
      undefined,
    );
    assert.strictEqual(
      publicationFromFields({
        publication: "accepted",
        authority: "trx",
        source: "cucumber",
        acceptanceReason: "trx-usable",
      }),
      undefined,
    );
    assert.strictEqual(
      projectResultEvidence({
        publication: "accepted",
        authority: "cucumber",
        source: "trx",
        acceptanceReason: "cucumber-during-run",
      }),
      "unspecified",
    );
  });

  it("plans a restored note only for accepted TRX or merged evidence that was actually painted", () => {
    const trx = restoredEntry({ source: "trx" });
    const merged = restoredEntry({ source: "merged" });
    assert.strictEqual(planRestoredCommit(trx, "reconciliation-v1")?.source, "trx");
    assert.strictEqual(planRestoredCommit(merged, "reconciliation-v1")?.source, "merged");
    assert.strictEqual(planRestoredCommit(trx, "incompatible"), undefined);
    assert.strictEqual(planRestoredCommit(trx, "source-changed"), undefined);
    assert.strictEqual(
      planRestoredCommit(restoredEntry({ sourceReview: "modified" }), "reconciliation-v1"),
      undefined,
    );
    assert.strictEqual(
      planRestoredCommit(restoredEntry({ attribution: "matcher-v1" }), "reconciliation-v1"),
      undefined,
    );
    assert.strictEqual(
      planRestoredCommit(restoredEntry({ authority: "cucumber", source: "cucumber", acceptanceReason: "cucumber-during-run" }), "reconciliation-v1"),
      undefined,
    );
    assert.strictEqual(planRestoredCommit(restoredEntry({ publication: undefined }), "reconciliation-v1"), undefined);
    assert.strictEqual(
      planRestoredCommit(restoredEntry({ publication: "partial-live", acceptanceReason: undefined }), "reconciliation-v1"),
      undefined,
    );
    const approximate = restoredEntry({ reason: "row-unmodified" });
    assert.strictEqual(planRestoredCommit(approximate, "reconciliation-v1")?.reason, "trx-usable");
  });
});

function restoredEntry(partial: {
  source?: "trx" | "merged" | "cucumber";
  authority?: "trx" | "cucumber";
  acceptanceReason?: "trx-usable" | "cucumber-during-run";
  publication?: "accepted" | "partial-live";
  attribution?: "reconciliation-v1" | "matcher-v1" | "none";
  sourceReview?: SourceReview;
  reason?: string;
}): Parameters<typeof planRestoredCommit>[0] {
  return {
    attribution: partial.attribution ?? "reconciliation-v1",
    reconciliation: persistedReview(partial.sourceReview ?? "unchanged"),
    publication: partial.publication === undefined && !("publication" in partial) ? "accepted" : partial.publication,
    authority: partial.authority ?? "trx",
    source: partial.source ?? "trx",
    acceptanceReason: "acceptanceReason" in partial ? partial.acceptanceReason : "trx-usable",
    reason: partial.reason,
  };
}

function persistedReview(sourceReview: SourceReview): PersistedReconciliation {
  return {
    version: 1,
    evidence: "accepted-trx",
    integrity: "complete",
    scope: "known",
    canceled: false,
    sourceReview,
    residueTruncated: false,
    residueCounts: {
      notObserved: 0,
      ambiguous: 0,
      probable: 0,
      located: 0,
      insufficient: 0,
      unattributed: 0,
      unexpected: 0,
      outsideCatalog: 0,
    },
    residue: [],
  };
}
