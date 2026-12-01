import * as assert from "assert";
import { describe, it } from "node:test";
import { buildExampleLabel, extractTags, parseFeature, parseTableRow } from "../core/gherkin/parser";
import { effectiveScenarioTags } from "../core/gherkin/tags";

describe("gherkin parser", () => {
  it("parses feature name, feature tags and scenarios", () => {
    const content = [
      "@Login @Authentication @P0 @critical",
      "Feature: Login",
      "  As a client I want to authenticate",
      "",
      "  @P0 @Level3 @functional @WM-6047",
      "  Scenario: Successfully authenticate and receive valid token",
      "    Given Generate EP token",
      "    Then I should receive a valid access token",
      "",
      "  @P1 @Level2",
      "  Scenario Outline: Reject invalid credentials",
      "    When I login with <user>",
      "    Examples:",
      "      | user |",
      "      | bad  |",
    ].join("\n");

    const feature = parseFeature("/x/Features/Security/Login.feature", content);

    assert.strictEqual(feature.name, "Login");
    assert.deepStrictEqual(feature.tags, ["Login", "Authentication", "P0", "critical"]);
    assert.strictEqual(feature.scenarios.length, 2);

    assert.strictEqual(feature.scenarios[0].name, "Successfully authenticate and receive valid token");
    assert.deepStrictEqual(feature.scenarios[0].tags, ["P0", "Level3", "functional", "WM-6047"]);
    assert.strictEqual(feature.scenarios[0].isOutline, false);

    assert.strictEqual(feature.scenarios[1].isOutline, true);
    assert.deepStrictEqual(feature.scenarios[1].tags, ["P1", "Level2"]);
    assert.strictEqual(feature.scenarios[1].examples?.length, 1);
    assert.strictEqual(feature.scenarios[1].examples?.[0].label, "user=bad");
    assert.strictEqual(feature.scenarios[1].examples?.[0].line, 15);
  });

  it("parses multi-column Examples rows", () => {
    const content = [
      "Feature: Trading Buying Power",
      "  Scenario Outline: Reject invalid GUID values in path parameters",
      "    When I use <parameter> with <value>",
      "    Examples:",
      "      | parameter   | value        | expected_message |",
      "      | contract_id | invalid-guid | Guid contractId  |",
      "      | account_id  | 3            | Guid accountId   |",
    ].join("\n");

    const feature = parseFeature("/x/BuyingPower.feature", content);
    const outline = feature.scenarios[0];
    assert.strictEqual(outline.examples?.length, 2);
    assert.strictEqual(outline.examples?.[0].label, "parameter=contract_id, value=invalid-guid +1");
    assert.strictEqual(outline.examples?.[0].line, 6);
    assert.deepStrictEqual(outline.examples?.[1].values, ["account_id", "3", "Guid accountId"]);
    assert.strictEqual(outline.examples?.[1].line, 7);
  });

  it("ignores comments and does not leak tags across blocks", () => {
    const content = [
      "# a comment",
      "@FeatureTag",
      "Feature: Sample",
      "  Background:",
      "    Given a precondition",
      "  Scenario: First",
      "    Then ok",
    ].join("\n");
    const feature = parseFeature("/x/Sample.feature", content);
    assert.deepStrictEqual(feature.tags, ["FeatureTag"]);
    assert.strictEqual(feature.scenarios.length, 1);
    assert.deepStrictEqual(feature.scenarios[0].tags, []);
  });

  it("falls back to file base name when Feature line is missing", () => {
    const feature = parseFeature("/x/NoHeader.feature", "Scenario: only\n  Then ok");
    assert.strictEqual(feature.name, "NoHeader");
  });

  it("extractTags strips '@' and whitespace", () => {
    assert.deepStrictEqual(extractTags("  @a   @b-c @d_e "), ["a", "b-c", "d_e"]);
  });

  it("effectiveScenarioTags merges feature and scenario tags", () => {
    const feature = parseFeature("/x/F.feature", "@Smoke @P1\nFeature: F\n@P1\nScenario: S\n  Then ok");
    const scenario = feature.scenarios[0];
    assert.deepStrictEqual(effectiveScenarioTags(feature, scenario), ["Smoke", "P1"]);
  });

  it("reads Examples rows and ignores a step DataTable", () => {
    const content = [
      "Feature: Table boundaries",
      "  Scenario Outline: Read items",
      "    When I query with:",
      "      | key  | value  |",
      "      | kind | <kind> |",
      "    Then the query succeeds",
      "    Examples:",
      "      | kind |",
      "      | a    |",
      "      | b    |",
    ].join("\n");

    const outline = parseFeature("/x/Tables.feature", content).scenarios[0];
    assert.strictEqual(outline.examples?.length, 2);
    assert.deepStrictEqual(
      outline.examples?.map((row) => row.values[0]),
      ["a", "b"],
    );
    assert.deepStrictEqual(
      outline.examples?.map((row) => row.line),
      [9, 10],
    );
    assert.deepStrictEqual(
      outline.examples?.map((row) => row.rowIndex),
      [0, 1],
    );
  });

  it("keeps rows from every Examples block", () => {
    const content = [
      "Feature: Blocks",
      "  Scenario Outline: Twice",
      "    When <k>",
      "    Examples:",
      "      | k |",
      "      | a |",
      "    Examples:",
      "      | k |",
      "      | b |",
    ].join("\n");

    const rows = parseFeature("/x/Blocks.feature", content).scenarios[0].examples ?? [];
    assert.deepStrictEqual(
      rows.map((row) => row.values[0]),
      ["a", "b"],
    );
    assert.deepStrictEqual(
      rows.map((row) => row.rowIndex),
      [0, 1],
    );
    assert.deepStrictEqual(
      rows.map((row) => row.line),
      [6, 9],
    );
  });

  it("ignores tables on several steps before Examples", () => {
    const content = [
      "Feature: Steps",
      "  Scenario Outline: Two tables",
      "    When first:",
      "      | a | b |",
      "      | 1 | 2 |",
      "    And second:",
      "      | c |",
      "      | 3 |",
      "    Examples:",
      "      | kind |",
      "      | only |",
    ].join("\n");

    const rows = parseFeature("/x/Steps.feature", content).scenarios[0].examples ?? [];
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].values[0], "only");
    assert.strictEqual(rows[0].line, 11);
  });

  it("ignores pipes inside a DocString", () => {
    const content = [
      "Feature: Doc",
      "  Scenario Outline: Quoted",
      "    When body:",
      '      """',
      "      | not | a | row |",
      '      """',
      "    Examples:",
      "      | kind |",
      "      | real |",
    ].join("\n");

    const rows = parseFeature("/x/Doc.feature", content).scenarios[0].examples ?? [];
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].values[0], "real");
    assert.strictEqual(rows[0].line, 9);
  });

  it("does not invent rows for an empty or header-only Examples", () => {
    const empty = parseFeature(
      "/x/Empty.feature",
      ["Feature: Empty", "  Scenario Outline: None", "    When go", "    Examples:", "  Scenario: After", "    Then ok"].join(
        "\n",
      ),
    );
    assert.strictEqual(empty.scenarios[0].examples, undefined);
    assert.strictEqual(empty.scenarios[1].name, "After");

    const headerOnly = parseFeature(
      "/x/Header.feature",
      ["Feature: Header", "  Scenario Outline: Just header", "    When go", "    Examples:", "      | kind |", "    Then still here"].join(
        "\n",
      ),
    );
    assert.strictEqual(headerOnly.scenarios[0].examples, undefined);
    assert.strictEqual(headerOnly.scenarios.length, 1);
  });

  it("keeps Examples tags on that block and off the next scenario", () => {
    const content = [
      "Feature: Example tags",
      "  Scenario Outline: Tagged rows",
      "    Given value <value>",
      "    @smoke",
      "    Examples:",
      "      | value |",
      "      | a     |",
      "    Examples:",
      "      | value |",
      "      | b     |",
      "    @other",
      "    Examples:",
      "      | value |",
      "      | c     |",
      "  @owned",
      "  Scenario: Unrelated",
      "    Given something else",
    ].join("\n");

    const feature = parseFeature("/x/ExampleTags.feature", content);
    const outline = feature.scenarios[0];
    const unrelated = feature.scenarios[1];
    const rows = outline.examples ?? [];

    assert.deepStrictEqual(outline.tags, []);
    assert.deepStrictEqual(rows.map((row) => row.tags), [["smoke"], [], ["other"]]);
    assert.deepStrictEqual(unrelated.tags, ["owned"]);
    assert.ok(!effectiveScenarioTags(feature, outline).includes("smoke"));
    assert.ok(!effectiveScenarioTags(feature, unrelated).includes("smoke"));
    assert.deepStrictEqual(
      outline.exampleBlocks?.map((block) => block.index),
      [0, 1, 2],
    );
    assert.deepStrictEqual(rows.map((row) => row.blockIndex), [0, 1, 2]);
    assert.deepStrictEqual(rows.map((row) => row.declaredCellCount), [1, 1, 1]);
  });

  it("keeps a declared Examples block that has no data rows", () => {
    const feature = parseFeature(
      "/x/EmptyBlock.feature",
      ["Feature: Empty", "  Scenario Outline: Sum", "    Then <a>", "    Examples: none yet", "  Scenario: After"].join(
        "\n",
      ),
    );
    const outline = feature.scenarios[0];
    assert.strictEqual(outline.examples, undefined);
    assert.strictEqual(outline.exampleBlocks?.length, 1);
    assert.strictEqual(outline.exampleBlocks?.[0].title, "none yet");
    assert.deepStrictEqual(outline.exampleBlocks?.[0].headers, []);
  });

  it("records padding, dropped cells, duplicate headers, and escaped pipes", () => {
    const feature = parseFeature(
      "/x/Losses.feature",
      [
        "Feature: Losses",
        "  @slow",
        "  Rule: ignored",
        "    Scenario Outline: Sum",
        "      Then <a>",
        "      Examples:",
        "        | a | a |",
        "        | 1 | 2 | extra |",
        "        | 3 |",
        "        | a\\|b | c |",
      ].join("\n"),
    );
    const outline = feature.scenarios[0];
    assert.strictEqual(feature.ruleTagsUnsupported, true);
    assert.strictEqual(outline.tags.length, 0);
    assert.deepStrictEqual(outline.examples?.[0].values, ["1", "2"]);
    assert.strictEqual(outline.examples?.[0].declaredCellCount, 3);
    assert.deepStrictEqual(outline.examples?.[1].values, ["3", ""]);
    assert.strictEqual(outline.examples?.[1].declaredCellCount, 1);
    assert.deepStrictEqual(outline.examples?.[2].values, ["a\\", "b"]);
    const kinds = (outline.parseLosses ?? []).map((loss) => loss.kind);
    assert.ok(kinds.includes("duplicate-header"));
    assert.ok(kinds.includes("extra-cells-dropped"));
    assert.ok(kinds.includes("cells-padded"));
    assert.ok(kinds.includes("escape-not-decoded"));
  });
});

describe("parseTableRow", () => {
  it("splits pipe-delimited rows", () => {
    assert.deepStrictEqual(parseTableRow("| a | b |"), ["a", "b"]);
  });
});

describe("buildExampleLabel", () => {
  it("formats one and two column labels", () => {
    assert.strictEqual(buildExampleLabel(["user"], ["bad"]), "user=bad");
    assert.strictEqual(
      buildExampleLabel(["a", "b"], ["1", "2"]),
      "a=1, b=2",
    );
  });
});
