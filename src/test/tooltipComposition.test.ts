import * as assert from "assert";
import { describe, it } from "node:test";
import { buildScenarioTooltipMarkdown } from "../core/gherkin/treeLabels";
import { escapeTooltipText, TOOLTIP_MAX_CHARS } from "../core/gherkin/theoryKnowledge";
import { composeTooltip, shrinkLine } from "../core/gherkin/tooltipComposition";

const notice = "Some detail was omitted to fit this tooltip.";

describe("tooltip composition", () => {
  it("keeps a markdown line break inside one section", () => {
    const text = composeTooltip(
      [{ id: "limitation", lines: ["Incomplete table.", "Row 2 was not stored."], protectedLines: 1 }],
      notice,
    );
    assert.ok(text.includes("Incomplete table.  \nRow 2 was not stored."));
    assert.ok(text.length <= TOOLTIP_MAX_CHARS);
  });

  it("drops an empty section and does not leave a bare separator", () => {
    const text = composeTooltip(
      [
        { id: "identity", lines: ["**Pay**"], protectedLines: 1 },
        { id: "painted", lines: ["   "], protectedLines: 1 },
        { id: "history", lines: [] },
      ],
      notice,
    );
    assert.strictEqual(text, "**Pay**");
    assert.ok(!text.includes(notice));
  });

  it("drops the census before the history and keeps the painted state", () => {
    const census = "c".repeat(3000);
    const history = "Historical evidence";
    const text = composeTooltip(
      [
        { id: "identity", lines: ["**Pay**"], protectedLines: 1 },
        { id: "painted", lines: ["Result: failed"], protectedLines: 1 },
        { id: "limitation", lines: ["Incomplete table."], protectedLines: 1 },
        { id: "history", lines: [history] },
        { id: "declared", lines: [census] },
      ],
      notice,
      400,
    );
    assert.ok(text.includes("Result: failed"));
    assert.ok(text.includes("Incomplete table."));
    assert.ok(text.includes(history));
    assert.ok(!text.includes(census));
    assert.ok(text.includes(notice));
    assert.ok(text.length <= 400);
  });

  it("drops history after the census and still keeps an incomplete-table warning", () => {
    const text = composeTooltip(
      [
        { id: "identity", lines: ["**Pay**"], protectedLines: 1 },
        { id: "painted", lines: ["Result: failed"], protectedLines: 1 },
        { id: "limitation", lines: ["Incomplete table.", "x".repeat(200)], protectedLines: 1 },
        { id: "history", lines: ["h".repeat(200)] },
        { id: "declared", lines: ["c".repeat(200)] },
      ],
      notice,
      120,
    );
    assert.ok(text.includes("Result: failed"));
    assert.ok(text.includes("Incomplete table."));
    assert.ok(!text.includes("h".repeat(50)));
    assert.ok(!text.includes("c".repeat(50)));
    assert.ok(text.length <= 120);
  });

  it("keeps a painted state when the identity alone exceeds the budget", () => {
    const text = composeTooltip(
      [
        { id: "identity", lines: [`**${"N".repeat(5000)}**`], protectedLines: 1 },
        { id: "painted", lines: ["Result: passed"], protectedLines: 1 },
      ],
      notice,
      200,
    );
    assert.ok(text.includes("Result: passed"));
    assert.ok(text.startsWith("**"));
    assert.ok(text.includes(notice));
    assert.ok(text.length <= 200);
    assert.strictEqual(countTicks(text) % 2, 0);
  });

  it("stays inside 3500 characters for an adversarial identity, diagnosis, history, and census", () => {
    const attack = "`*[\n]\\".repeat(800);
    const text = buildScenarioTooltipMarkdown(
      {
        scenarioName: attack,
        featureName: attack,
        fileName: attack,
        line: 1,
        featureTags: [attack],
        scenarioTags: [],
        isOutline: true,
        exampleCount: 2,
        outcomeLabel: "failed",
        errorSnippet: attack,
        attributionNote: attack,
        incompleteTable: true,
        historicalMarkdown: "H".repeat(4000),
        declaredMarkdown: "C".repeat(4000),
        rowCellsMarkdown: `first = ${escapeTooltipText(attack)}`,
      },
      "en",
    );
    assert.ok(text.length <= TOOLTIP_MAX_CHARS);
    assert.ok(text.includes("Result: failed"));
    assert.ok(text.includes("Incomplete table."));
    assert.ok(text.includes("Some detail was omitted"));
    assert.ok(!text.includes("](command:"));
    assert.strictEqual(countTicks(text) % 2, 0);
    assert.ok(!text.endsWith("\\"));
  });

  it("closes a code span when a line must be shortened", () => {
    const line = "File: `name` and `" + "x".repeat(50);
    const cut = shrinkLine(line, 20);
    assert.ok(cut.length <= 20);
    assert.strictEqual(countTicks(cut) % 2, 0);
  });

  it("formats a sample-sized tooltip quickly, outside the Extension Host", () => {
    const started = performance.now();
    for (let index = 0; index < 100; index++) {
      buildScenarioTooltipMarkdown(
        {
          scenarioName: "Add two numbers",
          featureName: "Smoke",
          fileName: "Smoke.feature",
          line: 10,
          featureTags: ["bdd-pilot-smoke"],
          scenarioTags: [],
          isOutline: true,
          exampleCount: 2,
          outcomeLabel: "passed",
          historicalMarkdown: "Historical evidence\nDeclared rows: 2",
          declaredMarkdown: "1 block, 2 rows\nfirst, 2 times",
        },
        "en",
      );
    }
    const elapsed = performance.now() - started;
    console.log(`tooltip-compose sample100Ms=${elapsed.toFixed(2)}`);
    assert.ok(elapsed < 100);
  });
});

function countTicks(value: string): number {
  let count = 0;
  for (let index = 0; index < value.length; index++) {
    if (value[index] === "\\") {
      index++;
      continue;
    }
    if (value[index] === "`") {
      count++;
    }
  }
  return count;
}
