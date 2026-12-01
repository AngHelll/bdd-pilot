import * as assert from "assert";
import { describe, it } from "node:test";
import { computeRollup, formatRollupDescription, rollupSeverity } from "../core/gherkin/outcomeRollup";
import { FeatureInfo, ScenarioInfo } from "../core/gherkin/model";
import {
  findOutlineExampleMatch,
  findOutlineExampleMatchInFeature,
  matchesOutlineExample,
  matchesOutlineExampleRow,
  matchesOutlineExampleTheory,
  matchesScenario,
  matchesScenarioInFeature,
} from "../core/results/scenarioMatch";

describe("outcomeRollup", () => {
  it("aggregates child outcomes", () => {
    const rollup = computeRollup(["passed", "failed", "passed"]);
    assert.strictEqual(rollup.passed, 2);
    assert.strictEqual(rollup.failed, 1);
    assert.strictEqual(rollup.withResults, 3);
    assert.strictEqual(formatRollupDescription(rollup), "1 failed · 2 passed");
    assert.strictEqual(rollupSeverity(rollup), "failed");
  });

  it("counts unknown as withResults without affecting pass/fail counts", () => {
    const rollup = computeRollup(["unknown", "passed"]);
    assert.strictEqual(rollup.withResults, 2);
    assert.strictEqual(rollup.passed, 1);
    assert.strictEqual(rollup.failed, 0);
    assert.strictEqual(rollup.unknown, 1);
    assert.strictEqual(rollupSeverity(rollup), "unverified");
  });
});

describe("scenarioMatch outline", () => {
  const example = {
    rowIndex: 0,
    line: 38,
    headers: ["parameter", "value"],
    values: ["contract_id", "invalid-guid"],
    label: "parameter=contract_id, value=invalid-guid",
  };

  it("matches theory test names containing example values", () => {
    const testName =
      "TradingBuyingPowerFeature.RejectInvalidGUIDValuesInPathParameters(contract_id, invalid-guid, Guid contractId)";
    assert.ok(matchesOutlineExample(testName, example));
    assert.ok(
      findOutlineExampleMatch(testName, "Reject invalid GUID values in path parameters", [example]),
    );
  });
});

describe("scenarioMatch FQN-first", () => {
  const orders: FeatureInfo = {
    name: "Orders",
    filePath: "/proj/Orders.feature",
    tags: [],
    scenarios: [],
  };
  const reports: FeatureInfo = {
    name: "Reports",
    filePath: "/proj/Reports.feature",
    tags: [],
    scenarios: [],
  };
  const placeOrder: ScenarioInfo = {
    name: "Place order",
    tags: [],
    line: 5,
    isOutline: false,
  };
  const placeOrderBatch: ScenarioInfo = {
    name: "Place order batch",
    tags: [],
    line: 12,
    isOutline: false,
  };

  it("matches same-title scenarios only on the feature class FQN", () => {
    assert.ok(matchesScenarioInFeature("OrdersFeature.PlaceOrder", orders, placeOrder));
    assert.ok(!matchesScenarioInFeature("OrdersFeature.PlaceOrder", reports, placeOrder));
    assert.ok(matchesScenarioInFeature("ReportsFeature.PlaceOrder", reports, placeOrder));
  });

  it("does not attribute prefix siblings via FQN", () => {
    assert.ok(matchesScenarioInFeature("OrdersFeature.PlaceOrder", orders, placeOrder));
    assert.ok(!matchesScenarioInFeature("OrdersFeature.PlaceOrder", orders, placeOrderBatch));
    assert.ok(
      matchesScenarioInFeature("OrdersFeature.PlaceOrderBatch", orders, placeOrderBatch),
    );
    // Legacy includes still collides — documenting why FQN path matters:
    assert.ok(matchesScenario("OrdersFeature.PlaceOrderBatch", "Place order"));
  });

  it("falls back to includes when feature class token is absent", () => {
    assert.ok(
      matchesScenarioInFeature(
        "TotallyUnrelated.LoginUserWithValidCredentials",
        orders,
        { name: "Login user with valid credentials", tags: [], line: 1, isOutline: false },
      ),
    );
  });
});

describe("scenarioMatch Theory outline", () => {
  const feature: FeatureInfo = {
    name: "Calculator",
    filePath: "/proj/Calculator.feature",
    tags: [],
    scenarios: [],
  };
  const scenario: ScenarioInfo = {
    name: "Add two numbers",
    tags: [],
    line: 4,
    isOutline: true,
  };
  const row0 = {
    rowIndex: 0,
    line: 10,
    headers: ["first", "second", "result"],
    values: ["1", "2", "3"],
    label: "first=1, second=2, result=3",
  };
  const row1 = {
    rowIndex: 1,
    line: 11,
    headers: ["first", "second", "result"],
    values: ["4", "5", "9"],
    label: "first=4, second=5, result=9",
  };

  it("matches Outline row via Theory named params", () => {
    const testName =
      'Ns.CalculatorFeature.AddTwoNumbers(first: "1", second: "2", result: "3", exampleTags: [])';
    assert.strictEqual(matchesOutlineExampleTheory(testName, row0), true);
    assert.strictEqual(matchesOutlineExampleTheory(testName, row1), false);
    const match = findOutlineExampleMatchInFeature(testName, feature, scenario, [row0, row1]);
    assert.ok(match);
    assert.strictEqual(match!.rowIndex, 0);
  });

  it("falls back to cell substring when Theory parse fails", () => {
    const testName = "CalculatorFeature.AddTwoNumbers(1, 2, 3)";
    assert.strictEqual(matchesOutlineExampleTheory(testName, row0), undefined);
    assert.ok(matchesOutlineExample(testName, row0));
  });

  it("rejects wrong Theory params even when the Examples array has length 1", () => {
    const wrongRowOnly = [row1];
    const testName =
      'Ns.CalculatorFeature.AddTwoNumbers(first: "1", second: "2", result: "3", exampleTags: [])';
    assert.strictEqual(matchesOutlineExampleRow(testName, row1), false);
    assert.strictEqual(
      findOutlineExampleMatchInFeature(testName, feature, scenario, wrongRowOnly),
      undefined,
    );
  });

  it("does not let a 1-based pickle index accept a row the cells rejected", () => {
    const observed =
      'Add two numbers(first: "1", second: "2", result: "3", __pickleIndex: "1", exampleTags: [])';
    assert.strictEqual(matchesOutlineExampleRow(observed, row0), true);
    assert.strictEqual(matchesOutlineExampleRow(observed, row1), false);
    assert.strictEqual(
      findOutlineExampleMatchInFeature(observed, feature, scenario, [row1])?.rowIndex,
      undefined,
    );
    assert.strictEqual(
      findOutlineExampleMatchInFeature(observed, feature, scenario, [row0, row1])?.rowIndex,
      0,
    );
  });

  it("matches color rows 1:1 ignoring runner metadata params", () => {
    const colorRows = ["red", "blue", "green"].map((color, rowIndex) => ({
      rowIndex,
      line: 10 + rowIndex,
      headers: ["color"],
      values: [color],
      label: `color=${color}`,
    }));
    const mid =
      'Ns.AlphaFeature.PaintTheTile(color: "blue", __pickleIndex: 1, exampleTags: [])';
    assert.ok(matchesOutlineExampleRow(mid, colorRows[1]));
    assert.ok(!matchesOutlineExampleRow(mid, colorRows[0]));
    assert.ok(!matchesOutlineExampleRow(mid, colorRows[2]));
  });

  it("matches a Gherkin pickleIndex column as business, not runner metadata", () => {
    const rows = [
      {
        rowIndex: 0,
        line: 10,
        headers: ["pickleIndex"],
        values: ["8"],
        label: "pickleIndex=8",
      },
      {
        rowIndex: 1,
        line: 11,
        headers: ["pickleIndex"],
        values: ["9"],
        label: "pickleIndex=9",
      },
    ];
    const testName = 'Ns.AlphaFeature.LookupRow(pickleIndex: "9", exampleTags: [])';
    assert.ok(matchesOutlineExampleRow(testName, rows[1]));
    assert.ok(!matchesOutlineExampleRow(testName, rows[0]));
  });

  it("does not let a Theory row match every Outline leaf via length-1 short-circuit", () => {
    const incomeRows = [
      {
        rowIndex: 0,
        line: 20,
        headers: ["income"],
        values: ["25000"],
        label: "income=25000",
      },
      {
        rowIndex: 1,
        line: 21,
        headers: ["income"],
        values: ["50000"],
        label: "income=50000",
      },
      {
        rowIndex: 2,
        line: 22,
        headers: ["income"],
        values: ["100000"],
        label: "income=100000",
      },
    ];
    const taxFeature: FeatureInfo = {
      name: "Ppr Questionnaire",
      filePath: "/x/Ppr.feature",
      tags: [],
      scenarios: [],
    };
    const taxScenario: ScenarioInfo = {
      name: "Validate tax benefits calculation across different income levels",
      tags: [],
      line: 99,
      isOutline: true,
    };
    const mid =
      'Ns.PprQuestionnaireFeature.ValidateTaxBenefitsCalculationAcrossDifferentIncomeLevels(income: "50000", __pickleIndex: "7", exampleTags: [])';
    assert.ok(matchesOutlineExampleRow(mid, incomeRows[1]));
    assert.ok(!matchesOutlineExampleRow(mid, incomeRows[0]));
    assert.ok(!matchesOutlineExampleRow(mid, incomeRows[2]));
    // Apply path historically passed [singleExample] — must still discriminate:
    assert.ok(
      findOutlineExampleMatchInFeature(mid, taxFeature, taxScenario, [incomeRows[1]]),
    );
    assert.strictEqual(
      findOutlineExampleMatchInFeature(mid, taxFeature, taxScenario, [incomeRows[0]]),
      undefined,
    );
  });
});
