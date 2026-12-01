import * as assert from "assert";
import { describe, it } from "node:test";
import { EMPTY_GHERKIN_DISCOVER_LINE } from "../core/runner/discoverTime";

describe("empty Gherkin scope", () => {
  it("keeps the exact terminal line and does not list tests", () => {
    assert.strictEqual(
      EMPTY_GHERKIN_DISCOVER_LINE,
      "Discover: listed=- gherkin=0 · hint=empty_gherkin_scope",
    );
  });
});
