import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { describe, it } from "node:test";
import { DomainGroup, FeatureInfo, OutlineExample, ScenarioInfo } from "../core/gherkin/model";
import { freezeCatalog } from "../core/results/frozenCatalog";
import {
  correlateGenerated,
  GeneratedEvidence,
  loadGeneratedIdentity,
  observedArguments,
  parseGeneratedSource,
} from "../core/results/generatedIdentity";
import { reconcile, verifiedItems } from "../core/results/reconciliation";
import { reconcileLoadedRun } from "../core/results/reconcileExecution";
import { readSourceRevision } from "../core/results/rowIdentity";
import { TestResult } from "../core/results/trxParser";
import { DEFAULT_FILTER_MAPPING } from "../core/runner/filterMapping";
import { ProjectSelectionFacts } from "../core/runner/selectionFacts";
import { ResultAcceptance } from "../core/results/resultAcceptance";

const facts: ProjectSelectionFacts = {
  generatorHint: "reqnroll",
  config: { admission: "admitted", causes: [] },
  rootNamespace: "Sample",
};
const unverified: ProjectSelectionFacts = {
  generatorHint: "unverified",
  config: { admission: "admitted", causes: [] },
};

function example(rowIndex: number, values: string[]): OutlineExample {
  return { rowIndex, line: 10 + rowIndex, headers: ["amount"], values, label: values.join(",") };
}

function feature(name: string, filePath: string, scenarios: ScenarioInfo[]): FeatureInfo {
  return { name, filePath, tags: [], scenarios };
}

function catalogOf(features: FeatureInfo[], projectDir = "/proj", projectFacts = facts) {
  const domains: DomainGroup[] = [{ name: "Shop", features }];
  return freezeCatalog(domains, projectFacts, projectDir);
}

function result(testName: string, className: string, method: string, overrides: Partial<TestResult> = {}): TestResult {
  return {
    testName,
    outcome: "passed",
    compiled: { className, method, assemblyInProject: true, assemblyRelation: "equal" },
    ...overrides,
  };
}

function source(body: string): string {
  return `namespace Sample.Features
{
    public partial class AmountFeature
    {
        private static global::Reqnroll.FeatureInfo featureInfo = new global::Reqnroll.FeatureInfo(new global::System.Globalization.CultureInfo("en-US"), "Features", "Amount", null);
#line 1 "Amount.feature"
${body}
    }
}
`;
}

describe("generated argument parsing", () => {
  it("keeps quoted commas, parentheses, escapes, spaces, unicode, empty text and the word null", () => {
    const quoted = observedArguments('Add("a,b","(paren)","say \\"hi\\""," a ","€","","null")', "Add");
    assert.deepStrictEqual(quoted, {
      kind: "positional",
      values: ["a,b", "(paren)", 'say "hi"', " a ", "€", "", "null"],
    });
    const bare = observedArguments("Add( a ,a(b,c))", "Add");
    assert.deepStrictEqual(bare, { kind: "positional", values: [" a ", "a(b,c)"] });
  });

  it("distinguishes a null token from the text null and rejects a broken list", () => {
    assert.deepStrictEqual(observedArguments('Add("null",null)', "Add"), { kind: "positional", values: ["null", null] });
    assert.strictEqual(observedArguments("Add(", "Add").kind, "malformed");
    assert.strictEqual(observedArguments('Add("unterminated)', "Add").kind, "malformed");
    assert.strictEqual(observedArguments("Ready", "Ready").kind, "none");
  });

  it("reads named infrastructure arguments without treating pickle as a cell", () => {
    const named = observedArguments('Add an amount(amount: "one", __pickleIndex: "4", exampleTags: [])', "AddAnAmount");
    assert.strictEqual(named.kind, "named");
  });
});

describe("generated identity admission", () => {
  it("admits a sibling whose titles match and rejects title, folder, link and parse failures", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-gen-"));
    const featureDir = path.join(root, "Features");
    fs.mkdirSync(featureDir);
    const featurePath = path.join(featureDir, "Amount.feature");
    fs.writeFileSync(featurePath, "Feature: Amount\n");
    fs.writeFileSync(`${featurePath}.cs`, source(`
        [global::Xunit.FactAttribute(DisplayName="Ordinary pass")]
        public async global::System.Threading.Tasks.Task OrdinaryPass() {}
        [global::Xunit.TheoryAttribute(DisplayName="Add an amount")]
        [global::Xunit.InlineDataAttribute("one", "0", new string[0])]
        public async global::System.Threading.Tasks.Task AddAnAmount(string amount, string @__pickleIndex, string[] exampleTags) {}
    `));
    const loaded = loadGeneratedIdentity({
      projectDir: root,
      features: [{ filePath: featurePath, name: "Amount", scenarioNames: ["Ordinary pass", "Add an amount"] }],
    });
    assert.strictEqual(loaded.evidence.features[0]?.admission, "admitted");
    assert.strictEqual(loaded.evidence.features[0]?.fullClass, "Sample.Features.AmountFeature");
    assert.strictEqual(loaded.evidence.features[0]?.methods[1]?.rows[0]?.cells[0], "one");

    const mismatched = loadGeneratedIdentity({
      projectDir: root,
      features: [{ filePath: featurePath, name: "Amount", scenarioNames: ["Ordinary pass"] }],
    });
    assert.strictEqual(mismatched.evidence.features[0]?.admission, "contradictory");

    const outside = path.join(root, "outside.feature");
    const linked = path.join(featureDir, "Linked.feature.cs");
    fs.writeFileSync(outside, "outside");
    fs.symlinkSync(outside, linked);
    const escaped = loadGeneratedIdentity({
      projectDir: featureDir,
      features: [{ filePath: path.join(featureDir, "Linked.feature"), name: "Linked", scenarioNames: [] }],
    });
    assert.strictEqual(escaped.evidence.features[0]?.admission, "uninterpretable");

    fs.writeFileSync(path.join(featureDir, "Broken.feature.cs"), "this is not generated");
    const broken = loadGeneratedIdentity({
      projectDir: root,
      features: [{ filePath: path.join(featureDir, "Broken.feature"), name: "Broken", scenarioNames: [] }],
    });
    assert.strictEqual(broken.evidence.features[0]?.admission, "uninterpretable");

    const missing = loadGeneratedIdentity({
      projectDir: root,
      features: [{ filePath: path.join(featureDir, "Missing.feature"), name: "Missing", scenarioNames: ["Missing"] }],
    });
    assert.strictEqual(missing.evidence.features[0]?.admission, "absent");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("does not search unrelated files and stops when cancelled or oversized", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-gen-limit-"));
    const featurePath = path.join(root, "Amount.feature");
    fs.writeFileSync(`${featurePath}.cs`, source(""));
    fs.mkdirSync(path.join(root, "nested"));
    fs.writeFileSync(path.join(root, "nested", "Decoy.feature.cs"), source(""));
    const loaded = loadGeneratedIdentity({
      projectDir: root,
      features: [{ filePath: featurePath, name: "Amount", scenarioNames: [] }],
    });
    assert.strictEqual(loaded.timing.filesRead, 1);
    const aborted = loadGeneratedIdentity({
      projectDir: root,
      features: [{ filePath: featurePath, name: "Amount", scenarioNames: [] }],
      signal: AbortSignal.abort(),
    });
    assert.strictEqual(aborted.evidence.features[0]?.admission, "uninterpretable");
    assert.strictEqual(aborted.timing.filesRead, 0);
    const huge = loadGeneratedIdentity({
      projectDir: root,
      features: [{ filePath: featurePath, name: "Amount", scenarioNames: [] }],
      limits: { maxFiles: 10, maxBytes: 8 },
    });
    assert.strictEqual(huge.evidence.features[0]?.admission, "uninterpretable");
    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe("generated correlation", () => {
  const filePath = "/proj/Features/Amount.feature";
  const className = "Sample.Features.AmountFeature";
  const rows = [example(0, ["one"]), example(1, ["two"]), example(2, ["fail"])];
  const same = [example(0, ["same"]), example(1, ["same"])];
  const amount = feature("Amount", filePath, [
    { name: "Ordinary pass", tags: [], line: 3, isOutline: false },
    { name: "Add an amount", tags: [], line: 6, isOutline: true, examples: rows },
  ]);

  function evidence(methods = generatedMethods(rows.map((row) => row.values[0]!))): ReturnType<typeof loadShape> {
    return loadShape(filePath, className, methods);
  }

  it("attributes quoted, named and bare rows without using the pickle as an index", () => {
    const leaves = catalogOf([amount]);
    const generated = evidence();
    for (const observed of [
      result('AddAnAmount("one","0",null)', className, 'AddAnAmount("one","0",null)'),
      result("Add an amount(one,0)", className, "AddAnAmount"),
      result('Add an amount(amount: "two", __pickleIndex: "9", exampleTags: [])', className, "AddAnAmount"),
    ]) {
      const decision = correlateGenerated(observed, leaves, generated);
      assert.strictEqual(decision.kind, "leaf");
      if (decision.kind === "leaf") {
        assert.notStrictEqual(decision.leaf.rowIndex, 9);
        assert.ok(decision.leaf.values?.[0] === "one" || decision.leaf.values?.[0] === "two");
      }
    }
  });

  it("leaves identical cells ambiguous and ignores a non-bdd class", () => {
    const identical = feature("Amount", filePath, [
      { name: "Same cells", tags: [], line: 6, isOutline: true, examples: same },
    ]);
    const leaves = catalogOf([identical]);
    const generated = loadShape(filePath, className, [{
      name: "SameCells",
      displayName: "Same cells",
      parameters: ["code", "__pickleIndex", "exampleTags"],
      rows: [{ cells: ["same", "5", null] }, { cells: ["same", "6", null] }],
    }]);
    const decision = correlateGenerated(result("Same cells(same,5)", className, "SameCells"), leaves, generated);
    assert.strictEqual(decision.kind, "ambiguous");
    const foreign = correlateGenerated(result("TwoPlusTwo", "Sample.PlainChecks", "TwoPlusTwo"), leaves, generated);
    assert.strictEqual(foreign.kind, "skip");
  });

  it("uses the full class and withholds a suffix, another namespace and a second candidate", () => {
    const leaves = catalogOf([amount]);
    const generated = evidence();
    assert.strictEqual(correlateGenerated(result("Ordinary pass", "Sample.Features.AmountFeatureExtra", "OrdinaryPass"), leaves, generated).kind, "skip");
    assert.strictEqual(correlateGenerated(result("Ordinary pass", "Sample.Other.AmountFeature", "OrdinaryPass"), leaves, generated).kind, "skip");
    const duplicated = {
      features: [
        { ...generated.features[0]!, featurePath: "/proj/Features/Amount.feature" },
        { ...generated.features[0]!, featurePath: "/proj/Features/Other.feature" },
      ],
    };
    assert.strictEqual(correlateGenerated(result("Ordinary pass", className, "OrdinaryPass"), leaves, duplicated).kind, "block");
  });

  it("separates two features that reuse a scenario title", () => {
    const left = feature("Amount", "/proj/Features/A.feature", [{ name: "System is ready", tags: [], line: 2, isOutline: false }]);
    const right = feature("Amount", "/proj/Features/B.feature", [{ name: "System is ready", tags: [], line: 2, isOutline: false }]);
    const leaves = catalogOf([left, right]);
    const generated = {
      features: [
        loadShape(left.filePath, "Sample.Features.AFeature", [method("SystemIsReady", "System is ready")]).features[0]!,
        loadShape(right.filePath, "Sample.Features.BFeature", [method("SystemIsReady", "System is ready")]).features[0]!,
      ],
    };
    const first = correlateGenerated(result("System is ready", "Sample.Features.AFeature", "SystemIsReady"), leaves, generated);
    const second = correlateGenerated(result("System is ready", "Sample.Features.BFeature", "SystemIsReady"), leaves, generated);
    assert.strictEqual(first.kind, "leaf");
    assert.strictEqual(second.kind, "leaf");
    if (first.kind === "leaf" && second.kind === "leaf") {
      assert.strictEqual(first.leaf.featurePath, left.filePath);
      assert.strictEqual(second.leaf.featurePath, right.filePath);
    }
  });

  it("does not assign a changed example or a substituted file to the current row", () => {
    const changed = feature("Amount", filePath, [
      { name: "Add an amount", tags: [], line: 6, isOutline: true, examples: [example(0, ["alpha"]), example(1, ["beta"])] },
    ]);
    const leaves = catalogOf([changed]);
    const stale = evidence();
    const decision = correlateGenerated(result("Add an amount(one,0)", className, "AddAnAmount"), leaves, stale);
    assert.notStrictEqual(decision.kind, "leaf");
    const report = reconcile(input(leaves, [result("Add an amount(one,0)", className, "AddAnAmount")], stale));
    assert.strictEqual(report.items.some((item) => item.attribution === "demonstrated"), false);
  });

  it("keeps cell identity when only the step text would differ, and source review still blocks projection", () => {
    const leaves = catalogOf([amount]);
    const report = reconcile({
      ...input(leaves, [result("Ordinary pass", className, "OrdinaryPass")], evidence()),
      sourceReview: "modified",
    });
    assert.strictEqual(report.items.some((item) => item.attribution === "demonstrated" && item.scenarioName === "Ordinary pass"), true);
    assert.deepStrictEqual(verifiedItems(report), []);
  });

  it("does not fall back to prediction when the generated file contradicts the titles", () => {
    const leaves = catalogOf([amount]);
    const blocked = {
      features: [{ featurePath: filePath, admission: "contradictory" as const, fullClass: className, methods: [] }],
    };
    const report = reconcile(input(
      leaves,
      [result('Add an amount(amount: "one", __pickleIndex: "0", exampleTags: [])', className, "AddAnAmount")],
      blocked,
    ));
    assert.strictEqual(report.items.some((item) => item.attribution === "demonstrated"), false);
    assert.strictEqual(report.items.some((item) => item.reason === "generated-contradictory"), true);
  });

  it("attributes from generated evidence when the plugin is unknown and withholds a foreign assembly or a bad join", () => {
    const leaves = catalogOf([amount], "/proj", unverified);
    const owned = reconcile({
      ...input(leaves, [result("Add an amount(one,0)", className, "AddAnAmount")], evidence()),
      facts: unverified,
    });
    assert.strictEqual(owned.items.some((item) => item.attribution === "demonstrated" && item.rowIndex === 0), true);
    const foreignAssembly = reconcile(input(
      leaves,
      [result("Add an amount(one,0)", className, "AddAnAmount", { compiled: { className, method: "AddAnAmount", assemblyInProject: false, assemblyRelation: "contradictory" } })],
      evidence(),
    ));
    assert.strictEqual(foreignAssembly.items.some((item) => item.attribution === "demonstrated"), false);
    const joined = reconcile(input(
      leaves,
      [result("Add an amount(one,0)", className, "AddAnAmount", { joinIssue: "join-contradictory" })],
      evidence(),
    ));
    assert.strictEqual(joined.items.some((item) => item.reason === "join-contradictory"), true);
  });

  it("loads the sibling during an accepted reconciliation and preserves cancellation", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-gen-run-"));
    const featureDir = path.join(root, "Features");
    fs.mkdirSync(featureDir);
    const featurePath = path.join(featureDir, "Amount.feature");
    fs.writeFileSync(featurePath, "Feature: Amount\nScenario: Ordinary pass\nGiven ready\n");
    fs.writeFileSync(`${featurePath}.cs`, source(`
        [global::Xunit.FactAttribute(DisplayName="Ordinary pass")]
        public async global::System.Threading.Tasks.Task OrdinaryPass() {}
    `).replace('class AmountFeature', "class AmountFeature").replace('Folder', "Features"));
    const current = feature("Amount", featurePath, [{ name: "Ordinary pass", tags: [], line: 2, isOutline: false }]);
    const domains: DomainGroup[] = [{ name: "Shop", features: [current] }];
    const acceptance = { decision: "accept", reason: "trx-usable", authority: "trx", source: "trx", summary: { source: "trx", total: 1, passed: 1, failed: 0, skipped: 0, results: [] } } as ResultAcceptance;
    const loaded = reconcileLoadedRun({
      targets: [{ kind: "all" }],
      domains,
      summary: { source: "trx", total: 1, passed: 1, failed: 0, skipped: 0, results: [result("Ordinary pass", "Sample.Features.AmountFeature", "OrdinaryPass")] },
      acceptance,
      projectDir: root,
      mapping: DEFAULT_FILTER_MAPPING,
      canceled: true,
      sourceAtStart: readSourceRevision([featurePath]),
      admitted: { facts, catalog: catalogOf([current], root) },
    });
    assert.strictEqual(loaded.report.canceled, true);
    assert.strictEqual(loaded.scenarios.some((scenario) => scenario.scenarioName === "Ordinary pass"), true);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("parses the real provider shapes used by the laboratory fixtures", () => {
    const parsed = parseGeneratedSource(source(`
        [global::Microsoft.VisualStudio.TestTools.UnitTesting.TestMethodAttribute("Add an amount")]
        [global::Microsoft.VisualStudio.TestTools.UnitTesting.DataRowAttribute("one", "0", null, DisplayName="Add an amount(one,0)")]
        public async global::System.Threading.Tasks.Task AddAnAmount(string amount, string @__pickleIndex, string[] exampleTags) {}
    `));
    assert.strictEqual(parsed.uninterpretable, false);
    assert.deepStrictEqual(parsed.methods[0]?.rows[0]?.cells, ["one", "0", null]);
  });

  it("reads a few hundred generated siblings inside the experimental budget", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-gen-scale-"));
    const features = [];
    for (let index = 0; index < 200; index++) {
      const filePath = path.join(root, `Case${index}.feature`);
      fs.writeFileSync(`${filePath}.cs`, source("").replaceAll("Amount", `Case${index}`));
      features.push({ filePath, name: `Case${index}`, scenarioNames: [] as string[] });
    }
    const samples = [];
    for (let index = 0; index < 5; index++) {
      samples.push(loadGeneratedIdentity({ projectDir: root, features }).timing.totalMs);
    }
    samples.sort((left, right) => left - right);
    assert.ok(samples[2]! < 50, `median ${samples[2]} ms exceeds 50`);
    fs.rmSync(root, { recursive: true, force: true });
  });
});

function method(name: string, displayName: string) {
  return { name, displayName, parameters: [] as string[], rows: [] as { cells: (string | null)[] }[] };
}

function generatedMethods(values: string[]) {
  return [
    method("OrdinaryPass", "Ordinary pass"),
    {
      name: "AddAnAmount",
      displayName: "Add an amount",
      parameters: ["amount", "__pickleIndex", "exampleTags"],
      rows: values.map((value, index) => ({ cells: [value, String(index), null] as (string | null)[] })),
    },
  ];
}

function loadShape(featurePath: string, fullClass: string, methods: ReturnType<typeof generatedMethods>) {
  return {
    features: [{ featurePath, admission: "admitted" as const, fullClass, methods }],
  };
}

function input(catalog: ReturnType<typeof catalogOf>, results: TestResult[], generated: GeneratedEvidence) {
  return {
    evidence: "accepted-trx" as const,
    canceled: false,
    scope: "known" as const,
    expectedKeys: "all" as const,
    catalog,
    facts,
    sourceReview: "unchanged" as const,
    counts: { passed: results.length, failed: 0, skipped: 0, total: results.length },
    results,
    generated,
  };
}
