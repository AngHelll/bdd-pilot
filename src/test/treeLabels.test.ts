import * as assert from "assert";
import { describe, it } from "node:test";
import { formatOutcomeForTooltip } from "../core/results/outcomeFeedback";
import {
  buildDomainTooltipMarkdown,
  buildFeatureDescription,
  buildScenarioDescription,
  buildScenarioTooltipMarkdown,
  formatExampleIdentityLabel,
  formatOutlineIdentityLabel,
  formatScenarioIdentityLabel,
  formatTagDescription,
} from "../core/gherkin/treeLabels";

describe("treeLabels", () => {
  const tags = ["P1", "Level3", "functional", "WM-5874", "smoke", "regression"];

  it("count mode summarizes many tags", () => {
    assert.strictEqual(formatTagDescription(tags, "count"), "6 tags");
    assert.strictEqual(formatTagDescription(["smoke"], "count"), "@smoke");
  });

  it("compact mode truncates with +N", () => {
    assert.strictEqual(formatTagDescription(tags, "compact", 2), "@P1 @Level3 +4");
  });

  it("hidden mode returns empty", () => {
    assert.strictEqual(formatTagDescription(tags, "hidden"), "");
  });

  it("buildScenarioDescription prioritizes duration label", () => {
    assert.strictEqual(buildScenarioDescription(tags, "count", 2, "2.3 s"), "2.3 s · 6 tags");
    assert.strictEqual(buildScenarioDescription([], "count", 2), "");
  });

  it("buildFeatureDescription includes scenario count", () => {
    assert.strictEqual(
      buildFeatureDescription(19, tags, "count", 2),
      "19 scenarios · 6 tags",
    );
  });

  it("prefixes Gherkin vocabulary on Pilot labels", () => {
    assert.strictEqual(formatScenarioIdentityLabel("Login works", "en"), "Scenario: Login works");
    assert.strictEqual(formatOutlineIdentityLabel("Checkout", "en"), "Outline: Checkout");
    assert.strictEqual(formatExampleIdentityLabel("plan | monthly", "en"), "Example: plan | monthly");
    assert.strictEqual(formatScenarioIdentityLabel("Login works", "es"), "Escenario: Login works");
    assert.strictEqual(formatOutlineIdentityLabel("Checkout", "es"), "Esquema: Checkout");
    assert.strictEqual(formatExampleIdentityLabel("plan | monthly", "es"), "Ejemplo: plan | monthly");
  });

  it("tooltip includes full tag lists and localized outcome", () => {
    const md = buildScenarioTooltipMarkdown(
      {
        scenarioName: "Retrieve all internal funds",
        featureName: "Funds Management",
        fileName: "Funds.feature",
        line: 12,
        featureTags: ["Funds", "P1"],
        scenarioTags: tags,
        isOutline: false,
        outcomeLabel: formatOutcomeForTooltip("failed", "en"),
        durationMs: 1200,
      },
      "en",
    );
    assert.match(md, /Retrieve all internal funds/);
    assert.match(md, /`@WM-5874`/);
    assert.match(md, /Result: failed/);
  });

  it("tooltip shows Examples tags on the row and not as scenario tags", () => {
    const md = buildScenarioTooltipMarkdown(
      {
        scenarioName: "Tagged rows",
        featureName: "Example tags",
        fileName: "ExampleTags.feature",
        line: 7,
        featureTags: [],
        scenarioTags: [],
        isOutline: true,
        exampleRowLabel: "value=a",
        exampleTags: ["smoke"],
      },
      "en",
    );
    assert.match(md, /Example tags: `@smoke`/);
    assert.ok(!md.includes("Scenario tags"));
  });

  it("adds the unverified phrase and the stored code without moving the result lines", () => {
    const md = buildScenarioTooltipMarkdown(
      {
        scenarioName: "Pay",
        featureName: "Checkout",
        fileName: "Pay.feature",
        line: 4,
        featureTags: [],
        scenarioTags: [],
        isOutline: false,
        outcomeLabel: "unknown result",
        attributionNote: "insufficient:not-observed",
      },
      "en",
    );
    const resultAt = md.indexOf("Result: unknown result");
    const phraseAt = md.indexOf("Not verified");
    assert.ok(resultAt >= 0 && phraseAt > resultAt);
    assert.match(md, /`insufficient:not-observed`/);
  });

  it("orders identity, painted state, limitation, history, and census", () => {
    const md = buildScenarioTooltipMarkdown(
      {
        scenarioName: "Add two numbers",
        featureName: "Smoke",
        fileName: "Smoke.feature",
        line: 10,
        featureTags: [],
        scenarioTags: [],
        isOutline: true,
        exampleCount: 2,
        outcomeLabel: "passed",
        attributionNote: "insufficient:not-observed",
        historicalMarkdown: "Historical evidence\nDeclared rows: 2",
        declaredMarkdown: "1 block, 2 rows",
      },
      "en",
    );
    const nameAt = md.indexOf("**Add two numbers**");
    const resultAt = md.indexOf("Result: passed");
    const limitAt = md.indexOf("Not verified");
    const historyAt = md.indexOf("Historical evidence");
    const censusAt = md.indexOf("1 block, 2 rows");
    assert.ok(nameAt >= 0 && nameAt < resultAt && resultAt < limitAt && limitAt < historyAt && historyAt < censusAt);
    assert.doesNotMatch(md, /Last run:/);
  });

  it("keeps a Gherkin name that looks like English chrome and localizes the structure", () => {
    const md = buildScenarioTooltipMarkdown(
      {
        scenarioName: "Feature: Pay",
        featureName: "Checkout",
        fileName: "Pay.feature",
        line: 4,
        featureTags: [],
        scenarioTags: [],
        isOutline: true,
        exampleCount: 1,
        outcomeLabel: "fallido",
        showNotRun: false,
      },
      "es",
    );
    assert.match(md, /\*\*Feature: Pay\*\*/);
    assert.match(md, /Funcionalidad: Checkout/);
    assert.match(md, /Resultado: fallido/);
    assert.match(md, /Esquema del escenario/);
    assert.match(md, /1 fila de ejemplo/);
    assert.doesNotMatch(md, /Last run:/);
    assert.doesNotMatch(md, /Scenario Outline/);
    assert.doesNotMatch(md, /example row/i);
  });

  it("says not run for an executable leaf and omits that section when no result applies", () => {
    const pending = buildScenarioTooltipMarkdown(
      {
        scenarioName: "System is ready",
        featureName: "Smoke",
        fileName: "Smoke.feature",
        line: 6,
        featureTags: [],
        scenarioTags: [],
        isOutline: false,
        showNotRun: true,
      },
      "en",
    );
    assert.match(pending, /not run/);
    assert.doesNotMatch(pending, /Result:/);

    const structural = buildDomainTooltipMarkdown("General", 1, 2, undefined, "es");
    assert.match(structural, /1 feature/);
    assert.match(structural, /2 escenarios/);
    assert.doesNotMatch(structural, /sin ejecutar/);
    assert.doesNotMatch(structural, /Last run/);
  });
});
