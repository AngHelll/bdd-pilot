import * as assert from "assert";
import { describe, it } from "node:test";
import { DISCOVER_LIST_TIMEOUT_MS, EMPTY_GHERKIN_DISCOVER_LINE } from "../core/runner/discoverTime";
import { buildListTestsArgs } from "../core/runner/listTests";

describe("empty Gherkin scope", () => {
  it("keeps the exact terminal line and does not list tests", () => {
    assert.strictEqual(
      EMPTY_GHERKIN_DISCOVER_LINE,
      "Discover: listed=- gherkin=0 · hint=empty_gherkin_scope",
    );
  });
});

describe("buildListTestsArgs", () => {
  const base = { dotnetPath: "dotnet", projectDir: "/tmp" };

  it("lists without a run filter", () => {
    const args = buildListTestsArgs({
      ...base,
      testTarget: "Alpha.Tests.csproj",
    });
    assert.deepStrictEqual(args, ["test", "Alpha.Tests.csproj", "--list-tests", "--nologo"]);
    assert.ok(!args.includes("--filter"));
  });
});

describe("DISCOVER_LIST_TIMEOUT_MS", () => {
  it("budgets list-tests at 15s", () => {
    assert.strictEqual(DISCOVER_LIST_TIMEOUT_MS, 15_000);
  });
});
