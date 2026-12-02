import * as assert from "assert";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { describe, it } from "node:test";
import { classifyReqnrollConfig, legacyReqnrollConfigIsCustom } from "../core/project/generatorConfig";
import { snapshotFromEvaluation } from "../core/project/projectSnapshot";
import { freezeCatalog } from "../core/results/frozenCatalog";
import { reconcile } from "../core/results/reconciliation";
import { persistReconciliation, residueDetail, residueReasonCounts } from "../core/results/reconciliationPersist";
import { factsFromTexts } from "../core/runner/selectionFacts";
import { resolveInvocationSelection } from "../core/runner/selectionResolver";
import { decideHistoryRerun } from "../core/runner/rerunDecision";
import { DomainGroup, FeatureInfo } from "../core/gherkin/model";
import { TestResult } from "../core/results/trxParser";
import { RunHistoryEntry } from "../core/results/runHistory";

const CSPROJ = `<Project><PropertyGroup><RootNamespace>Declared.Only</RootNamespace></PropertyGroup><ItemGroup><PackageReference Include="Reqnroll.xUnit" /></ItemGroup></Project>`;

const CORPUS: Array<{ id: string; body: string | undefined; admission: "admitted" | "restricted" | "unknown" | "invalid"; legacy: boolean }> = [
  { id: "absent", body: undefined, admission: "admitted", legacy: false },
  { id: "empty", body: "", admission: "invalid", legacy: true },
  { id: "ws", body: "  \n", admission: "invalid", legacy: true },
  { id: "broken", body: "{", admission: "invalid", legacy: true },
  { id: "array", body: "[]", admission: "invalid", legacy: true },
  { id: "null", body: "null", admission: "invalid", legacy: true },
  { id: "schema", body: '{"$schema":"https://schemas.reqnroll.net/reqnroll-config-latest.json"}', admission: "admitted", legacy: false },
  { id: "language", body: '{"language":{"feature":"en-US","binding":"en-US"}}', admission: "admitted", legacy: false },
  { id: "languageExtra", body: '{"language":{"feature":"en-US","extra":true}}', admission: "unknown", legacy: true },
  { id: "languageType", body: '{"language":"en-US"}', admission: "invalid", legacy: true },
  { id: "runtime", body: '{"runtime":{"stopAtFirstError":false,"missingOrPendingStepsOutcome":"Pending","obsoleteBehavior":"Warn"}}', admission: "admitted", legacy: false },
  { id: "runtimeBad", body: '{"runtime":{"stopAtFirstError":"no"}}', admission: "invalid", legacy: true },
  { id: "deps", body: '{"runtime":{"dependencies":[{"type":"Acme.Clock","as":"Acme.IClock"}]}}', admission: "admitted", legacy: true },
  { id: "rowFalse", body: '{"generator":{"allowRowTests":false}}', admission: "restricted", legacy: true },
  { id: "rowTrue", body: '{"generator":{"allowRowTests":true}}', admission: "admitted", legacy: true },
  { id: "friendly", body: '{"generator":{"disableFriendlyTestNames":true}}', admission: "admitted", legacy: false },
  { id: "steps", body: '{"stepAssemblies":[{"assembly":"Shared"}]}', admission: "admitted", legacy: true },
  { id: "culture", body: '{"bindingCulture":{"name":"en-US"}}', admission: "admitted", legacy: true },
  { id: "traceLegacy", body: '{"trace":{"traceSuccessfulSteps":true,"traceTimings":false,"minTracedDuration":"0:0:0.1"}}', admission: "admitted", legacy: true },
  { id: "traceKnown", body: '{"trace":{"coloredOutput":false,"stepDefinitionSkeletonStyle":"CucumberExpressionAttribute"}}', admission: "admitted", legacy: false },
  { id: "coloredCap", body: '{"trace":{"ColoredOutput":false}}', admission: "admitted", legacy: true },
  { id: "bindings", body: '{"bindingAssemblies":[{"assembly":"Reqnroll.Assist.Dynamic"}]}', admission: "admitted", legacy: false },
  { id: "bindingsExtra", body: '{"bindingAssemblies":[{"assembly":"A","hint":1}]}', admission: "unknown", legacy: true },
  { id: "formatter", body: '{"formatters":{"message":{"outputFilePath":"out.ndjson"}}}', admission: "admitted", legacy: false },
  { id: "formatterCustom", body: '{"formatters":{"cucumber":{"outputFilePath":"out.ndjson"}}}', admission: "admitted", legacy: true },
  { id: "ide", body: '{"ide":{"editor":{"showStepCompletionAfterStepKeywords":true}}}', admission: "admitted", legacy: false },
  { id: "comments", body: '{\n  "$schema": "x",\n  // note\n  "language": { "feature": "en-US" }\n}', admission: "admitted", legacy: true },
  { id: "privateTop", body: '{"internalLedgerPolicy":true}', admission: "unknown", legacy: true },
  { id: "noGenerator", body: '{"language":{"feature":"en"},"runtime":{"stopAtFirstError":true},"bindingAssemblies":[{"assembly":"Shared"}]}', admission: "admitted", legacy: false },
];

describe("generator configuration verdict", () => {
  for (const item of CORPUS) {
    it(`${item.id} admits or restricts from the measured rule`, () => {
      const verdict = classifyReqnrollConfig(item.body);
      assert.strictEqual(verdict.admission, item.admission);
      assert.strictEqual(legacyReqnrollConfigIsCustom(item.body), item.legacy);
      if (item.admission !== "restricted") {
        assert.strictEqual(verdict.property, undefined);
      }
      assert.strictEqual(JSON.stringify(verdict).includes("internalLedger"), false);
      assert.strictEqual(JSON.stringify(verdict).includes("en-US"), false);
    });
  }

  it("rejects an exact duplicate instead of keeping the last value", () => {
    const verdict = classifyReqnrollConfig('{"language":{"feature":"en-US","feature":"de-DE"}}');
    assert.strictEqual(verdict.admission, "invalid");
    assert.ok(verdict.causes.includes("invalid"));
  });

  it("rejects two casings of one public key", () => {
    const verdict = classifyReqnrollConfig('{"trace":{"coloredOutput":true,"ColoredOutput":false}}');
    assert.strictEqual(verdict.admission, "invalid");
    assert.ok(verdict.causes.includes("case-collision"));
  });

  it("keeps identity and unknown together without naming the private key", () => {
    const verdict = classifyReqnrollConfig('{"generator":{"allowRowTests":false},"internalLedgerPolicy":true}');
    assert.strictEqual(verdict.admission, "restricted");
    assert.deepStrictEqual(verdict.causes, ["identity", "unknown"]);
    assert.strictEqual(verdict.property, "generator.allowRowTests");
  });

  it("classifies a thousand documents without a process", () => {
    const started = process.hrtime.bigint();
    for (let index = 0; index < 1000; index++) {
      classifyReqnrollConfig(CORPUS[index % CORPUS.length]?.body);
    }
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(elapsedMs < 1000, `classification took ${elapsedMs}ms`);
  });
});

describe("admission does not consume acquired knowledge", () => {
  it("keeps a stock provider and withholds the evaluated namespace", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-config-"));
    const csproj = path.join(dir, "Host.csproj");
    fs.writeFileSync(csproj, CSPROJ);
    fs.writeFileSync(path.join(dir, "reqnroll.json"), '{"bindingCulture":{"name":"en-US"},"stepAssemblies":[{"assembly":"Shared"}]}');
    try {
      const admitted = snapshotFromEvaluation({
        testTarget: csproj,
        projectDir: dir,
        evaluation: {
          partial: false,
          properties: {
            RootNamespace: "Acme.Ledger.Services",
            AssemblyName: "Host",
            TargetPath: path.join(dir, "bin", "Host.dll"),
            TargetFramework: "net10.0",
            TargetFrameworks: "",
            ProjectDir: `${dir}/`,
          },
          packageReferences: [{ identity: "Reqnroll.xUnit" }],
          plugins: [{
            identity: "Reqnroll.xUnit",
            fileName: "Reqnroll.xUnit.Generator.ReqnrollPlugin.dll",
            fullPath: "/nuget/reqnroll.xunit/3.3.4/build/netstandard2.0/Reqnroll.xUnit.Generator.ReqnrollPlugin.dll",
          }],
        },
      });
      assert.strictEqual(admitted.facts.generatorHint, "reqnroll");
      assert.strictEqual(admitted.facts.config.admission, "admitted");
      assert.strictEqual(admitted.rootNamespace.value, "Acme.Ledger.Services");
      assert.strictEqual(admitted.facts.rootNamespace, "Acme.Ledger.Services");
      assert.strictEqual(JSON.stringify(admitted.trace).includes("Acme.Ledger.Services"), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not call a stock provider unverified when identity is restricted", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-config-"));
    const csproj = path.join(dir, "Host.csproj");
    fs.writeFileSync(csproj, CSPROJ);
    fs.writeFileSync(path.join(dir, "reqnroll.json"), '{"generator":{"allowRowTests":false}}');
    try {
      const snapshot = snapshotFromEvaluation({
        testTarget: csproj,
        projectDir: dir,
        evaluation: {
          partial: false,
          properties: {
            RootNamespace: "Acme.Ledger.Services",
            AssemblyName: "Host",
            TargetPath: path.join(dir, "bin", "Host.dll"),
            TargetFramework: "net10.0",
            TargetFrameworks: "",
            ProjectDir: `${dir}/`,
          },
          packageReferences: [{ identity: "Reqnroll.xUnit" }],
          plugins: [{
            identity: "Reqnroll.xUnit",
            fileName: "Reqnroll.xUnit.Generator.ReqnrollPlugin.dll",
            fullPath: "/nuget/reqnroll.xunit/3.3.4/build/netstandard2.0/Reqnroll.xUnit.Generator.ReqnrollPlugin.dll",
          }],
        },
      });
      assert.strictEqual(snapshot.facts.generatorHint, "reqnroll");
      assert.strictEqual(snapshot.facts.config.admission, "restricted");
      assert.strictEqual(snapshot.rootNamespace.origin, "evaluated");
      assert.strictEqual(snapshot.rootNamespace.value, "Acme.Ledger.Services");
      assert.strictEqual(snapshot.facts.rootNamespace, undefined);
      assert.ok(snapshot.trace.includes("namespace-withheld"));
      assert.ok(snapshot.trace.includes("config-identity"));
      assert.strictEqual(snapshot.trace.includes("generator-unverified"), false);
      assert.strictEqual(JSON.stringify(snapshot.trace).includes("Acme.Ledger.Services"), false);
      const feature: FeatureInfo = {
        name: "Ledger Balance Review",
        filePath: path.join(dir, "Features", "Review.feature"),
        tags: [],
        scenarios: [{ name: "System is ready", tags: [], line: 3, isOutline: false }],
      };
      const strategy = resolveInvocationSelection({
        targets: [{ kind: "feature", feature, ambiguousSource: false }],
        domains: [{ name: "Ledger", features: [feature] }],
        runner: "vstest",
        facts: snapshot.facts,
        projectDir: dir,
      });
      assert.strictEqual(strategy.precision, "approximate");
      assert.strictEqual(strategy.reason, "config-identity");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("reconciliation precedence", () => {
  const feature: FeatureInfo = {
    name: "Smoke",
    filePath: "/proj/Features/Smoke.feature",
    tags: [],
    scenarios: [{ name: "System is ready", tags: [], line: 4, isOutline: false }],
  };
  const domains: DomainGroup[] = [{ name: "Shop", features: [feature] }];
  const restricted = factsFromTexts(CSPROJ, '{"generator":{"allowRowTests":false}}');

  function reportFor(results: TestResult[]) {
    return reconcile({
      evidence: "accepted-trx",
      canceled: false,
      scope: "known",
      expectedKeys: "all",
      catalog: freezeCatalog(domains, restricted, "/proj"),
      facts: restricted,
      sourceReview: "unchanged",
      counts: { passed: 0, failed: results.length, skipped: 0, total: results.length },
      results,
    });
  }

  it("keeps an assembly contradiction ahead of the configuration", () => {
    const report = reportFor([{
      testName: "System is ready",
      outcome: "failed",
      compiled: { className: "Acme.SmokeFeature", method: "SystemIsReady", assemblyInProject: false, assemblyRelation: "contradictory" },
    }]);
    assert.strictEqual(report.items.find((item) => item.outcome === "failed")?.reason, "assembly-contradictory");
    assert.strictEqual(report.items.find((item) => item.scope === "not-observed")?.reason, undefined);
  });

  it("keeps a contradictory join ahead of the configuration", () => {
    const report = reportFor([{
      testName: "System is ready",
      outcome: "failed",
      joinIssue: "join-contradictory",
      compiled: { className: "Acme.SmokeFeature", method: "SystemIsReady", assemblyInProject: true, assemblyRelation: "contained" },
    }]);
    assert.strictEqual(report.items.find((item) => item.outcome === "failed")?.reason, "join-contradictory");
  });

  it("records mixed causes and does not demonstrate or retry them", () => {
    const report = reportFor([
      {
        testName: "System is ready",
        outcome: "failed",
        compiled: { className: "Acme.SmokeFeature", method: "SystemIsReady", assemblyInProject: false, assemblyRelation: "contradictory" },
      },
      {
        testName: "Other",
        outcome: "failed",
        compiled: { className: "Acme.SmokeFeature", method: "Other", assemblyInProject: true, assemblyRelation: "contained" },
      },
    ]);
    const reasons = report.items.filter((item) => item.outcome === "failed").map((item) => item.reason).sort();
    assert.deepStrictEqual(reasons, ["assembly-contradictory", "config-identity"]);
    assert.strictEqual(report.items.some((item) => item.attribution === "demonstrated"), false);
    const persisted = persistReconciliation(report);
    const detail = residueDetail(persisted.residueCounts, persisted.residueTruncated, residueReasonCounts(persisted.residue));
    assert.ok(detail.includes("config-identity="));
    assert.ok(detail.includes("assembly-contradictory="));
    assert.strictEqual(detail.includes("Acme"), false);
    const entry: RunHistoryEntry = {
      id: "run",
      timestamp: 1,
      stage: "local",
      mode: "debug",
      passed: 0,
      failed: 2,
      skipped: 0,
      total: 2,
      scenarios: [],
      projectKey: "proj",
      attribution: "reconciliation-v1",
      reconciliation: persisted,
    };
    const decision = decideHistoryRerun({ entry, activeProjectKey: "proj", domains });
    assert.strictEqual(decision.kind, "unavailable");
  });

  it("keeps the diagnostic script equivalent to the production classifiers", () => {
    const repo = path.resolve(__dirname, "../..");
    const bodies = [
      ...CORPUS.map((item) => (item.body === undefined ? { absent: true } : { body: item.body })),
      { body: '{"language":{"feature":"en-US","feature":"de-DE"}}' },
      { body: '{"trace":{"coloredOutput":true,"ColoredOutput":false}}' },
      { body: '{"generator":{"allowRowTests":false},"internalLedgerPolicy":true}' },
    ];
    const probe = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { createRequire } from "module";
      import { classifyCandidate, classifyReqnrollConfig as legacyReport } from ${JSON.stringify(path.join(repo, "docs-internal/architecture-evolution/prototypes/generator-config-diagnose.mjs"))};
      const require = createRequire(${JSON.stringify(path.join(repo, "package.json"))});
      const compiled = require("./out-test/core/project/generatorConfig.js");
      const bodies = ${JSON.stringify(bodies)}.map((item) => item.absent ? undefined : item.body);
      const mismatches = [];
      for (const body of bodies) {
        const ts = compiled.classifyReqnrollConfig(body);
        const candidate = classifyCandidate(body);
        const legacy = compiled.legacyReqnrollConfigIsCustom(body);
        const report = body === undefined ? { classifier: "absent" } : legacyReport(body);
        if (JSON.stringify(ts) !== JSON.stringify(candidate) || legacy !== (report.classifier === "custom-generator-config")) {
          mismatches.push({ ts, candidate, legacy, classifier: report.classifier });
        }
      }
      if (mismatches.length) {
        console.log(JSON.stringify(mismatches));
        process.exit(1);
      }
    `], { cwd: repo, encoding: "utf8" });
    assert.strictEqual(probe.status, 0, probe.stderr || probe.stdout);
  });
});
