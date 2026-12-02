import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { describe, it } from "node:test";
import { parseFeature } from "../core/gherkin/parser";
import { buildScenarioTooltipMarkdown } from "../core/gherkin/treeLabels";
import {
  censusDeclaredOutline,
  escapeTooltipText,
  formatDeclaredOutlineMarkdown,
  formatDeclaredRowMarkdown,
  readDeclaredOutline,
  TOOLTIP_MAX_CHARS,
} from "../core/gherkin/theoryKnowledge";
import { groupByTag } from "../core/gherkin/groupByTag";
import { freezeCatalog } from "../core/results/frozenCatalog";
import { fingerprintRow } from "../core/results/rowIdentity";
import { outlineRowKey } from "../core/runner/runScope";
import { DomainGroup } from "../core/gherkin/model";

const ROOT = path.join(__dirname, "../..");

const SMOKE_ROW_0 = "cf51ded8421b0696906984d519b407ef7bd5971a5a9e812efdf12527b27dc9f0";
const SMOKE_ROW_1 = "094fcbb36f55f974fc9f0343d2cf036ff71b4b0934cc47bbc046492040d66897";

function outlineOf(text: string, name = "Sum") {
  const feature = parseFeature("/proj/Features/Sum.feature", text);
  const scenario = feature.scenarios.find((item) => item.name === name) ?? feature.scenarios[0];
  assert.ok(scenario);
  return { feature, scenario, outline: readDeclaredOutline(feature, scenario) };
}

describe("declared theory knowledge", () => {
  it("keeps the Smoke row fingerprints", () => {
    const sample = fs.readFileSync(path.join(ROOT, "samples/minimal-bdd/Features/Smoke.feature"), "utf8");
    const feature = parseFeature(path.join(ROOT, "samples/minimal-bdd/Features/Smoke.feature"), sample);
    const scenario = feature.scenarios.find((item) => item.name === "Add two numbers");
    assert.ok(scenario);
    const outline = readDeclaredOutline(feature, scenario);
    assert.strictEqual(outline.rows.length, 2);
    assert.strictEqual(outline.rows[0]?.fingerprint, SMOKE_ROW_0);
    assert.strictEqual(outline.rows[1]?.fingerprint, SMOKE_ROW_1);
    assert.strictEqual(outline.rows[0]?.fingerprint, fingerprintRow(scenario.examples?.[0].headers ?? [], scenario.examples?.[0].values ?? []));
    assert.strictEqual(outline.blocks.length, 1);
    assert.strictEqual(outline.incomplete, false);
    assert.strictEqual(outline.rows.every((row) => row.provenance === "declared"), true);
  });

  it("distinguishes a missing Examples table from a declared block with no rows", () => {
    const missing = outlineOf(
      ["Feature: Add", "  Scenario Outline: Sum", "    Then <a>"].join("\n"),
    );
    assert.strictEqual(missing.outline.blocks.length, 0);
    assert.strictEqual(missing.outline.rows.length, 0);
    assert.strictEqual(missing.outline.incomplete, false);
    const empty = outlineOf(
      ["Feature: Add", "  Scenario Outline: Sum", "    Then <a>", "    Examples:", "      | a |"].join("\n"),
    );
    assert.strictEqual(empty.outline.blocks.length, 1);
    assert.strictEqual(empty.outline.rows.length, 0);
    assert.strictEqual(empty.scenario.examples, undefined);
    const missingText = formatDeclaredOutlineMarkdown(missing.outline, censusDeclaredOutline(missing.outline), "en");
    const emptyText = formatDeclaredOutlineMarkdown(empty.outline, censusDeclaredOutline(empty.outline), "en");
    assert.match(missingText, /does not declare Examples/);
    assert.match(emptyText, /1 block, 0 rows/);
    assert.ok(!emptyText.includes("does not declare Examples"));
  });

  it("counts cells separately when a header is repeated", () => {
    const { outline } = outlineOf(
      [
        "Feature: Add",
        "  Scenario Outline: Sum",
        "    Then <a>",
        "    Examples:",
        "      | a | a |",
        "      | 1 | 2 |",
        "      | 1 | 1 |",
      ].join("\n"),
    );
    const census = censusDeclaredOutline(outline);
    const header = census.headers[0];
    assert.ok(header);
    assert.strictEqual(header.rowCount, 2);
    assert.strictEqual(header.cellCount, 4);
    assert.strictEqual(outline.incomplete, true);
    const text = formatDeclaredOutlineMarkdown(outline, census, "en");
    assert.match(text, /4 cells in 2 rows/);
    assert.ok(!text.includes("%"));
  });

  it("escapes adversarial Markdown in a cell", () => {
    const attack = "[open](command:workbench.action.reloadWindow)<img src=x onerror=alert(1)>**bold**";
    const escaped = escapeTooltipText(attack);
    assert.ok(!escaped.includes("]("));
    assert.ok(!/(^|[^\\])</.test(escaped));
    assert.ok(!escaped.includes("**"));
    assert.ok(escapeTooltipText("a\nb").includes(" ") && !escapeTooltipText("a\nb").includes("\n"));
    const { feature, scenario, outline } = outlineOf(
      [
        "Feature: Add",
        `  Scenario Outline: ${attack}`,
        "    Then <a>",
        "    Examples:",
        "      | a |",
        `      | ${attack} |`,
      ].join("\n"),
    );
    const census = censusDeclaredOutline(outline);
    const row = outline.rows[0];
    assert.ok(row);
    const markdown = buildScenarioTooltipMarkdown(
      {
        scenarioName: scenario.name,
        featureName: feature.name,
        fileName: "Sum.feature",
        line: row.line,
        featureTags: [],
        scenarioTags: [],
        isOutline: true,
        exampleRowLabel: row.cells.map((cell) => cell.text).join(","),
        declaredMarkdown: formatDeclaredRowMarkdown(outline, census, row, "en"),
      },
      "en",
    );
    assert.ok(!markdown.includes("](command:"));
    assert.ok(!/(^|[^\\])</.test(markdown));
    assert.ok(!markdown.includes("**bold**"));
    assert.ok(markdown.includes("open"));
  });

  it("shows a secret cell in the local tooltip and does not sanitize it", () => {
    const { outline } = outlineOf(
      [
        "Feature: Add",
        "  Scenario Outline: Sum",
        "    Then <secret>",
        "    Examples:",
        "      | secret |",
        "      | hunter2 |",
      ].join("\n"),
    );
    const text = formatDeclaredRowMarkdown(outline, censusDeclaredOutline(outline), outline.rows[0]!, "en");
    assert.ok(text.includes("hunter2"));
    assert.ok(!text.includes("REDACTED"));
  });

  it("caps a 2000-row census inside the tooltip budget", () => {
    const rows = Array.from({ length: 2000 }, (_, index) => `      | ${index} |`);
    const { outline } = outlineOf(
      ["Feature: Add", "  Scenario Outline: Sum", "    Then <a>", "    Examples:", "      | a |", ...rows].join("\n"),
    );
    const census = censusDeclaredOutline(outline);
    assert.strictEqual(census.rowCount, 2000);
    const text = formatDeclaredOutlineMarkdown(outline, census, "en");
    const tooltip = buildScenarioTooltipMarkdown(
      {
        scenarioName: "Sum",
        featureName: "Add",
        fileName: "Sum.feature",
        line: 2,
        featureTags: [],
        scenarioTags: [],
        isOutline: true,
        exampleCount: 2000,
        declaredMarkdown: text,
      },
      "en",
    );
    assert.ok(tooltip.length <= TOOLTIP_MAX_CHARS);
    assert.match(tooltip, /2000 rows/);
    assert.ok(!tooltip.includes("| 1999 |"));
  });

  it("does not put inferred rows into the frozen catalog", () => {
    const feature = parseFeature(
      "/proj/Features/Pay.feature",
      ["Feature: Pay", "  Scenario Outline: Amount", "    Then <amount>"].join("\n"),
    );
    const domains: DomainGroup[] = [{ name: "Shop", features: [feature] }];
    const leaves = freezeCatalog(domains, { generatorHint: "unverified", config: { admission: "admitted", causes: [] } }, "/proj");
    assert.strictEqual(leaves.length, 1);
    assert.strictEqual(leaves[0]?.rowIndex, undefined);
    assert.strictEqual(leaves[0]?.values, undefined);
    assert.strictEqual(leaves[0]?.scenarioName, "Amount");
  });

  it("keeps declared cells out of persisted and exported modules", () => {
    const blocked = [
      "src/core/results/executionRecord.ts",
      "src/core/results/runHistory.ts",
      "src/core/results/reconciliationPersist.ts",
      "src/core/gherkin/cliDiscoverReport.ts",
      "src/core/diagnostics/failureSnapshotFromArtifacts.ts",
    ];
    for (const relative of blocked) {
      const source = fs.readFileSync(path.join(ROOT, relative), "utf8");
      assert.ok(!source.includes("theoryKnowledge"), relative);
      assert.ok(!source.includes("formatDeclaredOutlineMarkdown"), relative);
    }
    const knowledge = fs.readFileSync(path.join(ROOT, "src/core/gherkin/theoryKnowledge.ts"), "utf8");
    assert.ok(!knowledge.includes("sanitizer"));
    assert.ok(!knowledge.includes("sanitize("));
    const provider = fs.readFileSync(path.join(ROOT, "src/providers/testTreeProvider.ts"), "utf8");
    assert.ok(provider.includes("tooltip.isTrusted = false"));
    assert.strictEqual(
      provider.split("isTrusted = true").length - 1,
      1,
      "only the authored empty-guide tooltip is trusted",
    );
  });

  it("keeps block titles, separate headers, empty cells, and identical rows", () => {
    const { feature, scenario, outline } = outlineOf(
      [
        "Feature: Add",
        "  Scenario Outline: Sum",
        "    Then <a> <b>",
        "    Examples: alpha",
        "      | a | note |",
        "      | 1 | |",
        "      | 1 | |",
        "    Examples: beta",
        "      | a |",
        "      | 9 | extra |",
      ].join("\n"),
    );
    assert.strictEqual(outline.blocks.length, 2);
    assert.deepStrictEqual(outline.blocks.map((block) => block.title), ["alpha", "beta"]);
    assert.deepStrictEqual(outline.rows.map((row) => row.rowIndex), [0, 1, 2]);
    const census = censusDeclaredOutline(outline);
    assert.strictEqual(census.headersDifferAcrossBlocks, true);
    const note = census.headers.find((header) => header.header === "note");
    assert.ok(note);
    assert.strictEqual(note.rowCount, 2);
    assert.strictEqual(note.declaredEmptyCount, 2);
    assert.strictEqual(note.cellCount, 2);
    const beta = outline.rows[2];
    assert.ok(beta);
    assert.strictEqual(beta.cells.find((cell) => cell.header === "note"), undefined);
    assert.strictEqual(beta.fingerprint, fingerprintRow(["a"], ["9"]));
    assert.strictEqual(census.duplicateGroups.length, 1);
    assert.deepStrictEqual(census.duplicateGroups[0]?.rowIndexes, [0, 1]);
    const text = formatDeclaredOutlineMarkdown(outline, census, "en");
    assert.ok(!/redundan/i.test(text));
    assert.strictEqual(outline.rows[0]?.key, outlineRowKey(feature, scenario, 0));
    assert.ok(!outline.rows[0]?.key.includes("block"));
  });

  it("does not turn a parameterised scenario into an outline", () => {
    const feature = parseFeature(
      "/proj/Features/Pay.feature",
      ["Feature: Pay", "  @slow", "  Scenario: Amount", "    Then <amount>"].join("\n"),
    );
    const scenario = feature.scenarios[0];
    assert.ok(scenario);
    assert.strictEqual(scenario.isOutline, false);
    assert.strictEqual(scenario.examples, undefined);
    const outline = readDeclaredOutline(feature, scenario);
    assert.strictEqual(outline.blocks.length, 0);
    assert.deepStrictEqual(outline.parameters, ["amount"]);
    const text = formatDeclaredOutlineMarkdown(outline, censusDeclaredOutline(outline), "es");
    assert.match(text, /no declara filas de Examples/);
    assert.match(text, /amount/);
  });

  it("keeps an example tag off the scenario tag groups", () => {
    const feature = parseFeature(
      "/proj/Features/Tags.feature",
      [
        "Feature: Tags",
        "  Scenario Outline: Sum",
        "    Then <a>",
        "    @slow",
        "    Examples:",
        "      | a |",
        "      | 1 |",
      ].join("\n"),
    );
    const scenario = feature.scenarios[0];
    assert.ok(scenario);
    const outline = readDeclaredOutline(feature, scenario);
    assert.deepStrictEqual(censusDeclaredOutline(outline).exampleTags, ["slow"]);
    const groups = groupByTag([{ name: "Shop", features: [feature] }]);
    assert.strictEqual(groups.some((group) => group.tag === "slow"), false);
  });

  it("has no production caller of the removed list-tests acquisition", () => {
    const banned = [
      "enrichFeaturesWithTheoryTests",
      "listDotnetTests",
      "scenarioNeedsTheoryDiscovery",
      "theoryDiscoveryKey",
      "activateEnrichDelayMs",
      "DISCOVER_LIST_TIMEOUT_MS",
    ];
    const roots = [path.join(ROOT, "src"), path.join(ROOT, "scripts")];
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "test") {
            continue;
          }
          walk(full);
          continue;
        }
        if (/\.(ts|js)$/.test(entry.name)) {
          files.push(full);
        }
      }
    };
    for (const root of roots) {
      walk(root);
    }
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      for (const token of banned) {
        assert.ok(!source.includes(token), `${path.relative(ROOT, file)} still mentions ${token}`);
      }
    }
  });
});
