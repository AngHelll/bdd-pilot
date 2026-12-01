import * as assert from "assert";
import { describe, it } from "node:test";
import {
  businessTheoryParams,
  parseTheoryDisplayName,
  pickleIndexFromTestName,
} from "../core/runner/theoryDisplayName";

describe("theoryDisplayName", () => {
  it("parses Reqnroll/xUnit theory display names", () => {
    const parsed = parseTheoryDisplayName(
      'Add two numbers(first: "1", second: "2", result: "3", exampleTags: [])',
    );
    assert.ok(parsed);
    assert.strictEqual(parsed!.title, "Add two numbers");
    assert.deepStrictEqual(parsed!.params, [
      { name: "first", value: "1" },
      { name: "second", value: "2" },
      { name: "result", value: "3" },
    ]);
  });

  it("parses unquoted scalars and keeps __pickleIndex for tie-break", () => {
    const parsed = parseTheoryDisplayName(
      'Paint the tile(color: "red", __pickleIndex: 11, exampleTags: [])',
    );
    assert.ok(parsed);
    assert.deepStrictEqual(parsed!.params, [
      { name: "color", value: "red" },
      { name: "__pickleIndex", value: "11" },
    ]);
  });

  it("treats __* as metadata and pickleIndex without __ as business", () => {
    const parsed = parseTheoryDisplayName(
      'Paint the tile(color: "red", __pickleIndex: 2, pickleIndex: "9", exampleTags: [])',
    );
    assert.ok(parsed);
    assert.deepStrictEqual(businessTheoryParams(parsed!.params), [
      { name: "color", value: "red" },
      { name: "pickleIndex", value: "9" },
    ]);
    assert.strictEqual(
      pickleIndexFromTestName(
        'Ns.AlphaFeature.PaintTheTile(color: "red", __pickleIndex: 2, pickleIndex: "9", exampleTags: [])',
      ),
      2,
    );
  });
});
