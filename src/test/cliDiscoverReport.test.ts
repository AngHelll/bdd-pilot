import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { describe, it } from "node:test";
import {
  buildCliDiscoverReport,
  DISCOVER_ENRICH_NOTICE,
} from "../core/gherkin/cliDiscoverReport";

const ROOT = path.join(__dirname, "../..");
const SAMPLE = path.join(ROOT, "samples/minimal-bdd");

describe("cliDiscoverReport", () => {
  it("builds base discover report without enrich flag", async () => {
    const report = await buildCliDiscoverReport(SAMPLE);
    assert.strictEqual(report.enriched, undefined);
    assert.strictEqual(report.listTestsWarnings, undefined);
    assert.ok(report.featureCount >= 1);
    assert.ok(report.tags.some((entry) => entry.tag === "smoke"));
    const scenario = report.domains.flatMap((d) => d.features).flatMap((f) => f.scenarios)[0];
    assert.strictEqual(scenario.examples, undefined);
  });

  it("accepts enrich without inferring Examples or cell values", async () => {
    const report = await buildCliDiscoverReport(SAMPLE, { enrich: true, testTarget: "unused.csproj" });
    assert.strictEqual(report.enriched, undefined);
    assert.strictEqual(report.executableTestCount, undefined);
    assert.deepStrictEqual(report.listTestsWarnings, [DISCOVER_ENRICH_NOTICE]);
    const outline = report.domains
      .flatMap((domain) => domain.features)
      .flatMap((feature) => feature.scenarios)
      .find((scenario) => scenario.name === "Add two numbers");
    assert.ok(outline);
    assert.strictEqual(outline.examples, undefined);
    assert.ok(!JSON.stringify(report).includes('"values"'));
  });
});

describe("cliDiscoverReport temp project", () => {
  it("discovers empty project dir with zero features", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-pilot-discover-"));
    try {
      const report = await buildCliDiscoverReport(root);
      assert.strictEqual(report.featureCount, 0);
      assert.strictEqual(report.scenarioCount, 0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
