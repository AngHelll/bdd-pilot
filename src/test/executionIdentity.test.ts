import * as assert from "assert";
import { describe, it } from "node:test";
import { createExecutionId, isExecutionId } from "../core/runner/executionIdentity";

describe("executionIdentity", () => {
  it("mints a new random id on each call", () => {
    const ids = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const id = createExecutionId();
      assert.strictEqual(isExecutionId(id), true);
      ids.add(id);
    }
    assert.strictEqual(ids.size, 200);
    assert.notStrictEqual(createExecutionId(), createExecutionId());
  });
});
