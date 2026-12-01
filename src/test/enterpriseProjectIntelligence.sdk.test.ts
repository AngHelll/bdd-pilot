import * as assert from "assert";
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { describe, it } from "node:test";
import { discoverDomains } from "../core/gherkin/discovery";
import { acquireProjectKnowledge } from "../core/runner/acquireProjectKnowledge";
import { freezeCatalog } from "../core/results/frozenCatalog";
import { demonstratedScenarios, reconcile } from "../core/results/reconciliation";
import { parseTrx } from "../core/results/trxParser";

function sdkAvailable(): boolean {
  try {
    execFileSync("dotnet", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const sdk = sdkAvailable();

describe("enterprise project intelligence against the SDK", { skip: sdk ? false : "dotnet is not available" }, () => {
  it("evaluates minimal-bdd as the positive control", async () => {
    const projectDir = path.join(process.cwd(), "samples/minimal-bdd");
    const csproj = path.join(projectDir, "MinimalBdd.csproj");
    const started = performance.now();
    const cold = await acquire(csproj, projectDir, "");
    const coldMs = performance.now() - started;
    const warmStarted = performance.now();
    const warm = await acquire(csproj, projectDir, "");
    const warmMs = performance.now() - warmStarted;
    assert.strictEqual(cold.evaluation, "success");
    assert.strictEqual(cold.rootNamespace.origin, "evaluated");
    assert.strictEqual(cold.rootNamespace.value, "MinimalBdd");
    assert.strictEqual(warm.facts.rootNamespace, "MinimalBdd");
    assert.strictEqual(cold.generator.referenceObserved, true);
    assert.notStrictEqual(cold.generator.pluginDisposition, "unknown");
    console.log(
      `intel minimal-bdd cold=${coldMs.toFixed(0)}ms warm=${warmMs.toFixed(0)}ms plugins=${cold.generator.pluginDisposition}`,
    );
  });

  it("reads inherited namespace, inherited references, central versions, conditional namespace, external output, and multitarget", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-sdk-intel-"));
    try {
      writeInherited(root);
      writeCentral(root);
      writeConditional(root);
      writeExternal(root);
      writeMultitarget(root);

      const inherited = await acquire(path.join(root, "inherited", "Host.csproj"), path.join(root, "inherited"), "");
      assert.strictEqual(inherited.rootNamespace.value, "Acme.Inherited.Services");
      assert.strictEqual(inherited.rootNamespace.origin, "evaluated");
      assert.ok(inherited.generator.references.includes("Reqnroll.xUnit"));
      assert.strictEqual(inherited.generator.pluginsImported, false);

      const versionOnly = await acquire(
        path.join(root, "central-version", "src", "Host.csproj"),
        path.join(root, "central-version", "src"),
        "",
      );
      assert.strictEqual(versionOnly.generator.references.includes("Reqnroll.xUnit"), false);

      const declared = await acquire(
        path.join(root, "central-declared", "src", "Host.csproj"),
        path.join(root, "central-declared", "src"),
        "",
      );
      assert.ok(declared.generator.references.includes("Reqnroll.xUnit"));

      const debug = await acquire(path.join(root, "conditional", "Host.csproj"), path.join(root, "conditional"), "Debug");
      const release = await acquire(path.join(root, "conditional", "Host.csproj"), path.join(root, "conditional"), "Release");
      assert.strictEqual(debug.rootNamespace.value, "Acme.DebugNs");
      assert.strictEqual(release.rootNamespace.value, "Acme.ReleaseNs");

      const external = await acquire(path.join(root, "external", "Host.csproj"), path.join(root, "external"), "");
      assert.strictEqual(external.targetPath.origin, "evaluated");
      assert.ok(external.targetPath.value?.includes(`${path.sep}custom-out${path.sep}`));

      const multi = await acquire(path.join(root, "multi", "Host.csproj"), path.join(root, "multi"), "");
      assert.strictEqual(multi.frameworkIndeterminate, true);
      assert.strictEqual(multi.targetPath.origin, "unknown");
      assert.ok(multi.targetFrameworks.value?.includes("net8.0"));
      assert.ok(multi.targetFrameworks.value?.includes("net10.0"));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("attributes a synthetic project from evaluation through a real TRX", async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-ledger-"));
    try {
      fs.writeFileSync(
        path.join(root, "Directory.Build.props"),
        `<Project><PropertyGroup><RootNamespace>Acme.Ledger.Services</RootNamespace></PropertyGroup></Project>`,
      );
      fs.writeFileSync(
        path.join(root, "Host.csproj"),
        `<Project Sdk="Microsoft.NET.Sdk">
          <PropertyGroup><TargetFramework>net10.0</TargetFramework><IsTestProject>true</IsTestProject></PropertyGroup>
          <ItemGroup>
            <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.11.1" />
            <PackageReference Include="Reqnroll.xUnit" Version="3.3.4" />
            <PackageReference Include="xunit" Version="2.9.2" />
            <PackageReference Include="xunit.runner.visualstudio" Version="2.8.2" />
          </ItemGroup>
        </Project>`,
      );
      const featureDir = path.join(root, "Features", "Billing", "Internals");
      fs.mkdirSync(featureDir, { recursive: true });
      fs.writeFileSync(
        path.join(featureDir, "BalanceReview.feature"),
        `Feature: Balance review
Scenario: Review balance across date ranges
  Given a ledger
  When the balance is reviewed
  Then the balance is shown
`,
      );
      let trxPath = "";
      const testStarted = performance.now();
      try {
        execFileSync(
          "dotnet",
          ["test", path.join(root, "Host.csproj"), "--nologo", "--results-directory", "TestResults", "--logger", "trx;LogFileName=journey.trx"],
          { cwd: root, stdio: "pipe", timeout: 180000 },
        );
      } catch (error) {
        const stdout = Buffer.isBuffer((error as { stdout?: Buffer }).stdout) ? (error as { stdout: Buffer }).stdout.toString() : "";
        if (/NU110|error :|restore/i.test(stdout) && !fs.existsSync(path.join(root, "TestResults", "journey.trx"))) {
          t.skip("NuGet restore is not available for the synthetic journey");
          return;
        }
        trxPath = findTrx(path.join(root, "TestResults")) ?? "";
        if (!trxPath) {
          throw error;
        }
      }
      const testMs = performance.now() - testStarted;
      trxPath = trxPath || findTrx(path.join(root, "TestResults")) || "";
      assert.ok(trxPath, "expected a generated trx");

      const acquireStarted = performance.now();
      const snapshot = await acquire(path.join(root, "Host.csproj"), root, "");
      const acquireMs = performance.now() - acquireStarted;
      assert.strictEqual(snapshot.rootNamespace.origin, "evaluated");
      assert.strictEqual(snapshot.rootNamespace.value, "Acme.Ledger.Services");
      assert.notStrictEqual(snapshot.facts.rootNamespace, undefined);

      const catalog = freezeCatalog(discoverDomains(root), snapshot.facts, root);
      const leaf = catalog.find((item) => item.scenarioName === "Review balance across date ranges");
      assert.ok(leaf?.expectedFullClass?.startsWith("Acme.Ledger.Services."));

      const parsed = parseTrx(fs.readFileSync(trxPath, "utf8"), {
        projectDir: root,
        targetPath: snapshot.targetPath.value,
      });
      assert.ok(parsed.total > 0);
      const reconcileStarted = performance.now();
      const report = reconcile({
        evidence: "accepted-trx",
        canceled: false,
        scope: "known",
        expectedKeys: "all",
        catalog,
        facts: snapshot.facts,
        sourceReview: "unchanged",
        counts: { passed: parsed.passed, failed: parsed.failed, skipped: parsed.skipped, total: parsed.total },
        results: parsed.results,
      });
      const reconcileMs = performance.now() - reconcileStarted;
      const demonstrated = demonstratedScenarios(report);
      assert.ok(demonstrated.length >= 1, `expected attribution, residue reasons ${report.items.map((item) => item.reason).join(",")}`);
      assert.strictEqual(demonstrated[0]?.scenarioName, "Review balance across date ranges");
      console.log(
        `intel journey acquire=${acquireMs.toFixed(0)}ms dotnetTest=${testMs.toFixed(0)}ms reconcile=${reconcileMs.toFixed(0)}ms processes=1+test demonstrated=${demonstrated.length}`,
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

function acquire(csproj: string, projectDir: string, configuration: string) {
  return acquireProjectKnowledge({
    dotnetPath: "dotnet",
    testTarget: csproj,
    projectDir,
    configuration,
    trusted: true,
    signal: new AbortController().signal,
  });
}

function findTrx(dir: string): string | undefined {
  if (!fs.existsSync(dir)) {
    return undefined;
  }
  const found = fs.readdirSync(dir).find((name) => name.endsWith(".trx"));
  return found ? path.join(dir, found) : undefined;
}

function writeInherited(root: string): void {
  const dir = path.join(root, "inherited");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "Directory.Build.props"),
    `<Project><PropertyGroup><RootNamespace>Acme.Inherited.Services</RootNamespace></PropertyGroup><ItemGroup><PackageReference Include="Reqnroll.xUnit" Version="3.3.4" /></ItemGroup></Project>`,
  );
  fs.writeFileSync(
    path.join(dir, "Host.csproj"),
    `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>`,
  );
}

function writeCentral(root: string): void {
  for (const name of ["central-version", "central-declared"]) {
    const src = path.join(root, name, "src");
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(
      path.join(root, name, "Directory.Packages.props"),
      `<Project><PropertyGroup><ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally></PropertyGroup><ItemGroup><PackageVersion Include="Reqnroll.xUnit" Version="3.3.4" /></ItemGroup></Project>`,
    );
    const include = name === "central-declared" ? `<ItemGroup><PackageReference Include="Reqnroll.xUnit" /></ItemGroup>` : "";
    fs.writeFileSync(
      path.join(src, "Host.csproj"),
      `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework><RootNamespace>Acme.Central</RootNamespace></PropertyGroup>${include}</Project>`,
    );
  }
}

function writeConditional(root: string): void {
  const dir = path.join(root, "conditional");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "Host.csproj"),
    `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework><RootNamespace Condition="'$(Configuration)'=='Debug'">Acme.DebugNs</RootNamespace><RootNamespace Condition="'$(Configuration)'=='Release'">Acme.ReleaseNs</RootNamespace></PropertyGroup><ItemGroup><PackageReference Include="Reqnroll.xUnit" Version="3.3.4" /></ItemGroup></Project>`,
  );
}

function writeExternal(root: string): void {
  const dir = path.join(root, "external");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "Host.csproj"),
    `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework><RootNamespace>Acme.External</RootNamespace><BaseOutputPath>../custom-out/</BaseOutputPath></PropertyGroup></Project>`,
  );
}

function writeMultitarget(root: string): void {
  const dir = path.join(root, "multi");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "Host.csproj"),
    `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFrameworks>net8.0;net10.0</TargetFrameworks><RootNamespace>Acme.Multi</RootNamespace></PropertyGroup></Project>`,
  );
}
