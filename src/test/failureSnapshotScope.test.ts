import * as assert from "assert";
import { describe, it } from "node:test";
import { selectStoredFailureSnapshot } from "../core/diagnostics/failureSnapshotScope";

describe("failureSnapshotScope", () => {
  it("does not present or replace another project's stored failure", () => {
    const stored = { projectKey: "bbbbbbbbbbbbbbbb/B.csproj", id: "stored" };
    const foreign = selectStoredFailureSnapshot(stored, "aaaaaaaaaaaaaaaa/A.csproj");
    assert.strictEqual(foreign.present, undefined);
    assert.strictEqual(foreign.mayReplaceStored, false);

    const same = selectStoredFailureSnapshot(stored, stored.projectKey);
    assert.strictEqual(same.present, stored);
    assert.strictEqual(same.mayReplaceStored, false);

    const empty = selectStoredFailureSnapshot(undefined, "aaaaaaaaaaaaaaaa/A.csproj");
    assert.strictEqual(empty.present, undefined);
    assert.strictEqual(empty.mayReplaceStored, true);

    const unresolved = selectStoredFailureSnapshot(stored, undefined);
    assert.strictEqual(unresolved.present, stored);
    assert.strictEqual(unresolved.mayReplaceStored, false);

    const unscoped = selectStoredFailureSnapshot({ projectKey: undefined, id: "old" }, "aaaaaaaaaaaaaaaa/A.csproj");
    assert.strictEqual(unscoped.present, undefined);
    assert.strictEqual(unscoped.mayReplaceStored, false);
  });
});
