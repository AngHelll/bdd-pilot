import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { describe, it } from "node:test";
import { resolveCliBuildFilter } from "../core/runner/cliSelection";
import { resolveInvocationSelection } from "../core/runner/selectionResolver";
import { discoverDomains } from "../core/gherkin/discovery";
import { DEFAULT_FILTER_MAPPING } from "../core/runner/filterMapping";

describe("cli selection", () => {
  it("does not choose a namespace when the directory has two projects or none", () => {
    const multiple = tempProject(["One.csproj", "Two.csproj"], { Order: "Pay" });
    const many = resolveCliBuildFilter(multiple, { kind: "feature", featurePath: "Features/Order.feature" }, {});
    assert.strictEqual(many.context.project, "multiple");
    assert.strictEqual(many.context.namespace, "absent");
    assert.notStrictEqual(many.filter, "FeatureTitle=Order");
    assert.strictEqual(many.precision, "approximate");
    assert.strictEqual(many.mtp, undefined);

    const absent = tempProject([], { Order: "Pay" });
    const none = resolveCliBuildFilter(absent, { kind: "feature", featurePath: "Features/Order.feature" }, {});
    assert.strictEqual(none.context.project, "absent");
    assert.strictEqual(none.precision, "approximate");
  });

  it("passes the discovered domains into the same resolver", () => {
    const dir = tempProject(["App.csproj"], { Order: "Pay", "OrderCopy": "Pay" }, true);
    const cli = resolveCliBuildFilter(dir, { kind: "feature", featurePath: "Features/Order.feature" }, {});
    const domains = discoverDomains(dir);
    const strategy = resolveInvocationSelection({
      targets: [{ kind: "feature", feature: domains[0]!.features.find((feature) => feature.filePath.endsWith("Order.feature"))! }],
      domains,
      mapping: DEFAULT_FILTER_MAPPING,
      runner: "vstest",
      facts: { generatorHint: "reqnroll", config: { admission: "admitted", causes: [] }, rootNamespace: "Sample" },
      projectDir: dir,
    });
    assert.strictEqual(cli.filter, strategy.vstestFilter ?? null);
    assert.strictEqual(cli.precision, strategy.precision);
    assert.notStrictEqual(cli.filter, "FeatureTitle=Order");
    assert.strictEqual(cli.context.project, "single");
    assert.strictEqual(cli.context.generator, "reqnroll");
    assert.strictEqual(cli.context.namespace, "observed");
  });

  it("publishes MTP arguments only when that runner is observed", () => {
    const dir = tempProject(["App.csproj"], { Smoke: "Ready" }, true);
    const vstest = resolveCliBuildFilter(dir, { kind: "tag", tag: "smoke" }, {});
    assert.strictEqual(vstest.mtp, undefined);
    const mtp = resolveCliBuildFilter(
      dir,
      { kind: "feature", featurePath: "Features/Smoke.feature" },
      { DOTNET_TEST_RUNNER: "Microsoft.Testing.Platform" },
    );
    assert.strictEqual(mtp.runner, "mtp");
    assert.ok(mtp.mtp);
    assert.notStrictEqual(mtp.filter, mtp.mtp && mtp.mtp.mode === "resolved" ? mtp.mtp.args.join(" ") : "");
  });
});

function tempProject(
  csprojs: string[],
  features: Record<string, string>,
  reqnroll = false,
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-pilot-cli-selection-"));
  fs.mkdirSync(path.join(dir, "Features"));
  for (const name of csprojs) {
    const body = reqnroll
      ? `<Project><PropertyGroup><RootNamespace>Sample</RootNamespace></PropertyGroup><ItemGroup><PackageReference Include="Reqnroll" Version="3.0.0" /></ItemGroup></Project>`
      : "<Project></Project>";
    fs.writeFileSync(path.join(dir, name), body);
  }
  for (const [title, scenario] of Object.entries(features)) {
    const file = title === "OrderCopy" ? "OrderCopy.feature" : `${title}.feature`;
    const featureTitle = title === "OrderCopy" ? "Order" : title;
    fs.writeFileSync(
      path.join(dir, "Features", file),
      `Feature: ${featureTitle}\n\nScenario: ${scenario}\n  Given ready\n`,
    );
  }
  const tagged = path.join(dir, "Features", "Smoke.feature");
  if (fs.existsSync(tagged)) {
    fs.writeFileSync(tagged, "@smoke\nFeature: Smoke\n\nScenario: Ready\n  Given ready\n");
  }
  return dir;
}
