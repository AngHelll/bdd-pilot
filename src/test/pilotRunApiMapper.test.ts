import * as assert from "assert";
import * as path from "path";
import { describe, it } from "node:test";
import { OutcomeRollup } from "../core/gherkin/outcomeRollup";
import { RunHistoryEntry } from "../core/results/runHistory";
import { buildSessionRunSnapshot } from "../core/results/sessionRunSnapshot";
import {
  countOutcomeStoreLeaves,
  mapHistoryEntry,
  mapLastRun,
  mapRollup,
  mapRunHistory,
  toAbsolutePath,
} from "../api/pilotRunApiMapper";
import { DomainGroup } from "../core/gherkin/model";

describe("pilotRunApiMapper", () => {
  it("mapRollup computes pending from total leaves", () => {
    const rollup: OutcomeRollup = { passed: 2, failed: 1, skipped: 0, withResults: 3 };
    assert.deepStrictEqual(mapRollup(rollup, 5), {
      passed: 2,
      failed: 1,
      skipped: 0,
      withResults: 3,
      pending: 2,
    });
  });

  it("countOutcomeStoreLeaves counts outline rows", () => {
    const domains: DomainGroup[] = [
      {
        name: "Demo",
        features: [
          {
            name: "Demo",
            filePath: "/proj/Features/Demo.feature",
            tags: [],
            scenarios: [
              {
                name: "Plain",
                line: 5,
                tags: [],
                isOutline: false,
              },
              {
                name: "Outline",
                line: 10,
                tags: [],
                isOutline: true,
                examples: [
                  { rowIndex: 0, line: 12, headers: ["x"], values: ["a"], label: "a" },
                  { rowIndex: 1, line: 13, headers: ["x"], values: ["b"], label: "b" },
                ],
              },
            ],
          },
        ],
      },
    ];
    assert.strictEqual(countOutcomeStoreLeaves(domains), 3);
  });

  it("mapLastRun returns all-green snapshot with empty failures", () => {
    const snapshot = buildSessionRunSnapshot({
      timestamp: 1,
      stage: "dev",
      mode: "sequential",
      scopeLabels: ["all tests"],
      projectDir: "/proj",
      exitCode: 0,
      status: "completed",
      summary: { passed: 3, failed: 0, skipped: 0, total: 3, source: "trx" },
      failedScenarios: [],
      evidence: [],
      trxPath: "TestResults/bdd-pilot-1.trx",
      outputBuffer: "",
    });

    const dto = mapLastRun(snapshot);
    assert.strictEqual(dto.status, "completed");
    assert.strictEqual(dto.summary.failed, 0);
    assert.deepStrictEqual(dto.failedScenarios, []);
    assert.deepStrictEqual(dto.diagnostics, []);
    assert.strictEqual(dto.trxPath, path.resolve("/proj", "TestResults/bdd-pilot-1.trx"));
  });

  it("mapLastRun maps canceled status", () => {
    const snapshot = buildSessionRunSnapshot({
      timestamp: 1,
      stage: "dev",
      mode: "sequential",
      scopeLabels: ["@smoke (tag)"],
      projectDir: "/proj",
      exitCode: null,
      status: "canceled",
      summary: { passed: 1, failed: 0, skipped: 0, total: 1 },
      failedScenarios: [],
      evidence: [{ kind: "screenshot", path: "/proj/evidence/a.png" }],
      outputBuffer: "",
    });

    assert.strictEqual(mapLastRun(snapshot).status, "canceled");
  });

  it("mapHistoryEntry sanitizes scenario error messages", () => {
    const entry: RunHistoryEntry = {
      id: "run-1",
      timestamp: 1,
      stage: "dev",
      mode: "sequential",
      passed: 0,
      failed: 1,
      skipped: 0,
      total: 1,
      scenarios: [
        {
          featurePath: "/proj/Features/A.feature",
          scenarioLine: 3,
          scenarioName: "Fail",
          outcome: "failed",
          errorMessage: "password=secret",
        },
      ],
      trxPath: "/proj/TestResults/bdd-pilot-1.trx",
    };

    const dto = mapHistoryEntry(entry);
    assert.match(dto.scenarios[0].errorMessage ?? "", /REDACTED/);
    assert.strictEqual(dto.trxPath, "/proj/TestResults/bdd-pilot-1.trx");
  });

  it("mapHistoryEntry includes runKind when present and omits when absent", () => {
    const withKind: RunHistoryEntry = {
      id: "run-2",
      timestamp: 2,
      stage: "test",
      mode: "parallel",
      runKind: "debug",
      passed: 1,
      failed: 0,
      skipped: 0,
      total: 1,
      scenarios: [],
    };
    const withoutKind: RunHistoryEntry = {
      id: "run-3",
      timestamp: 3,
      stage: "test",
      mode: "parallel",
      passed: 1,
      failed: 0,
      skipped: 0,
      total: 1,
      scenarios: [],
    };
    assert.strictEqual(mapHistoryEntry(withKind).runKind, "debug");
    assert.strictEqual(mapHistoryEntry(withoutKind).runKind, undefined);
  });

  it("maps publication only for a coherent pair and omits it on legacy entries", () => {
    const accepted: RunHistoryEntry = {
      id: "run-accepted",
      timestamp: 4,
      stage: "test",
      mode: "parallel",
      passed: 1,
      failed: 0,
      skipped: 0,
      total: 1,
      scenarios: [],
      publication: "accepted",
      source: "cucumber",
      authority: "cucumber",
      acceptanceReason: "cucumber-during-run",
      authorityPath: "TestResults/cucumber.json",
    };
    const partial: RunHistoryEntry = {
      ...accepted,
      id: "run-partial",
      publication: "partial-live",
      source: undefined,
      authority: undefined,
      acceptanceReason: undefined,
    };
    const contradictory: RunHistoryEntry = {
      ...accepted,
      id: "run-bad",
      source: "merged",
      authority: "cucumber",
    };
    const legacy: RunHistoryEntry = {
      id: "run-legacy",
      timestamp: 5,
      stage: "test",
      mode: "parallel",
      passed: 1,
      failed: 0,
      skipped: 0,
      total: 1,
      scenarios: [],
    };

    const acceptedDto = mapHistoryEntry(accepted);
    assert.strictEqual(acceptedDto.publication, "accepted");
    assert.strictEqual(acceptedDto.source, "cucumber");
    assert.strictEqual(JSON.stringify(acceptedDto).includes("authorityPath"), false);

    const partialDto = mapHistoryEntry(partial);
    assert.strictEqual(partialDto.publication, "partial-live");
    assert.strictEqual(partialDto.source, undefined);

    assert.strictEqual(mapHistoryEntry(contradictory).publication, undefined);
    assert.strictEqual(mapHistoryEntry(contradictory).source, undefined);
    assert.strictEqual(mapHistoryEntry(legacy).publication, undefined);
    assert.strictEqual(mapHistoryEntry(legacy).source, undefined);

    const approximate: RunHistoryEntry = {
      ...accepted,
      id: "run-approx",
      source: "trx",
      authority: "trx",
      acceptanceReason: "trx-usable",
      reason: "row-unmodified",
      precision: "approximate",
    };
    const approximateDto = mapHistoryEntry(approximate);
    assert.strictEqual(approximateDto.publication, "accepted");
    assert.strictEqual(approximateDto.source, "trx");
    assert.strictEqual("precision" in approximateDto, false);
    assert.strictEqual("reason" in approximateDto, false);

    const snapshot = buildSessionRunSnapshot({
      timestamp: 6,
      stage: "test",
      mode: "parallel",
      scopeLabels: [],
      projectDir: "/tmp/proj",
      exitCode: 0,
      status: "canceled",
      summary: { passed: 1, failed: 0, skipped: 0, total: 1 },
      failedScenarios: [],
      evidence: [],
      publication: "partial-live",
      outputBuffer: "",
    });
    const last = mapLastRun(snapshot);
    assert.strictEqual(last.publication, "partial-live");
    assert.strictEqual(last.summary.source, undefined);
    const roundTrip = JSON.parse(JSON.stringify(last)) as typeof last;
    assert.strictEqual(roundTrip.publication, "partial-live");
    assert.strictEqual(roundTrip.summary.source, undefined);
  });

  it("mapRunHistory returns deep copies", () => {
    const entries: RunHistoryEntry[] = [
      {
        id: "run-1",
        timestamp: 1,
        stage: "dev",
        mode: "sequential",
        passed: 1,
        failed: 0,
        skipped: 0,
        total: 1,
        scenarios: [],
      },
    ];
    const first = mapRunHistory(entries);
    first[0].passed = 99;
    const second = mapRunHistory(entries);
    assert.strictEqual(second[0].passed, 1);
  });

  it("mapLastRun deep copy is independent", () => {
    const snapshot = buildSessionRunSnapshot({
      timestamp: 1,
      stage: "dev",
      mode: "sequential",
      scopeLabels: ["all tests"],
      projectDir: "/proj",
      exitCode: 0,
      status: "completed",
      summary: { passed: 1, failed: 0, skipped: 0, total: 1 },
      failedScenarios: [],
      evidence: [],
      outputBuffer: "",
    });
    const first = mapLastRun(snapshot);
    first.scopeLabels.push("extra");
    const second = mapLastRun(snapshot);
    assert.deepStrictEqual(second.scopeLabels, ["all tests"]);
  });

  it("emits project context only when the key and label are portable", () => {
    const base: RunHistoryEntry = {
      id: "e0123456789abcdef",
      timestamp: 9,
      stage: "test",
      mode: "parallel",
      passed: 1,
      failed: 0,
      skipped: 0,
      total: 1,
      scenarios: [],
    };
    const legacy = mapHistoryEntry(base);
    assert.strictEqual(legacy.projectKey, undefined);
    assert.strictEqual(legacy.projectLabel, undefined);
    assert.strictEqual(legacy.origin, undefined);

    const emitted = mapHistoryEntry({
      ...base,
      projectKey: "aaaaaaaaaaaaaaaa/src/A.csproj",
      projectLabel: "A.csproj",
      origin: "testExplorer",
    });
    assert.strictEqual(emitted.projectKey, "aaaaaaaaaaaaaaaa/src/A.csproj");
    assert.strictEqual(emitted.projectLabel, "A.csproj");
    assert.strictEqual(emitted.origin, "testExplorer");

    const rejected = mapHistoryEntry({
      ...base,
      projectKey: "/abs/A.csproj",
      projectLabel: "dir/A.csproj",
      origin: "mcp" as RunHistoryEntry["origin"],
    });
    assert.strictEqual(rejected.projectKey, undefined);
    assert.strictEqual(rejected.projectLabel, undefined);
    assert.strictEqual(rejected.origin, undefined);

    const snapshot = buildSessionRunSnapshot({
      timestamp: 9,
      stage: "test",
      mode: "parallel",
      scopeLabels: ["all tests"],
      projectDir: "/proj",
      exitCode: 0,
      status: "completed",
      summary: { passed: 1, failed: 0, skipped: 0, total: 1 },
      failedScenarios: [],
      evidence: [],
      outputBuffer: "",
      executionId: "e0123456789abcdef",
      projectKey: "aaaaaaaaaaaaaaaa/A.csproj",
      projectLabel: "A.csproj",
    });
    const last = mapLastRun(snapshot);
    assert.strictEqual(last.projectKey, "aaaaaaaaaaaaaaaa/A.csproj");
    assert.strictEqual(last.projectLabel, "A.csproj");
    assert.strictEqual((last as { executionId?: string }).executionId, undefined);

    const timed = mapHistoryEntry({
      ...base,
      intervals: [{ kind: "test-process", status: "measured", durationMs: 12 }],
      unattributedMs: 3,
    });
    assert.strictEqual((timed as { intervals?: unknown }).intervals, undefined);
    assert.strictEqual((timed as { unattributedMs?: unknown }).unattributedMs, undefined);
  });

  it("toAbsolutePath resolves relative trx paths", () => {
    assert.strictEqual(
      toAbsolutePath("TestResults/a.trx", "/proj"),
      path.resolve("/proj", "TestResults/a.trx"),
    );
    assert.strictEqual(toAbsolutePath("/abs/a.trx"), "/abs/a.trx");
  });
});
