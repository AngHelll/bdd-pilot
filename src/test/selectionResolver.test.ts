import * as assert from "assert";
import * as path from "path";
import { describe, it } from "node:test";
import { DomainGroup, FeatureInfo, ScenarioInfo } from "../core/gherkin/model";
import { OutcomeStore } from "../providers/outcomeStore";
import { applyScopedTrxResults } from "../core/results/trxTreeMapping";
import {
  attributeMatchedLeaves,
  precedingIdentifier,
  projectAttributedResults,
} from "../core/results/resultAttribution";
import { scenarioKey } from "../core/runner/runScope";
import { MODE_PROFILES } from "../core/config/types";
import { buildArgs } from "../core/runner/dotnetTest";
import { factsFromTexts, ProjectSelectionFacts } from "../core/runner/selectionFacts";
import {
  resolveInvocationSelection,
  shouldWarnApproximateSelection,
  specificFeatureClass,
} from "../core/runner/selectionResolver";
import { UnifiedSummary } from "../core/results/resultLoader";
import { readProjectSelectionFacts } from "../core/runner/selectionFacts";

function scenario(name: string, line: number): ScenarioInfo {
  return { name, tags: [], line, isOutline: false };
}

function feature(name: string, filePath: string, scenarios: ScenarioInfo[]): FeatureInfo {
  return { name, filePath, tags: [], scenarios };
}

function domainsOf(features: FeatureInfo[]): DomainGroup[] {
  return [{ name: "General", features }];
}

const admitted = { admission: "admitted" as const, causes: [] };
const facts: ProjectSelectionFacts = {
  generatorHint: "reqnroll",
  config: admitted,
  rootNamespace: "Probe",
};

function resolve(
  features: FeatureInfo[],
  targetFeature: FeatureInfo,
  runner: "vstest" | "mtp" = "vstest",
  extra: Partial<Parameters<typeof resolveInvocationSelection>[0]> = {},
) {
  return resolveInvocationSelection({
    targets: [{ kind: "feature", feature: targetFeature }],
    domains: domainsOf(features),
    runner,
    facts,
    projectDir: "/repo/probe",
    ...extra,
  });
}

describe("selection facts", () => {
  it("treats a Reqnroll package and a single RootNamespace as a hint", () => {
    const read = factsFromTexts(
      `<Project><PropertyGroup><RootNamespace>MinimalBdd</RootNamespace></PropertyGroup><ItemGroup><PackageReference Include="Reqnroll.xUnit" Version="3.3.4" /></ItemGroup></Project>`,
      `{ "$schema": "https://example.test/schema.json", "language": { "feature": "en-us" } }`,
    );
    assert.strictEqual(read.generatorHint, "reqnroll");
    assert.strictEqual(read.config.admission, "admitted");
    assert.strictEqual(read.rootNamespace, "MinimalBdd");
  });

  it("refuses a namespace when the project text contradicts itself", () => {
    const conditional = factsFromTexts(
      `<Project><PropertyGroup Condition="'$(Configuration)'=='Debug'"><RootNamespace>Probe</RootNamespace></PropertyGroup><ItemGroup><PackageReference Include="Reqnroll.xUnit" /></ItemGroup></Project>`,
      undefined,
    );
    const repeated = factsFromTexts(
      `<Project><PropertyGroup><RootNamespace>One</RootNamespace><RootNamespace>Two</RootNamespace></PropertyGroup><ItemGroup><PackageReference Include="Reqnroll" /></ItemGroup></Project>`,
      undefined,
    );
    const property = factsFromTexts(
      `<Project><PropertyGroup><RootNamespace>$(Root)</RootNamespace></PropertyGroup><ItemGroup><PackageReference Include="Reqnroll" /></ItemGroup></Project>`,
      undefined,
    );
    const both = factsFromTexts(
      `<Project><PropertyGroup><RootNamespace>Probe</RootNamespace></PropertyGroup><ItemGroup><PackageReference Include="Reqnroll" /><PackageReference Include="SpecFlow" /></ItemGroup></Project>`,
      undefined,
    );
    const custom = factsFromTexts(
      `<Project><PropertyGroup><RootNamespace>Probe</RootNamespace></PropertyGroup><ItemGroup><PackageReference Include="Reqnroll" /></ItemGroup></Project>`,
      `{ "language": { "feature": "en-us" }, "unknownHouse": true }`,
    );
    for (const item of [conditional, repeated, property]) {
      assert.strictEqual(item.generatorHint, "reqnroll");
      assert.strictEqual(item.rootNamespace, undefined);
    }
    assert.strictEqual(both.generatorHint, "unverified");
    assert.strictEqual(custom.config.admission, "unknown");
    assert.strictEqual(custom.generatorHint, "reqnroll");
    assert.strictEqual(custom.rootNamespace, undefined);
  });
});

describe("selection strategies", () => {
  const order = feature("Order", "/repo/probe/Features/Order.feature", [scenario("Place order", 4)]);
  const pre = feature("Pre-order", "/repo/probe/Features/Pre-order.feature", [scenario("Reserve stock", 4)]);
  const trading = feature("Order", "/repo/probe/Features/Trading/Order.feature", [scenario("Place order", 4)]);
  const unitLike = feature("Order Feature", "/repo/probe/Features/OrderFeature.feature", [scenario("Invoice", 4)]);

  it("keeps Order off the class token that also matches Pre-order", () => {
    const strategy = resolve([order, pre], order);
    assert.strictEqual(strategy.precision, "specific");
    assert.strictEqual(strategy.vstestFilter, "FeatureTitle=Order");
    assert.ok(!strategy.vstestFilter?.includes("FullyQualifiedName~OrderFeature"));
    assert.strictEqual(shouldWarnApproximateSelection(strategy), false);
  });

  it("uses a namespace class boundary for homonymous features", () => {
    const root = resolve([order, trading], order);
    const nested = resolve([order, trading], trading);
    assert.strictEqual(root.vstestFilter, "FullyQualifiedName~Probe.Features.OrderFeature.");
    assert.strictEqual(nested.vstestFilter, "FullyQualifiedName~Probe.Features.Trading.OrderFeature.");
    assert.strictEqual(root.precision, "specific");
  });

  it("does not declare specific when the namespace is unknown", () => {
    const strategy = resolve([order, trading], order, "vstest", {
      facts: { generatorHint: "reqnroll", config: admitted },
    });
    assert.strictEqual(strategy.precision, "approximate");
    assert.strictEqual(strategy.reason, "namespace-unknown");
    assert.strictEqual(strategy.vstestFilter, "FullyQualifiedName~OrderFeature");
    assert.strictEqual(shouldWarnApproximateSelection(strategy), true);
  });

  it("keeps a raw filter and Run All outside the strategy table", () => {
    const raw = resolve([order], order, "vstest", { rawFilter: "FullyQualifiedName~Whatever" });
    const all = resolveInvocationSelection({
      targets: [{ kind: "all" }],
      domains: domainsOf([order, pre]),
      runner: "vstest",
      facts,
      projectDir: "/repo/probe",
    });
    assert.strictEqual(raw.precision, "unknown");
    assert.strictEqual(raw.scope, "unknown");
    assert.strictEqual(raw.vstestFilter, "FullyQualifiedName~Whatever");
    assert.strictEqual(all.precision, "unfiltered");
    assert.strictEqual(all.scope, "all");
    assert.strictEqual(all.vstestFilter, undefined);
  });

  it("composes a specific clause with a legacy clause and stays approximate", () => {
    const unsafe = feature("A&B", "/repo/probe/Features/AB.feature", [scenario("Say hi", 3)]);
    const strategy = resolveInvocationSelection({
      targets: [
        { kind: "feature", feature: order },
        { kind: "feature", feature: unsafe },
      ],
      domains: domainsOf([order, pre, unsafe]),
      runner: "vstest",
      facts,
      projectDir: "/repo/probe",
    });
    assert.strictEqual(strategy.precision, "approximate");
    assert.strictEqual(strategy.reason, "unsafe-text");
    assert.strictEqual(
      strategy.vstestFilter,
      "FeatureTitle=Order|FullyQualifiedName~ABFeature",
    );
  });

  it("ORs specific VSTest clauses without dropping them", () => {
    const greetings = feature("Greetings", "/repo/probe/Features/Greetings.feature", [
      scenario("Welcome", 3),
    ]);
    const strategy = resolveInvocationSelection({
      targets: [
        { kind: "feature", feature: order },
        { kind: "feature", feature: greetings },
      ],
      domains: domainsOf([order, greetings]),
      runner: "vstest",
      facts,
      projectDir: "/repo/probe",
    });
    assert.strictEqual(strategy.precision, "specific");
    assert.strictEqual(strategy.vstestFilter, "FeatureTitle=Order|FeatureTitle=Greetings");
  });

  it("keeps MTP composition on the legacy translator", () => {
    const greetings = feature("Greetings", "/repo/probe/Features/Greetings.feature", [
      scenario("Welcome", 3),
    ]);
    const strategy = resolveInvocationSelection({
      targets: [
        { kind: "feature", feature: order },
        { kind: "feature", feature: greetings },
      ],
      domains: domainsOf([order, greetings]),
      runner: "mtp",
      facts,
      projectDir: "/repo/probe",
    });
    assert.strictEqual(strategy.precision, "approximate");
    assert.strictEqual(strategy.mtp.mode, "legacy");
    assert.ok(strategy.vstestFilter?.includes("FullyQualifiedName~"));
  });

  it("emits an exact MTP class filter for one homonymous feature", () => {
    const strategy = resolve([order, trading], trading, "mtp");
    assert.strictEqual(strategy.precision, "specific");
    assert.deepStrictEqual(strategy.mtp, {
      mode: "resolved",
      args: ["--filter-class", "Probe.Features.Trading.OrderFeature"],
    });
    const args = buildArgs({
      dotnetPath: "dotnet",
      projectDir: "/repo/probe",
      stage: "test",
      mode: MODE_PROFILES.parallel,
      resultsDir: "TestResults",
      trxFileName: "r.trx",
      runner: "mtp",
      filter: strategy.vstestFilter,
      mtpFilterArgs: strategy.mtp.mode === "resolved" ? strategy.mtp.args : undefined,
    });
    assert.ok(args.includes("--filter-class"));
    assert.ok(args.includes("Probe.Features.Trading.OrderFeature"));
    assert.ok(!args.some((arg) => arg.includes("*OrderFeature*")));
    assert.ok(!args.includes("--filter"));
  });

  it("does not treat a distinct title as a distinct runner value when the fold collides", () => {
    const cafe = feature("Café", "/repo/probe/Features/Cafe.feature", [scenario("Pay", 3)]);
    const plain = feature("Cafe", "/repo/probe/Features/Plain.feature", [scenario("Pay", 3)]);
    const strategy = resolve([cafe, plain], cafe);
    assert.strictEqual(strategy.precision, "approximate");
  });

  it("refuses specific when two titles derive the same class in one namespace", () => {
    const hyphen = feature("Foo-bar", "/repo/probe/Features/A.feature", [scenario("One", 3)]);
    const underscore = feature("Foo_bar", "/repo/probe/Features/B.feature", [scenario("Two", 3)]);
    assert.strictEqual(specificFeatureClass("Foo-bar", "Feature"), specificFeatureClass("Foo_bar", "Feature"));
    const strategy = resolve([hyphen, underscore], hyphen);
    assert.strictEqual(strategy.precision, "approximate");
  });

  it("marks a name fallback among homonyms approximate", () => {
    const strategy = resolveInvocationSelection({
      targets: [{ kind: "feature", feature: order, ambiguousSource: true }],
      domains: domainsOf([order, trading]),
      runner: "vstest",
      facts,
      projectDir: "/repo/probe",
    });
    assert.strictEqual(strategy.precision, "approximate");
    assert.strictEqual(strategy.reason, "ambiguous-source");
  });

  it("resolves a few hundred local selections well under a second", () => {
    const started = performance.now();
    for (let i = 0; i < 400; i++) {
      resolve([order, pre, trading, unitLike], i % 2 === 0 ? order : trading);
    }
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 1000, `local resolution ${elapsed.toFixed(1)}ms`);
  });
});

describe("result attribution", () => {
  const order = feature("Order", "/repo/probe/Features/Order.feature", [scenario("Place order", 4)]);
  const trading = feature("Order", "/repo/probe/Features/Trading/Order.feature", [scenario("Place order", 6)]);
  const pre = feature("Pre-order", "/repo/probe/Features/Pre-order.feature", [scenario("Reserve stock", 4)]);

  it("does not treat a display name as identity for two features", () => {
    const summary: UnifiedSummary = {
      source: "trx",
      passed: 1,
      failed: 0,
      skipped: 0,
      total: 1,
      results: [{ testName: "Place order", outcome: "passed" }],
    };
    const store = new OutcomeStore();
    const stats = applyScopedTrxResults(store, domainsOf([order, trading, pre]), summary, [
      { kind: "feature", feature: order },
    ]);
    assert.strictEqual(store.get(scenarioKey(order, order.scenarios[0])), undefined);
    assert.strictEqual(store.get(scenarioKey(trading, trading.scenarios[0])), undefined);
    assert.strictEqual(store.getSkipReason(scenarioKey(order, order.scenarios[0])), undefined);
    assert.strictEqual(stats?.sharedChosenCount, 1);
    assert.strictEqual(stats?.trxTotal, 1);
  });

  it("uses a class predecessor already present in the row", () => {
    const name = "Probe.Features.Trading.OrderFeature.PlaceOrder";
    assert.strictEqual(precedingIdentifier(name, "OrderFeature"), "Trading");
    const summary: UnifiedSummary = {
      source: "trx",
      passed: 2,
      failed: 0,
      skipped: 0,
      total: 2,
      results: [
        { testName: name, outcome: "passed" },
        { testName: "Unit.OrderFeature.PlaceOrder", outcome: "passed" },
      ],
    };
    const store = new OutcomeStore();
    applyScopedTrxResults(store, domainsOf([order, trading]), summary, [{ kind: "all" }]);
    assert.strictEqual(store.get(scenarioKey(trading, trading.scenarios[0])), "passed");
    assert.strictEqual(store.get(scenarioKey(order, order.scenarios[0])), undefined);
    const projected = projectAttributedResults(summary.results, domainsOf([order, trading]));
    assert.ok(projected.withheld.has(scenarioKey(order, order.scenarios[0])));
  });

  it("keeps an extra unmatched result in the summary projection", () => {
    const leaves = attributeMatchedLeaves("Helper.DoesMath", []);
    assert.deepStrictEqual(leaves.writeKeys, []);
    const summary: UnifiedSummary = {
      source: "trx",
      passed: 2,
      failed: 0,
      skipped: 0,
      total: 2,
      results: [
        { testName: "Probe.Features.OrderFeature.PlaceOrder", outcome: "passed" },
        { testName: "Unit.Helper.DoesMath", outcome: "passed" },
      ],
    };
    const store = new OutcomeStore();
    const stats = applyScopedTrxResults(store, domainsOf([order, pre]), summary, [
      { kind: "feature", feature: order },
    ]);
    assert.strictEqual(store.get(scenarioKey(order, order.scenarios[0])), "passed");
    assert.strictEqual(stats?.unusedTrx?.some((row) => row.testName === "Unit.Helper.DoesMath"), true);
    assert.strictEqual(summary.total, 2);
  });
});

describe("sample project strategy", () => {
  it("reads the minimal fixture and names Smoke by title", () => {
    const projectDir = path.resolve("samples/minimal-bdd");
    const read = readProjectSelectionFacts(`${projectDir}/MinimalBdd.csproj`, projectDir);
    assert.strictEqual(read.generatorHint, "reqnroll");
    assert.strictEqual(read.rootNamespace, "MinimalBdd");
    const smoke = feature("Smoke", `${projectDir}/Features/Smoke.feature`, [scenario("System is ready", 5)]);
    const strategy = resolveInvocationSelection({
      targets: [{ kind: "feature", feature: smoke }],
      domains: domainsOf([
        smoke,
        feature("E-Commerce", `${projectDir}/Features/E-Commerce.feature`, []),
        feature("Greetings", `${projectDir}/Features/Greetings.feature`, []),
      ]),
      runner: "vstest",
      facts: read,
      projectDir,
    });
    assert.strictEqual(strategy.precision, "specific");
    assert.strictEqual(strategy.vstestFilter, "FeatureTitle=Smoke");
  });
});
