import * as assert from "assert";
import { describe, it } from "node:test";
import { DomainGroup } from "../core/gherkin/model";
import { OutcomeStore } from "../providers/outcomeStore";
import {
  applyScopedTrxResults,
  computeTreeMappingStats,
  listUnmappedScopedLeaves,
} from "../core/results/trxTreeMapping";
import {
  planHonestyOutput,
  selectUnmappedForOutput,
  truncateMappingLabel,
} from "../core/results/mappingReportFormat";
import { outlineRowKey, scenarioKey } from "../core/runner/runScope";
import { UnifiedSummary } from "../core/results/resultLoader";

const domains: DomainGroup[] = [
  {
    name: "General",
    features: [
      {
        name: "Sample",
        filePath: "/x/Sample.feature",
        tags: [],
        scenarios: [
          { name: "One", tags: [], line: 2, isOutline: false },
          { name: "Two", tags: [], line: 5, isOutline: false },
          {
            name: "Many",
            tags: [],
            line: 8,
            isOutline: true,
            examples: [
              { rowIndex: 0, line: 10, headers: ["x"], values: ["a"], label: "x=a" },
              { rowIndex: 1, line: 11, headers: ["x"], values: ["b"], label: "x=b" },
            ],
          },
        ],
      },
    ],
  },
];

const feature = domains[0].features[0];

describe("trxTreeMapping", () => {
  it("marks scoped leaves not_in_trx and returns mapping stats", () => {
    const store = new OutcomeStore();
    const scenario = feature.scenarios[0];
    const summary: UnifiedSummary = {
      source: "trx",
      passed: 1,
      failed: 0,
      skipped: 0,
      total: 1,
      results: [
        {
          testName: "SampleFeature.One",
          outcome: "passed",
          durationMs: 10,
        },
      ],
    };

    const stats = applyScopedTrxResults(
      store,
      domains,
      summary,
      [{ kind: "feature", feature }],
    );

    assert.ok(stats);
    assert.strictEqual(stats!.inScope, 4);
    assert.strictEqual(stats!.mapped, 1);
    assert.strictEqual(stats!.unmapped, 3);
    assert.strictEqual(stats!.unmappedLeaves.length, 3);
    assert.deepStrictEqual(
      stats!.unmappedLeaves.map((l) => l.label),
      ["Sample · Two", "Sample · Many · x=a", "Sample · Many · x=b"],
    );
    assert.strictEqual(store.get(scenarioKey(feature, scenario)), "passed");
    assert.strictEqual(store.getSkipReason(scenarioKey(feature, feature.scenarios[1])), "not_in_trx");
    assert.strictEqual(
      store.getSkipReason(outlineRowKey(feature, feature.scenarios[2], 1)),
      "not_in_trx",
    );
    assert.deepStrictEqual(stats!.unusedTrx, []);
    assert.deepStrictEqual(stats!.ambiguousLeaves, []);
    assert.strictEqual(stats!.sharedChosenCount, 0);
    assert.strictEqual(stats!.trxTotal, 1);
  });

  it("computeTreeMappingStats counts mapped outcomes in scope", () => {
    const store = new OutcomeStore();
    const keys = new Set([
      scenarioKey(feature, feature.scenarios[0]),
      scenarioKey(feature, feature.scenarios[1]),
    ]);
    store.set(scenarioKey(feature, feature.scenarios[0]), "passed");
    const stats = computeTreeMappingStats(keys, store);
    assert.strictEqual(stats.inScope, 2);
    assert.strictEqual(stats.mapped, 1);
    assert.strictEqual(stats.unmapped, 1);
  });

  it("listUnmappedScopedLeaves returns only unmapped keys in scope", () => {
    const store = new OutcomeStore();
    const keys = new Set([
      scenarioKey(feature, feature.scenarios[0]),
      scenarioKey(feature, feature.scenarios[1]),
    ]);
    store.set(scenarioKey(feature, feature.scenarios[0]), "passed");
    const leaves = listUnmappedScopedLeaves(keys, store, domains);
    assert.strictEqual(leaves.length, 1);
    assert.strictEqual(leaves[0].scenarioName, "Two");
    assert.strictEqual(leaves[0].line, 5);
  });

  it("selectUnmappedForOutput caps list and reports remaining", () => {
    const fake = Array.from({ length: 30 }, (_, i) => ({
      outcomeKey: `k${i}`,
      featureName: "F",
      featurePath: "/f.feature",
      scenarioName: `S${i}`,
      line: i + 1,
      label: `F · S${i}`,
    }));
    const { shown, remaining } = selectUnmappedForOutput(fake, 25);
    assert.strictEqual(shown.length, 25);
    assert.strictEqual(remaining, 5);
  });

  it("run-all does not mark not_in_trx", () => {
    const store = new OutcomeStore();
    const summary: UnifiedSummary = {
      source: "trx",
      passed: 0,
      failed: 0,
      skipped: 0,
      total: 0,
      results: [],
    };
    const stats = applyScopedTrxResults(store, domains, summary, [{ kind: "all" }]);
    assert.ok(stats);
    assert.strictEqual(stats!.unmapped, 0);
    assert.deepStrictEqual(stats!.unmappedLeaves, []);
    assert.strictEqual(store.getSkipReason(scenarioKey(feature, feature.scenarios[0])), undefined);
  });

  it("maps TRX to the feature class when scenario titles collide", () => {
    const twinDomains: DomainGroup[] = [
      {
        name: "General",
        features: [
          {
            name: "Alpha",
            filePath: "/x/Alpha.feature",
            tags: [],
            scenarios: [{ name: "Shared", tags: [], line: 2, isOutline: false }],
          },
          {
            name: "Beta",
            filePath: "/x/Beta.feature",
            tags: [],
            scenarios: [{ name: "Shared", tags: [], line: 2, isOutline: false }],
          },
        ],
      },
    ];
    const store = new OutcomeStore();
    const summary: UnifiedSummary = {
      source: "trx",
      passed: 1,
      failed: 0,
      skipped: 0,
      total: 1,
      results: [{ testName: "BetaFeature.Shared", outcome: "passed", durationMs: 5 }],
    };
    applyScopedTrxResults(store, twinDomains, summary, [{ kind: "all" }]);
    const alpha = twinDomains[0].features[0];
    const beta = twinDomains[0].features[1];
    assert.strictEqual(store.get(scenarioKey(alpha, alpha.scenarios[0])), undefined);
    assert.strictEqual(store.get(scenarioKey(beta, beta.scenarios[0])), "passed");
  });

  it("lists unused TRX rows that never win a Gherkin match", () => {
    const store = new OutcomeStore();
    const summary: UnifiedSummary = {
      source: "trx",
      passed: 2,
      failed: 0,
      skipped: 0,
      total: 2,
      results: [
        { testName: "SampleFeature.One", outcome: "passed", durationMs: 10 },
        { testName: "UnitTests.HelperDoesMath", outcome: "passed", durationMs: 2 },
      ],
    };
    const stats = applyScopedTrxResults(store, domains, summary, [{ kind: "feature", feature }]);
    assert.ok(stats);
    assert.strictEqual(stats!.mapped, 1);
    assert.strictEqual(stats!.trxTotal, 2);
    assert.deepStrictEqual(stats!.unusedTrx, [
      { testName: "UnitTests.HelperDoesMath", outcome: "passed" },
    ]);
    assert.strictEqual(store.get(scenarioKey(feature, feature.scenarios[0])), "passed");
  });

  it("flags ambiguous leaves when two TRX rows match and still applies the first", () => {
    const store = new OutcomeStore();
    const summary: UnifiedSummary = {
      source: "trx",
      passed: 1,
      failed: 1,
      skipped: 0,
      total: 2,
      results: [
        { testName: "SampleFeature.One", outcome: "passed", durationMs: 10 },
        { testName: "SampleFeature.One", outcome: "failed", durationMs: 8 },
      ],
    };
    const stats = applyScopedTrxResults(store, domains, summary, [{ kind: "feature", feature }]);
    assert.ok(stats);
    assert.strictEqual(store.get(scenarioKey(feature, feature.scenarios[0])), "passed");
    assert.strictEqual(stats!.ambiguousLeaves?.length, 1);
    assert.strictEqual(stats!.ambiguousLeaves![0].label, "Sample · One");
    assert.strictEqual(stats!.ambiguousLeaves![0].candidateCount, 2);
    assert.strictEqual(stats!.ambiguousLeaves![0].chosenTestName, "SampleFeature.One");
    assert.deepStrictEqual(stats!.unusedTrx, [{ testName: "SampleFeature.One", outcome: "failed" }]);
  });

  it("maps Outline Theory rows 1:1 without ambiguous or unused siblings", () => {
    const incomeDomains: DomainGroup[] = [
      {
        name: "DigitalAdvisory",
        features: [
          {
            name: "Ppr Questionnaire",
            filePath: "/x/PprQuestionnaire.feature",
            tags: [],
            scenarios: [
              {
                name: "Validate tax benefits calculation across different income levels",
                tags: [],
                line: 99,
                isOutline: true,
                examples: [
                  {
                    rowIndex: 0,
                    line: 105,
                    headers: ["income"],
                    values: ["25000"],
                    label: "income=25000",
                  },
                  {
                    rowIndex: 1,
                    line: 106,
                    headers: ["income"],
                    values: ["50000"],
                    label: "income=50000",
                  },
                  {
                    rowIndex: 2,
                    line: 107,
                    headers: ["income"],
                    values: ["100000"],
                    label: "income=100000",
                  },
                ],
              },
            ],
          },
        ],
      },
    ];
    const taxFeature = incomeDomains[0].features[0];
    const taxScenario = taxFeature.scenarios[0];
    const store = new OutcomeStore();
    const summary: UnifiedSummary = {
      source: "trx",
      passed: 2,
      failed: 1,
      skipped: 0,
      total: 3,
      results: [
        {
          testName:
            'Ns.PprQuestionnaireFeature.ValidateTaxBenefitsCalculationAcrossDifferentIncomeLevels(income: "25000", __pickleIndex: "6", exampleTags: [])',
          outcome: "passed",
          durationMs: 4,
        },
        {
          testName:
            'Ns.PprQuestionnaireFeature.ValidateTaxBenefitsCalculationAcrossDifferentIncomeLevels(income: "50000", __pickleIndex: "7", exampleTags: [])',
          outcome: "failed",
          durationMs: 5,
        },
        {
          testName:
            'Ns.PprQuestionnaireFeature.ValidateTaxBenefitsCalculationAcrossDifferentIncomeLevels(income: "100000", __pickleIndex: "8", exampleTags: [])',
          outcome: "passed",
          durationMs: 6,
        },
      ],
    };
    const stats = applyScopedTrxResults(store, incomeDomains, summary, [
      { kind: "feature", feature: taxFeature },
    ]);
    assert.ok(stats);
    assert.strictEqual(stats!.mapped, 3);
    assert.strictEqual(stats!.unmapped, 0);
    assert.deepStrictEqual(stats!.ambiguousLeaves, []);
    assert.deepStrictEqual(stats!.unusedTrx, []);
    assert.strictEqual(store.get(outlineRowKey(taxFeature, taxScenario, 0)), "passed");
    assert.strictEqual(store.get(outlineRowKey(taxFeature, taxScenario, 1)), "failed");
    assert.strictEqual(store.get(outlineRowKey(taxFeature, taxScenario, 2)), "passed");
  });

  it("maps color Outline Theory 1:1 with runner metadata on the display name", () => {
    const colorExamples = ["red", "blue", "green"].map((color, rowIndex) => ({
      rowIndex,
      line: 10 + rowIndex,
      headers: ["color"],
      values: [color],
      label: `color=${color}`,
    }));
    const colorDomains: DomainGroup[] = [
      {
        name: "General",
        features: [
          {
            name: "Alpha",
            filePath: "/x/Alpha.feature",
            tags: [],
            scenarios: [
              {
                name: "Paint the tile",
                tags: [],
                line: 4,
                isOutline: true,
                examples: colorExamples,
              },
            ],
          },
        ],
      },
    ];
    const feature = colorDomains[0].features[0];
    const scenario = feature.scenarios[0];
    const store = new OutcomeStore();
    const summary: UnifiedSummary = {
      source: "trx",
      passed: 3,
      failed: 0,
      skipped: 0,
      total: 3,
      results: ["red", "blue", "green"].map((color, i) => ({
        testName: `Ns.AlphaFeature.PaintTheTile(color: "${color}", __pickleIndex: ${i}, exampleTags: [])`,
        outcome: "passed" as const,
        durationMs: 4,
      })),
    };
    const stats = applyScopedTrxResults(
      store,
      colorDomains,
      summary,
      [{ kind: "feature", feature }],
    );
    assert.ok(stats);
    assert.strictEqual(stats!.mapped, 3);
    assert.deepStrictEqual(stats!.ambiguousLeaves, []);
    assert.deepStrictEqual(stats!.unusedTrx, []);
    assert.strictEqual(store.get(outlineRowKey(feature, scenario, 0)), "passed");
    assert.strictEqual(store.get(outlineRowKey(feature, scenario, 1)), "passed");
    assert.strictEqual(store.get(outlineRowKey(feature, scenario, 2)), "passed");
  });

  it("does not first-apply a Theory without FQN across Alpha and Beta Outlines", () => {
    const row = {
      rowIndex: 0,
      line: 10,
      headers: ["color"],
      values: ["red"],
      label: "color=red",
    };
    const twin: DomainGroup[] = [
      {
        name: "General",
        features: [
          {
            name: "Alpha",
            filePath: "/x/Alpha.feature",
            tags: [],
            scenarios: [
              { name: "Paint the tile", tags: [], line: 4, isOutline: true, examples: [row] },
            ],
          },
          {
            name: "Beta",
            filePath: "/x/Beta.feature",
            tags: [],
            scenarios: [
              { name: "Paint the tile", tags: [], line: 4, isOutline: true, examples: [row] },
            ],
          },
        ],
      },
    ];
    const alpha = twin[0].features[0];
    const beta = twin[0].features[1];

    const fqnStore = new OutcomeStore();
    const fqnSummary: UnifiedSummary = {
      source: "trx",
      passed: 1,
      failed: 0,
      skipped: 0,
      total: 1,
      results: [
        {
          testName:
            'Ns.AlphaFeature.PaintTheTile(color: "red", __pickleIndex: 0, exampleTags: [])',
          outcome: "passed",
          durationMs: 3,
        },
      ],
    };
    applyScopedTrxResults(fqnStore, twin, fqnSummary, [{ kind: "all" }]);
    assert.strictEqual(fqnStore.get(outlineRowKey(alpha, alpha.scenarios[0], 0)), "passed");
    assert.strictEqual(fqnStore.get(outlineRowKey(beta, beta.scenarios[0], 0)), undefined);

    const bareStore = new OutcomeStore();
    const bareSummary: UnifiedSummary = {
      source: "trx",
      passed: 1,
      failed: 0,
      skipped: 0,
      total: 1,
      results: [
        {
          testName: 'Paint the tile(color: "red", __pickleIndex: 0, exampleTags: [])',
          outcome: "passed",
          durationMs: 3,
        },
      ],
    };
    const bareStats = applyScopedTrxResults(bareStore, twin, bareSummary, [{ kind: "all" }]);
    assert.strictEqual(bareStore.get(outlineRowKey(alpha, alpha.scenarios[0], 0)), undefined);
    assert.strictEqual(bareStore.get(outlineRowKey(beta, beta.scenarios[0], 0)), undefined);
    assert.ok((bareStats!.ambiguousLeaves?.length ?? 0) >= 1);
    assert.ok(bareStats!.unusedTrx?.some((row) => row.testName.includes("Paint the tile")));
  });

  it("uses unquoted __pickleIndex only to break a business-key tie", () => {
    const tied = [0, 1, 2].map((rowIndex) => ({
      rowIndex,
      line: 10 + rowIndex,
      headers: ["flag"],
      values: ["yes"],
      label: `flag=yes#${rowIndex}`,
    }));
    const colorDomains: DomainGroup[] = [
      {
        name: "General",
        features: [
          {
            name: "Alpha",
            filePath: "/x/Alpha.feature",
            tags: [],
            scenarios: [
              {
                name: "Paint the tile",
                tags: [],
                line: 4,
                isOutline: true,
                examples: tied,
              },
            ],
          },
        ],
      },
    ];
    const feature = colorDomains[0].features[0];
    const scenario = feature.scenarios[0];
    const store = new OutcomeStore();
    const summary: UnifiedSummary = {
      source: "trx",
      passed: 1,
      failed: 0,
      skipped: 0,
      total: 1,
      results: [
        {
          testName:
            'Ns.AlphaFeature.PaintTheTile(flag: "yes", __pickleIndex: 2, exampleTags: [])',
          outcome: "passed",
          durationMs: 4,
        },
      ],
    };
    const stats = applyScopedTrxResults(store, colorDomains, summary, [
      { kind: "feature", feature },
    ]);
    assert.ok(stats);
    assert.strictEqual(store.get(outlineRowKey(feature, scenario, 2)), "passed");
    assert.strictEqual(store.get(outlineRowKey(feature, scenario, 0)), undefined);
    assert.strictEqual(store.get(outlineRowKey(feature, scenario, 1)), undefined);
    assert.deepStrictEqual(stats!.unusedTrx, []);
    assert.deepStrictEqual(stats!.ambiguousLeaves, []);
  });

  it("counts a shared TRX row without publishing either leaf", () => {
    const store = new OutcomeStore();
    const summary: UnifiedSummary = {
      source: "trx",
      passed: 1,
      failed: 0,
      skipped: 0,
      total: 1,
      results: [{ testName: "Something.OneAndTwo", outcome: "passed", durationMs: 4 }],
    };
    const stats = applyScopedTrxResults(store, domains, summary, [{ kind: "feature", feature }]);
    assert.ok(stats);
    assert.strictEqual(store.get(scenarioKey(feature, feature.scenarios[0])), undefined);
    assert.strictEqual(store.get(scenarioKey(feature, feature.scenarios[1])), undefined);
    assert.strictEqual(store.getSkipReason(scenarioKey(feature, feature.scenarios[0])), undefined);
    assert.strictEqual(store.getSkipReason(scenarioKey(feature, feature.scenarios[1])), undefined);
    assert.strictEqual(stats!.sharedChosenCount, 1);
    assert.deepStrictEqual(stats!.unusedTrx, []);
  });

  it("run-all returns unused honesty without not_in_trx", () => {
    const store = new OutcomeStore();
    const summary: UnifiedSummary = {
      source: "trx",
      passed: 1,
      failed: 0,
      skipped: 0,
      total: 1,
      results: [{ testName: "UnitTests.HelperDoesMath", outcome: "passed" }],
    };
    const stats = applyScopedTrxResults(store, domains, summary, [{ kind: "all" }]);
    assert.ok(stats);
    assert.deepStrictEqual(stats!.unusedTrx, [
      { testName: "UnitTests.HelperDoesMath", outcome: "passed" },
    ]);
    assert.strictEqual(stats!.unmapped, 0);
    assert.deepStrictEqual(stats!.unmappedLeaves, []);
    assert.strictEqual(store.getSkipReason(scenarioKey(feature, feature.scenarios[0])), undefined);
  });

  it("run-all mixed: mapped rollup stays Gherkin-only and unused lists TRX extras", () => {
    const store = new OutcomeStore();
    const summary: UnifiedSummary = {
      source: "trx",
      passed: 3,
      failed: 1,
      skipped: 0,
      total: 4,
      results: [
        { testName: "SampleFeature.One", outcome: "passed" },
        { testName: "UnitTests.HelperA", outcome: "passed" },
        { testName: "UnitTests.HelperB", outcome: "passed" },
        { testName: "UnitTests.HelperC", outcome: "failed" },
      ],
    };
    const stats = applyScopedTrxResults(store, domains, summary, [{ kind: "all" }]);
    assert.ok(stats);
    assert.strictEqual(store.get(scenarioKey(feature, feature.scenarios[0])), "passed");
    assert.strictEqual(store.getSkipReason(scenarioKey(feature, feature.scenarios[1])), undefined);
    assert.strictEqual(stats!.unusedTrx?.length, 3);
    assert.strictEqual(stats!.unmapped, 0);
    const plan = planHonestyOutput(stats!);
    assert.strictEqual(plan.unused?.unused, 3);
    assert.strictEqual(plan.unused?.trxTotal, 4);
  });
});

describe("mappingReportFormat honesty", () => {
  it("truncateMappingLabel caps at 120 with ellipsis", () => {
    const long = "x".repeat(130);
    const truncated = truncateMappingLabel(long);
    assert.strictEqual(truncated.length, 120);
    assert.ok(truncated.endsWith("…"));
  });

  it("planHonestyOutput is silent when unused and ambiguous are empty", () => {
    const plan = planHonestyOutput({
      inScope: 1,
      mapped: 1,
      unmapped: 0,
      unmappedLeaves: [],
      unusedTrx: [],
      ambiguousLeaves: [],
      sharedChosenCount: 0,
      trxTotal: 1,
    });
    assert.strictEqual(plan.unused, undefined);
    assert.strictEqual(plan.ambiguous, undefined);
    assert.strictEqual(plan.sharedCount, 0);
  });

  it("planHonestyOutput caps unused and reports remaining", () => {
    const unusedTrx = Array.from({ length: 30 }, (_, i) => ({
      testName: `Unit.Test${i}`,
      outcome: "passed" as const,
    }));
    const plan = planHonestyOutput({
      inScope: 1,
      mapped: 1,
      unmapped: 0,
      unmappedLeaves: [],
      unusedTrx,
      trxTotal: 31,
    });
    assert.ok(plan.unused);
    assert.strictEqual(plan.unused!.unused, 30);
    assert.strictEqual(plan.unused!.trxTotal, 31);
    assert.ok(plan.unused!.other);
    assert.strictEqual(plan.unused!.other!.shown.length, 25);
    assert.strictEqual(plan.unused!.other!.remaining, 5);
    assert.strictEqual(plan.unused!.gherkinLike, undefined);
  });

  it("planHonestyOutput splits gherkin-like and other unused", () => {
    const plan = planHonestyOutput({
      inScope: 1,
      mapped: 1,
      unmapped: 0,
      unmappedLeaves: [],
      unusedTrx: [
        { testName: "Acme.AlphaFeature.Login", outcome: "passed" },
        { testName: "HasProfilingPayload", outcome: "passed" },
        { testName: "BuildQuestionnairePlan", outcome: "failed" },
      ],
      trxTotal: 4,
    });
    assert.strictEqual(plan.unused?.unused, 3);
    assert.strictEqual(plan.unused?.gherkinLike?.count, 1);
    assert.strictEqual(plan.unused?.other?.count, 2);
  });
});
