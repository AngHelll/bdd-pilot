import * as assert from "assert";
import { EventEmitter } from "events";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { describe, it } from "node:test";
import { resetTraceState, startTraceSession } from "../core/observability/lifecycleTrace";
import { classifyReqnrollConfig, legacyReqnrollConfigIsCustom } from "../core/project/generatorConfig";
import { classifyGeneratorKnowledge } from "../core/project/generatorKnowledge";
import { buildMsbuildEvaluationArgs } from "../core/project/msbuildQuery";
import { classifyCodeBaseOwnership } from "../core/project/pathOwnership";
import {
  snapshotFromEvaluation,
  snapshotWithoutEvaluation,
} from "../core/project/projectSnapshot";
import {
  acquireProjectKnowledge,
  ACQUISITION_OUTPUT_LIMIT_BYTES,
  ACQUISITION_TIMEOUT_MS,
} from "../core/runner/acquireProjectKnowledge";
import { factsFromTexts } from "../core/runner/selectionFacts";
import { freezeCatalog } from "../core/results/frozenCatalog";
import { reconcile, verifiedItems } from "../core/results/reconciliation";
import { parseTrx } from "../core/results/trxParser";
import { DomainGroup, FeatureInfo } from "../core/gherkin/model";

const CSPROJ = `<Project><PropertyGroup><RootNamespace>Declared.Only</RootNamespace></PropertyGroup><ItemGroup><PackageReference Include="Reqnroll.xUnit" /></ItemGroup></Project>`;

function tempProject(csprojBody = "<Project />"): { dir: string; csproj: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-intel-"));
  const csproj = path.join(dir, "Host.csproj");
  fs.writeFileSync(csproj, csprojBody);
  return { dir, csproj };
}

function feature(name: string, filePath: string, scenarios: FeatureInfo["scenarios"]): FeatureInfo {
  return { name, filePath, tags: [], scenarios };
}

function domains(features: FeatureInfo[]): DomainGroup[] {
  return [{ name: "Ledger", features }];
}

describe("generator configuration", () => {
  it("accepts documented sections and rejects nested unknowns, bad types, and allowRowTests", () => {
    assert.strictEqual(legacyReqnrollConfigIsCustom(undefined), false);
    assert.strictEqual(classifyReqnrollConfig(undefined).admission, "admitted");
    assert.strictEqual(
      classifyReqnrollConfig(
        JSON.stringify({
          $schema: "https://schemas.reqnroll.net/reqnroll-config-latest.json",
          language: { feature: "en-US", binding: "en-US" },
          runtime: { stopAtFirstError: false, missingOrPendingStepsOutcome: "Pending", obsoleteBehavior: "Warn" },
          trace: { coloredOutput: false, stepDefinitionSkeletonStyle: "CucumberExpressionAttribute" },
          bindingAssemblies: [{ assembly: "Shared" }],
          formatters: { html: { outputFilePath: "out.html" } },
          generator: { allowDebugGeneratedFiles: false, disableFriendlyTestNames: true, addNonParallelizableMarkerForTags: ["wip"] },
          ide: { editor: { showStepCompletionAfterStepKeywords: true, gherkinFormat: { indentSteps: true, tableCellPaddingSize: 1 } } },
        }),
      ).admission,
      "admitted",
    );
    assert.strictEqual(classifyReqnrollConfig(`{ "language": { "feature": "en-US", "extra": true } }`).admission, "unknown");
    assert.strictEqual(classifyReqnrollConfig(`{ "language": "en-US" }`).admission, "invalid");
    assert.strictEqual(classifyReqnrollConfig(`{ "generator": { "allowRowTests": false } }`).admission, "restricted");
    assert.strictEqual(classifyReqnrollConfig(`{ "generator": { "allowRowTests": true } }`).admission, "admitted");
    assert.strictEqual(classifyReqnrollConfig(`{ "runtime": { "stopAtFirstError": "no" } }`).admission, "invalid");
    assert.strictEqual(classifyReqnrollConfig(`{ "bindingAssemblies": [{ "assembly": "A", "hint": 1 }] }`).admission, "unknown");
    assert.strictEqual(classifyReqnrollConfig(`{ "formatters": { "custom": {} } }`).admission, "admitted");
    assert.strictEqual(classifyReqnrollConfig(`[]`).admission, "invalid");
    assert.strictEqual(classifyReqnrollConfig(`{`).admission, "invalid");
    assert.strictEqual(legacyReqnrollConfigIsCustom(`{ "generator": { "allowRowTests": true } }`), true);
    assert.strictEqual(legacyReqnrollConfigIsCustom(`{ "bindingCulture": { "name": "en-US" } }`), true);
  });

  it("does not keep a declared namespace when the configuration restricts identity", () => {
    const read = factsFromTexts(CSPROJ, `{ "generator": { "allowRowTests": false } }`);
    assert.strictEqual(read.config.admission, "restricted");
    assert.strictEqual(read.config.property, "generator.allowRowTests");
    assert.strictEqual(read.generatorHint, "reqnroll");
    assert.strictEqual(read.rootNamespace, undefined);
  });
});

describe("generator knowledge", () => {
  const stock = (packageId: string) => ({
    fileName: `${packageId}.Generator.ReqnrollPlugin.dll`,
    fullPath: `/nuget/${packageId.toLowerCase()}/3.3.4/build/netstandard2.0/${packageId}.Generator.ReqnrollPlugin.dll`,
  });

  it("accepts only the observed stock pairs and does not treat a copied filename as stock", () => {
    for (const packageId of ["Reqnroll.xUnit", "Reqnroll.NUnit", "Reqnroll.MSTest"]) {
      const knowledge = classifyGeneratorKnowledge({
        references: [packageId],
        plugins: [stock(packageId)],
      });
      assert.strictEqual(knowledge.pluginDisposition, "stock");
      assert.strictEqual(knowledge.referenceObserved, true);
      assert.strictEqual("executed" in knowledge, false);
    }
    const copied = classifyGeneratorKnowledge({
      references: ["Reqnroll.xUnit"],
      plugins: [
        {
          fileName: "Reqnroll.xUnit.Generator.ReqnrollPlugin.dll",
          fullPath: "/repo/tools/Reqnroll.xUnit.Generator.ReqnrollPlugin.dll",
        },
      ],
    });
    assert.strictEqual(copied.pluginDisposition, "unknown");
    const mixed = classifyGeneratorKnowledge({
      references: ["Reqnroll.xUnit"],
      plugins: [stock("Reqnroll.xUnit"), { fileName: "Acme.Plugin.dll", fullPath: "/repo/Acme.Plugin.dll" }],
    });
    assert.strictEqual(mixed.pluginDisposition, "unknown");
  });

  it("treats an empty plugin list as not imported", () => {
    const knowledge = classifyGeneratorKnowledge({ references: ["Reqnroll.xUnit"], plugins: [] });
    assert.strictEqual(knowledge.pluginsImported, false);
    assert.strictEqual(knowledge.pluginDisposition, "not-imported");
    assert.strictEqual(knowledge.referenceObserved, true);
  });

  it("does not treat a central version row as a reference", () => {
    const knowledge = classifyGeneratorKnowledge({ references: [], plugins: [] });
    assert.strictEqual(knowledge.referenceObserved, false);
  });
});

describe("project snapshot", () => {
  it("keeps an evaluated namespace and does not relabel a different literal as evaluated", () => {
    const project = tempProject(CSPROJ);
    try {
      const snapshot = snapshotFromEvaluation({
        testTarget: project.csproj,
        projectDir: project.dir,
        evaluation: {
          partial: false,
          properties: {
            RootNamespace: "Acme.Inherited",
            AssemblyName: "Host",
            TargetPath: path.join(project.dir, "bin", "Host.dll"),
            TargetFramework: "net10.0",
            TargetFrameworks: "",
            ProjectDir: `${project.dir}/`,
          },
          packageReferences: [{ identity: "Reqnroll.xUnit" }],
          plugins: [],
        },
      });
      assert.strictEqual(snapshot.evaluation, "success");
      assert.strictEqual(snapshot.rootNamespace.origin, "evaluated");
      assert.strictEqual(snapshot.rootNamespace.value, "Acme.Inherited");
      assert.strictEqual(snapshot.declaredRootNamespace, "Declared.Only");
      assert.strictEqual(snapshot.facts.rootNamespace, "Acme.Inherited");
      assert.strictEqual(snapshot.trace.includes("namespace-not-acquired"), false);
    } finally {
      fs.rmSync(project.dir, { recursive: true, force: true });
    }
  });

  it("does not replace an evaluated empty namespace with the declared literal", () => {
    const project = tempProject(CSPROJ);
    try {
      const snapshot = snapshotFromEvaluation({
        testTarget: project.csproj,
        projectDir: project.dir,
        evaluation: {
          partial: false,
          properties: { RootNamespace: "", TargetFramework: "net10.0", TargetFrameworks: "", TargetPath: "", AssemblyName: "Host", ProjectDir: `${project.dir}/` },
          packageReferences: [{ identity: "Reqnroll.xUnit" }],
          plugins: [],
        },
      });
      assert.strictEqual(snapshot.rootNamespace.origin, "evaluated");
      assert.strictEqual(snapshot.rootNamespace.value, undefined);
      assert.strictEqual(snapshot.facts.rootNamespace, undefined);
      assert.strictEqual(snapshot.declaredRootNamespace, "Declared.Only");
      assert.ok(snapshot.trace.includes("namespace-not-acquired"));
    } finally {
      fs.rmSync(project.dir, { recursive: true, force: true });
    }
  });

  it("keeps a failed evaluation distinct and labels the literal as declared", () => {
    const project = tempProject(CSPROJ);
    try {
      const snapshot = snapshotWithoutEvaluation({
        testTarget: project.csproj,
        projectDir: project.dir,
        failure: "failed",
      });
      assert.strictEqual(snapshot.evaluation, "failed");
      assert.strictEqual(snapshot.rootNamespace.origin, "declared");
      assert.strictEqual(snapshot.rootNamespace.value, "Declared.Only");
      assert.strictEqual(snapshot.facts.rootNamespace, "Declared.Only");
      assert.ok(snapshot.trace.includes("evaluation-failed"));
      assert.strictEqual(snapshot.generator.referenceObserved, false);
    } finally {
      fs.rmSync(project.dir, { recursive: true, force: true });
    }
  });

  it("drops a multitarget path instead of inventing one", () => {
    const project = tempProject(CSPROJ);
    try {
      const snapshot = snapshotFromEvaluation({
        testTarget: project.csproj,
        projectDir: project.dir,
        evaluation: {
          partial: false,
          properties: {
            RootNamespace: "Acme.Multi",
            AssemblyName: "Host",
            TargetPath: path.join(project.dir, "bin", "Host.dll"),
            TargetFramework: "",
            TargetFrameworks: "net8.0;net10.0",
            ProjectDir: `${project.dir}/`,
          },
          packageReferences: [{ identity: "Reqnroll.xUnit" }],
          plugins: [],
        },
      });
      assert.strictEqual(snapshot.frameworkIndeterminate, true);
      assert.strictEqual(snapshot.targetPath.origin, "unknown");
      assert.ok(snapshot.trace.includes("framework-indeterminate"));
    } finally {
      fs.rmSync(project.dir, { recursive: true, force: true });
    }
  });
});

describe("msbuild arguments", () => {
  it("matches the run configuration and does not invent a framework", () => {
    const omitted = buildMsbuildEvaluationArgs("/repo/Host.csproj", "");
    assert.ok(omitted.includes("-getProperty:RootNamespace"));
    assert.ok(omitted.includes("-getItem:PackageReference"));
    assert.ok(omitted.includes("-getItem:ReqnrollGeneratorPlugins"));
    assert.strictEqual(omitted.some((arg) => arg.startsWith("-p:")), false);
    assert.strictEqual(omitted.some((arg) => arg.includes("TargetFramework=")), false);
    const release = buildMsbuildEvaluationArgs("/repo/Host.csproj", "Release");
    assert.ok(release.includes("-p:Configuration=Release"));
    assert.strictEqual(ACQUISITION_TIMEOUT_MS, 20_000);
    assert.strictEqual(ACQUISITION_OUTPUT_LIMIT_BYTES, 1024 * 1024);
  });
});

describe("path ownership", () => {
  it("distinguishes canonical equality, a missing file, siblings, and a contradictory target", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-path-"));
    const project = path.join(root, "proj");
    const sibling = path.join(root, "proj-other");
    const link = path.join(root, "alias");
    fs.mkdirSync(path.join(project, "bin"), { recursive: true });
    fs.mkdirSync(sibling, { recursive: true });
    fs.symlinkSync(project, link, "dir");
    const dll = path.join(project, "bin", "Host.dll");
    const other = path.join(project, "bin", "Other.dll");
    fs.writeFileSync(dll, "");
    fs.writeFileSync(other, "");
    try {
      const equal = classifyCodeBaseOwnership({
        codeBase: path.join(link, "bin", "Host.dll"),
        projectDir: project,
        targetPath: dll,
      });
      assert.deepStrictEqual(equal, { kind: "equal", how: "canonical" });

      const missing = path.join(project, "bin", "Missing.dll");
      const normalized = classifyCodeBaseOwnership({
        codeBase: missing,
        projectDir: project,
        targetPath: missing,
      });
      assert.strictEqual(normalized.kind, "equal");

      const boundary = classifyCodeBaseOwnership({
        codeBase: path.join(sibling, "Host.dll"),
        projectDir: project,
      });
      assert.strictEqual(boundary.kind, "outside");

      const contradictory = classifyCodeBaseOwnership({
        codeBase: other,
        projectDir: project,
        targetPath: dll,
      });
      assert.strictEqual(contradictory.kind, "contradictory");

      assert.strictEqual(classifyCodeBaseOwnership({ codeBase: undefined, projectDir: project }).kind, "unknown");
      assert.strictEqual(
        classifyCodeBaseOwnership({
          codeBase: "/no-such-bdd-pilot-root/missing.dll",
          projectDir: "/no-such-bdd-pilot-project",
        }).kind,
        "unknown",
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("reconciliation consumers", () => {
  const projectDir = "/proj";
  const facts = { generatorHint: "reqnroll" as const, config: { admission: "admitted" as const, causes: [] }, rootNamespace: "Sample" };
  const featurePath = "/proj/Features/Smoke.feature";
  const readyClass = "Sample.Features.SmokeFeature";

  function catalog(): ReturnType<typeof freezeCatalog> {
    return freezeCatalog(
      domains([
        feature("Smoke", featurePath, [
          { name: "System is ready", tags: [], line: 4, isOutline: false },
          {
            name: "Add two numbers",
            tags: [],
            line: 8,
            isOutline: true,
            examples: [
              { rowIndex: 0, line: 14, headers: ["a"], values: ["1"], label: "1" },
              { rowIndex: 1, line: 15, headers: ["a"], values: ["2"], label: "2" },
            ],
          },
        ]),
        feature("Smoke", "/proj/Features/Other/Smoke.feature", [
          { name: "System is ready", tags: [], line: 4, isOutline: false },
        ]),
      ]),
      facts,
      projectDir,
    );
  }

  it("does not demonstrate a contradictory target, a missing codeBase, an outline row, or a bad join", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-recon-"));
    const dll = path.join(dir, "bin", "Host.dll");
    const other = path.join(dir, "bin", "Other.dll");
    fs.mkdirSync(path.dirname(dll), { recursive: true });
    fs.writeFileSync(dll, "");
    fs.writeFileSync(other, "");
    try {
      const contradictory = parseTrx(trx(readyClass, "SystemIsReady", other), { projectDir: dir, targetPath: dll });
      assert.strictEqual(contradictory.results[0].compiled?.assemblyRelation, "contradictory");
      const contradicted = reconcile(base(catalog(), contradictory.results));
      assert.strictEqual(contradicted.items.find((item) => item.displayName === "System is ready")?.reason, "assembly-contradictory");

      const absent = parseTrx(trx(readyClass, "SystemIsReady"), { projectDir: dir });
      const missingCode = reconcile(base(catalog(), absent.results));
      assert.strictEqual(missingCode.items.find((item) => item.displayName === "System is ready")?.reason, "relation-unknown");
      assert.strictEqual(verifiedItems(missingCode).length, 0);

      const outline = reconcile(
        base(catalog(), [
          {
            testName: "Add two numbers",
            outcome: "passed" as const,
            testId: "row",
            compiled: { className: readyClass, method: "AddTwoNumbers", assemblyInProject: true as const },
          },
        ]),
      );
      assert.strictEqual(outline.items.find((item) => item.reason === "row-unseparated")?.attribution, "ambiguous");

      const joined = parseTrx(
        `<?xml version="1.0"?><TestRun><Results><UnitTestResult testId="id-1" testName="System is ready" outcome="Passed" /></Results><TestDefinitions><UnitTest id="id-1"><TestMethod className="${readyClass}" name="One" /></UnitTest><UnitTest id="id-1"><TestMethod className="${readyClass}" name="Two" /></UnitTest></TestDefinitions></TestRun>`,
        { projectDir: dir },
      );
      const badJoin = reconcile(base(catalog(), joined.results));
      assert.strictEqual(badJoin.items[0]?.reason, "join-contradictory");

      const homonym = reconcile(
        base(catalog(), [{ testName: "System is ready", outcome: "passed" as const }]),
      );
      assert.strictEqual(homonym.items.find((item) => item.reason === "display-only")?.attribution, "ambiguous");
      assert.strictEqual(verifiedItems(homonym).length, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("acquisition process", () => {
  it("does not spawn after cancel, and classifies timeout, overflow, spawn errors, and invalid output", async () => {
    const project = tempProject();
    try {
      let spawns = 0;
      const canceled = await acquireProjectKnowledge({
        dotnetPath: "dotnet",
        testTarget: project.csproj,
        projectDir: project.dir,
        configuration: "",
        trusted: true,
        signal: AbortSignal.abort(),
        spawnProcess: () => {
          spawns += 1;
          return fakeChild();
        },
      });
      assert.strictEqual(spawns, 0);
      assert.strictEqual(canceled.failure, "canceled");

      const hung = fakeChild();
      const timed = await acquireProjectKnowledge({
        dotnetPath: "dotnet",
        testTarget: project.csproj,
        projectDir: project.dir,
        configuration: "",
        trusted: true,
        signal: new AbortController().signal,
        timeoutMs: 30,
        graceMs: 20,
        forceWaitMs: 20,
        spawnProcess: () => hung,
        killProcess: () => undefined,
      });
      assert.strictEqual(timed.failure, "timeout");
      assert.ok((timed.durationMs ?? 0) < 1000);
      assert.strictEqual(timed.evaluation, "failed");

      const huge = fakeChild();
      const overflow = acquireProjectKnowledge({
        dotnetPath: "dotnet",
        testTarget: project.csproj,
        projectDir: project.dir,
        configuration: "",
        trusted: true,
        signal: new AbortController().signal,
        outputLimitBytes: 8,
        timeoutMs: 5000,
        spawnProcess: () => huge,
        killProcess: () => huge.emit("close", null, "SIGKILL"),
      });
      huge.stdout.emit("data", Buffer.alloc(16, 1));
      const overflowed = await overflow;
      assert.strictEqual(overflowed.failure, "invalid-output");

      const broken = fakeChild();
      const invalid = acquireProjectKnowledge({
        dotnetPath: "dotnet",
        testTarget: project.csproj,
        projectDir: project.dir,
        configuration: "",
        trusted: true,
        signal: new AbortController().signal,
        spawnProcess: () => broken,
      });
      broken.stdout.emit("data", "not-json");
      broken.emit("close", 0, null);
      assert.strictEqual((await invalid).failure, "invalid-output");

      const dying = fakeChild();
      const spawned = acquireProjectKnowledge({
        dotnetPath: "dotnet",
        testTarget: project.csproj,
        projectDir: project.dir,
        configuration: "",
        trusted: true,
        signal: new AbortController().signal,
        spawnProcess: () => dying,
      });
      dying.emit("error", new Error("ENOENT"));
      assert.strictEqual((await spawned).failure, "spawn-error");

      const withheld = await acquireProjectKnowledge({
        dotnetPath: "dotnet",
        testTarget: project.csproj,
        projectDir: project.dir,
        configuration: "",
        trusted: false,
        signal: new AbortController().signal,
        spawnProcess: () => {
          throw new Error("should not spawn");
        },
      });
      assert.strictEqual(withheld.failure, "trust-withheld");
      assert.strictEqual(withheld.evaluation, "failed");
    } finally {
      fs.rmSync(project.dir, { recursive: true, force: true });
    }
  });

  it("traces the evaluation apart from dotnet test and does not record its output", async () => {
    const project = tempProject();
    const lines: string[] = [];
    startTraceSession((line) => lines.push(line));
    const child = fakeChild();
    try {
      const pending = acquireProjectKnowledge({
        dotnetPath: "dotnet",
        testTarget: project.csproj,
        projectDir: project.dir,
        configuration: "",
        trusted: true,
        signal: new AbortController().signal,
        spawnProcess: () => child,
      });
      child.stdout.emit(
        "data",
        JSON.stringify({
          Properties: {
            RootNamespace: "SecretNs",
            AssemblyName: "Host",
            TargetPath: "/tmp/secret/Host.dll",
            TargetFramework: "net10.0",
            TargetFrameworks: "",
            ProjectDir: "/tmp/secret/",
          },
          Items: { PackageReference: [{ Identity: "Reqnroll.xUnit" }], ReqnrollGeneratorPlugins: [] },
        }),
      );
      child.emit("close", 0, null);
      const snapshot = await pending;
      const text = lines.join("\n");
      assert.ok(text.includes("project.acquire.start"));
      assert.ok(text.includes("msbuild-evaluate"));
      assert.strictEqual(text.includes("dotnet-test"), false);
      assert.strictEqual(text.includes("SecretNs"), false);
      assert.strictEqual(text.includes("Host.dll"), false);
      assert.strictEqual(snapshot.rootNamespace.origin, "evaluated");
      assert.strictEqual(snapshot.facts.rootNamespace, "SecretNs");
    } finally {
      resetTraceState();
      fs.rmSync(project.dir, { recursive: true, force: true });
    }
  });

  it("cancels an evaluation that is already running and does not keep the output", async () => {
    const project = tempProject();
    const controller = new AbortController();
    const child = fakeChild();
    try {
      const pending = acquireProjectKnowledge({
        dotnetPath: "dotnet",
        testTarget: project.csproj,
        projectDir: project.dir,
        configuration: "",
        trusted: true,
        signal: controller.signal,
        graceMs: 20,
        forceWaitMs: 20,
        spawnProcess: () => child,
        killProcess: () => child.emit("close", null, "SIGTERM"),
      });
      controller.abort();
      const snapshot = await pending;
      assert.strictEqual(snapshot.failure, "canceled");
      assert.strictEqual(snapshot.evaluation, "skipped");
    } finally {
      fs.rmSync(project.dir, { recursive: true, force: true });
    }
  });
});

function trx(className: string, method: string, codeBase?: string): string {
  const base = codeBase ? ` codeBase="${codeBase}"` : "";
  return `<?xml version="1.0"?><TestRun><Results><UnitTestResult testId="id-1" testName="System is ready" outcome="Passed" /></Results><TestDefinitions><UnitTest id="id-1"><TestMethod className="${className}" name="${method}"${base} /></UnitTest></TestDefinitions></TestRun>`;
}

function base(catalog: ReturnType<typeof freezeCatalog>, results: ReturnType<typeof parseTrx>["results"]) {
  return {
    evidence: "accepted-trx" as const,
    canceled: false,
    scope: "known" as const,
    expectedKeys: "all" as const,
    catalog,
    facts: { generatorHint: "reqnroll" as const, config: { admission: "admitted" as const, causes: [] }, rootNamespace: "Sample" },
    sourceReview: "unchanged" as const,
    counts: { passed: results.length, failed: 0, skipped: 0, total: results.length },
    results,
  };
}

function fakeChild(): EventEmitter & { pid: number; stdout: EventEmitter; stderr: EventEmitter } {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const child = new EventEmitter() as EventEmitter & { pid: number; stdout: EventEmitter; stderr: EventEmitter };
  child.pid = 424242;
  child.stdout = stdout;
  child.stderr = stderr;
  return child;
}
