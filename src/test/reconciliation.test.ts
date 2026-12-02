import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { describe, it } from "node:test";
import { DomainGroup, FeatureInfo, OutlineExample, ScenarioInfo } from "../core/gherkin/model";
import { freezeCatalog } from "../core/results/frozenCatalog";
import { parseCucumberJson } from "../core/results/cucumberParser";
import {
  demonstratedScenarios,
  leafCompatible,
  reconcile,
  ReconcileInput,
  verifiedItems,
} from "../core/results/reconciliation";
import { unobservedLeaves } from "../core/results/reconciliationPaint";
import { persistReconciliation, RESIDUE_UTF8_LIMIT, residueUtf8Bytes } from "../core/results/reconciliationPersist";
import { fingerprintRow, sourceRevisionFromContents } from "../core/results/rowIdentity";
import { parseTrx } from "../core/results/trxParser";
import { ProjectSelectionFacts } from "../core/runner/selectionFacts";

const projectDir = "/proj";
const facts: ProjectSelectionFacts = {
  generatorHint: "reqnroll",
  config: { admission: "admitted", causes: [] },
  rootNamespace: "Sample",
};
const featurePath = "/proj/Features/Smoke.feature";

function example(rowIndex: number, line: number, values: string[]): OutlineExample {
  return { rowIndex, line, headers: ["a", "b", "sum"], values, label: values.join(",") };
}

function smokeFeature(rows: OutlineExample[] = [example(0, 14, ["1", "2", "3"]), example(1, 15, ["4", "5", "9"])]): FeatureInfo {
  const scenarios: ScenarioInfo[] = [
    { name: "System is ready", tags: [], line: 4, isOutline: false },
    { name: "Add two numbers", tags: [], line: 8, isOutline: true, examples: rows },
  ];
  return { name: "Smoke", filePath: featurePath, tags: [], scenarios };
}

function catalog(feature: FeatureInfo = smokeFeature(), projectFacts: ProjectSelectionFacts = facts) {
  const domains: DomainGroup[] = [{ name: "Shop", features: [feature] }];
  return freezeCatalog(domains, projectFacts, projectDir);
}

function input(overrides: Partial<ReconcileInput> & Pick<ReconcileInput, "results">): ReconcileInput {
  const leaves = overrides.catalog ?? catalog();
  return {
    evidence: "accepted-trx",
    canceled: false,
    scope: "known",
    expectedKeys: "all",
    catalog: leaves,
    facts,
    sourceReview: "unchanged",
    sourceRevision: "rev-a",
    counts: { passed: 0, failed: 0, skipped: 0, total: overrides.results.length },
    ...overrides,
  };
}

const readyClass = "Sample.Features.SmokeFeature";

describe("reconciliation", () => {
  it("changes the row fingerprint when only the cells change", () => {
    const headers = ["a", "b", "sum"];
    const original = fingerprintRow(headers, ["1", "2", "3"]);
    const changed = fingerprintRow(headers, ["1", "2", "4"]);
    assert.notStrictEqual(original, changed);
    assert.strictEqual(fingerprintRow(headers, ["1", "2", "3"]), original);
  });

  it("hashes file identity and content without ambiguous concatenation", () => {
    const split = sourceRevisionFromContents([
      { path: "a", content: "bb" },
      { path: "ab", content: "b" },
    ]);
    const swapped = sourceRevisionFromContents([
      { path: "ab", content: "b" },
      { path: "a", content: "bb" },
    ]);
    const different = sourceRevisionFromContents([
      { path: "a", content: "b" },
      { path: "ab", content: "bb" },
    ]);
    assert.strictEqual(split, swapped);
    assert.notStrictEqual(split, different);
  });

  it("joins a TRX method and discards the DLL path", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-own-"));
    try {
      const xml = `<?xml version="1.0"?>
        <TestRun>
          <Results>
            <UnitTestResult testId="id-1" testName="System is ready" outcome="Passed" />
          </Results>
          <TestDefinitions>
            <UnitTest id="id-1">
              <TestMethod className="${readyClass}" name="SystemIsReady" codeBase="${dir}/bin/Smoke.dll" />
            </UnitTest>
          </TestDefinitions>
        </TestRun>`;
      const parsed = parseTrx(xml, { projectDir: dir });
      assert.strictEqual(parsed.results[0].compiled?.className, readyClass);
      assert.strictEqual(parsed.results[0].compiled?.method, "SystemIsReady");
      assert.strictEqual(parsed.results[0].compiled?.assemblyInProject, true);
      assert.strictEqual(parsed.results[0].compiled?.assemblyRelation, "contained");
      assert.strictEqual(JSON.stringify(parsed).includes("Smoke.dll"), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("marks a contradictory join and a missing definition", () => {
    const xml = `<?xml version="1.0"?>
      <TestRun>
        <Results>
          <UnitTestResult testId="id-1" testName="One" outcome="Passed" />
          <UnitTestResult testId="id-2" testName="Two" outcome="Failed" />
        </Results>
        <TestDefinitions>
          <UnitTest id="id-1"><TestMethod className="A.One" name="One" /></UnitTest>
          <UnitTest id="id-1"><TestMethod className="A.Other" name="Other" /></UnitTest>
        </TestDefinitions>
      </TestRun>`;
    const parsed = parseTrx(xml, { projectDir });
    assert.strictEqual(parsed.results[0].joinIssue, "join-contradictory");
    assert.strictEqual(parsed.results[0].compiled, undefined);
    assert.strictEqual(parsed.results[1].joinIssue, "join-missing");
  });

  it("refuses an assembly outside the project", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-own-"));
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-else-"));
    try {
      const xml = `<?xml version="1.0"?>
        <TestRun>
          <Results><UnitTestResult testId="id-1" testName="System is ready" outcome="Passed" /></Results>
          <TestDefinitions>
            <UnitTest id="id-1"><TestMethod className="${readyClass}" name="SystemIsReady" codeBase="${elsewhere}/Smoke.dll" /></UnitTest>
          </TestDefinitions>
        </TestRun>`;
      const parsed = parseTrx(xml, { projectDir: dir });
      const report = reconcile(input({ results: parsed.results }));
      const item = report.items.find((candidate) => candidate.displayName === "System is ready");
      assert.strictEqual(item?.attribution, "insufficient");
      assert.strictEqual(item?.reason, "assembly-outside-project");
      assert.strictEqual(verifiedItems(report).length, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("demonstrates a class and method and keeps accepted counts", () => {
    const report = reconcile(
      input({
        results: [compiled("System is ready", "SystemIsReady", "passed")],
        counts: { passed: 1, failed: 4, skipped: 0, total: 5 },
      }),
    );
    const ready = report.items.find((item) => item.scenarioName === "System is ready" && item.attribution === "demonstrated");
    assert.ok(ready);
    assert.strictEqual(ready?.scope, "in-scope");
    assert.strictEqual(report.counts.failed, 4);
    assert.strictEqual(report.counts.total, 5);
    assert.strictEqual(report.integrity, "incomplete");
  });

  it("demonstrates one outline row from cells and ignores the pickle", () => {
    const report = reconcile(
      input({
        results: [
          compiled(
            'Add two numbers(a: "1", b: "2", sum: "3", __pickleIndex: "9")',
            "AddTwoNumbers",
            "passed",
          ),
          compiled("System is ready", "SystemIsReady", "passed"),
        ],
      }),
    );
    const row = demonstratedScenarios(report).find((scenario) => scenario.rowIndex === 0);
    assert.ok(row?.rowFingerprint);
    assert.strictEqual(row?.rowFingerprint, fingerprintRow(["a", "b", "sum"], ["1", "2", "3"]));
    assert.strictEqual(report.integrity, "incomplete");
    const missing = report.items.find((item) => item.rowIndex === 1 && item.scope === "not-observed");
    assert.ok(missing);
    const listed = unobservedLeaves(report);
    assert.strictEqual(listed.length, 1);
    assert.strictEqual(listed[0]?.line, missing?.scenarioLine);
    assert.strictEqual(listed[0]?.outlineLabel, "row 1");
  });

  it("does not publish either row when the cells are duplicated", () => {
    const leaves = catalog(smokeFeature([example(0, 14, ["1", "2", "3"]), example(1, 15, ["1", "2", "3"])]));
    const report = reconcile(
      input({
        catalog: leaves,
        expectedKeys: new Set(leaves.map((leaf) => leaf.key)),
        results: [compiled('Add two numbers(a: "1", b: "2", sum: "3")', "AddTwoNumbers", "failed")],
      }),
    );
    assert.strictEqual(demonstratedScenarios(report).length, 0);
    assert.strictEqual(report.items.some((item) => item.reason === "row-unseparated"), true);
    assert.strictEqual(report.items.some((item) => item.rowIndex !== undefined && item.scope === "not-observed"), false);
  });

  it("keeps a demonstrated identity when the scope is unknown", () => {
    const report = reconcile(
      input({
        scope: "unknown",
        expectedKeys: new Set(),
        results: [compiled("System is ready", "SystemIsReady", "failed")],
      }),
    );
    const item = report.items.find((candidate) => candidate.attribution === "demonstrated");
    assert.strictEqual(item?.scope, "scope-unknown");
    assert.strictEqual(report.integrity, "not-verifiable");
    assert.strictEqual(demonstratedScenarios(report).length, 0);
    assert.strictEqual(verifiedItems(report).length, 0);
  });

  it("treats a demonstrated hit outside the request as unexpected", () => {
    const leaves = catalog();
    const ready = leaves.find((leaf) => leaf.scenarioName === "System is ready")!;
    const report = reconcile(
      input({
        catalog: leaves,
        expectedKeys: new Set([ready.key]),
        results: [
          compiled("System is ready", "SystemIsReady", "passed"),
          compiled('Add two numbers(a: "1", b: "2", sum: "3")', "AddTwoNumbers", "failed"),
        ],
      }),
    );
    const extra = report.items.find((item) => item.rowIndex === 0);
    assert.strictEqual(extra?.attribution, "demonstrated");
    assert.strictEqual(extra?.scope, "unexpected");
    assert.strictEqual(report.integrity, "incomplete");
  });

  it("does not let an outside-catalog result block a complete set", () => {
    const leaves = catalog();
    const report = reconcile(
      input({
        catalog: leaves,
        results: [
          compiled("System is ready", "SystemIsReady", "passed"),
          compiled('Add two numbers(a: "1", b: "2", sum: "3")', "AddTwoNumbers", "passed"),
          compiled('Add two numbers(a: "4", b: "5", sum: "9")', "AddTwoNumbers", "passed"),
          { testName: "Other", outcome: "passed", testId: "other", compiled: { className: "Sample.Features.OtherFeature", method: "Other", assemblyInProject: true } },
        ],
      }),
    );
    assert.strictEqual(report.integrity, "complete");
    assert.strictEqual(report.items.some((item) => item.scope === "outside-catalog"), true);
  });

  it("blocks complete when an extra result has no decidable relation", () => {
    const leaves = catalog();
    const report = reconcile(
      input({
        catalog: leaves,
        results: [
          compiled("System is ready", "SystemIsReady", "passed"),
          compiled('Add two numbers(a: "1", b: "2", sum: "3")', "AddTwoNumbers", "passed"),
          compiled('Add two numbers(a: "4", b: "5", sum: "9")', "AddTwoNumbers", "passed"),
          { testName: "Totally different", outcome: "failed", joinIssue: "join-missing" },
        ],
      }),
    );
    assert.strictEqual(report.integrity, "incomplete");
    assert.strictEqual(report.items.some((item) => item.attribution === "unattributed"), true);
    assert.strictEqual(report.counts, report.counts);
  });

  it("locates a cucumber row from uri and line without inventing a class", () => {
    const json = JSON.stringify([
      {
        name: "Smoke",
        uri: "Features/Smoke.feature",
        elements: [
          {
            type: "scenario",
            keyword: "Scenario Outline",
            name: "Add two numbers",
            line: 14,
            steps: [{ result: { status: "failed", error_message: "nope" } }],
          },
        ],
      },
    ]);
    const parsed = parseCucumberJson(json);
    assert.strictEqual(parsed.results[0].sourceHint?.line, 14);
    assert.strictEqual(parsed.results[0].compiled, undefined);
    const report = reconcile(
      input({
        evidence: "accepted-cucumber",
        results: parsed.results,
      }),
    );
    const item = report.items.find((candidate) => candidate.rowIndex === 0);
    assert.strictEqual(item?.attribution, "located");
    assert.strictEqual(item?.scope, "in-scope");
    assert.strictEqual(verifiedItems(report).length, 0);
  });

  it("does not split a cucumber outline that has no coordinates", () => {
    const json = JSON.stringify([
      {
        name: "Smoke",
        elements: [
          {
            type: "scenario",
            name: "Add two numbers",
            steps: [{ result: { status: "failed", error_message: "nope" } }],
          },
        ],
      },
    ]);
    const report = reconcile(input({ evidence: "accepted-cucumber", results: parseCucumberJson(json).results }));
    const about = report.items.filter((item) => item.reason === "cucumber-without-row" || item.scenarioName === "Add two numbers");
    assert.strictEqual(about.length, 1);
    assert.strictEqual(about[0].attribution, "insufficient");
  });

  it("withholds verified icons when the source review is not unchanged", () => {
    const report = reconcile(
      input({
        sourceReview: "modified",
        results: [compiled("System is ready", "SystemIsReady", "passed")],
      }),
    );
    assert.strictEqual(report.integrity, "not-verifiable");
    assert.strictEqual(verifiedItems(report).length, 0);
    assert.strictEqual(report.items.some((item) => item.attribution === "demonstrated"), true);
  });

  it("treats two results for one leaf as multiplicity", () => {
    const report = reconcile(
      input({
        results: [
          compiled("System is ready", "SystemIsReady", "failed"),
          compiled("System is ready", "SystemIsReady", "passed"),
        ],
      }),
    );
    assert.strictEqual(demonstratedScenarios(report).length, 0);
    assert.strictEqual(report.items.filter((item) => item.reason === "multiplicity").length, 2);
  });

  it("rejects a stored row whose cells changed while the key stayed", () => {
    const leaves = catalog();
    const row = leaves.find((leaf) => leaf.rowIndex === 0)!;
    const current = catalog(smokeFeature([example(0, 14, ["1", "2", "4"]), example(1, 15, ["4", "5", "9"])]));
    assert.strictEqual(current.find((leaf) => leaf.key === row.key)?.rowIndex, 0);
    assert.strictEqual(leafCompatible({ key: row.key, rowIndex: 0, rowFingerprint: row.rowFingerprint }, current), false);
    assert.strictEqual(leafCompatible({ key: row.key, rowIndex: 0, rowFingerprint: row.rowFingerprint }, leaves), true);
  });

  it("keeps residue counts when the residue itself is truncated", () => {
    const leaves = catalog();
    const extras = Array.from({ length: 400 }, (_, index) => ({
      testName: `noise ${index} ${"x".repeat(200)}`,
      outcome: "failed" as const,
      joinIssue: "join-missing" as const,
      errorMessage: `password=${"s".repeat(80)}`,
    }));
    const report = reconcile(input({ catalog: leaves, results: extras }));
    const persisted = persistReconciliation(report);
    assert.strictEqual(persisted.residueCounts.unattributed, 400);
    assert.ok(residueUtf8Bytes(persisted.residue) <= RESIDUE_UTF8_LIMIT);
    assert.strictEqual(persisted.residueTruncated, true);
    assert.strictEqual(JSON.stringify(persisted).includes("password=sss"), false);
    assert.strictEqual(persisted.residue.some((item) => item.featurePath === undefined && item.runnerTestId === undefined), true);
  });

  it("prints pure, adapter and catalog costs without treating them as one speedup", () => {
    const domains = syntheticDomains(800);
    const startedCatalog = process.hrtime.bigint();
    const leaves = freezeCatalog(domains, facts, projectDir);
    const catalogMs = Number(process.hrtime.bigint() - startedCatalog) / 1e6;
    const results = syntheticResults(leaves, 2000);
    const started = process.hrtime.bigint();
    const report = reconcile(
      input({
        catalog: leaves,
        results,
        counts: { passed: 2000, failed: 0, skipped: 0, total: 2000 },
      }),
    );
    const pureMs = Number(process.hrtime.bigint() - started) / 1e6;
    const xml = syntheticTrx(40);
    const startedAdapter = process.hrtime.bigint();
    parseTrx(xml, { projectDir });
    const adapterMs = Number(process.hrtime.bigint() - startedAdapter) / 1e6;
    assert.strictEqual(report.items.length > 0, true);
    console.log(
      `reconciliation benchmark catalog=${catalogMs.toFixed(2)}ms pure=${pureMs.toFixed(2)}ms adapterSample=${adapterMs.toFixed(2)}ms leaves=${leaves.length} results=${results.length}`,
    );
  });
});

function compiled(testName: string, method: string, outcome: "passed" | "failed") {
  return {
    testName,
    outcome,
    testId: testName,
    compiled: { className: readyClass, method, assemblyInProject: true as const },
  };
}

function syntheticDomains(count: number): DomainGroup[] {
  const features: FeatureInfo[] = [];
  for (let index = 0; index < count; index++) {
    features.push({
      name: `Feature${index}`,
      filePath: `/proj/Features/Feature${index}.feature`,
      tags: [],
      scenarios: [{ name: `Scenario ${index}`, tags: [], line: 3, isOutline: false }],
    });
  }
  return [{ name: "Bench", features }];
}

function syntheticResults(
  leaves: ReturnType<typeof freezeCatalog>,
  count: number,
): ReconcileInput["results"] {
  const results = [];
  for (let index = 0; index < count; index++) {
    const leaf = leaves[index % leaves.length];
    results.push({
      testName: leaf.scenarioName,
      outcome: "passed" as const,
      testId: `id-${index}`,
      compiled: {
        className: leaf.expectedFullClass ?? readyClass,
        method: leaf.expectedMethod,
        assemblyInProject: true as const,
      },
    });
  }
  return results;
}

function syntheticTrx(count: number): string {
  const rows = Array.from({ length: count }, (_, index) => `<UnitTestResult testId="id-${index}" testName="Scenario ${index}" outcome="Passed" />`).join("");
  const defs = Array.from(
    { length: count },
    (_, index) => `<UnitTest id="id-${index}"><TestMethod className="Sample.Features.Feature${index}Feature" name="Scenario${index}" codeBase="${projectDir}/bin/App.dll" /></UnitTest>`,
  ).join("");
  return `<?xml version="1.0"?><TestRun><Results>${rows}</Results><TestDefinitions>${defs}</TestDefinitions></TestRun>`;
}
