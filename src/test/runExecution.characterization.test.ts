import * as assert from "assert";
import * as fs from "fs";
import { createRequire } from "module";
import * as os from "os";
import * as path from "path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { DEFAULT_SETTINGS } from "../core/config/types";
import {
  readLastFailureArtifact,
  resolveLastFailureLogPath,
} from "../core/diagnostics/lastFailureArtifact";
import { formatRunTargetScopeLabels } from "../core/diagnostics/aiFailureContext";
import { discoverDomains } from "../core/gherkin/discovery";
import { DomainGroup, FeatureInfo, OutlineExample, ScenarioInfo } from "../core/gherkin/model";
import { featureClassName, sanitizeIdentifier } from "../core/runner/filterBuilder";
import { RunHistoryEntry, scenarioHistoryKey } from "../core/results/runHistory";
import { RunTarget } from "../core/runner/runTarget";
import { outlineRowKey } from "../core/runner/runScope";
import type { RunCallbacks, RunRequest as DotnetRunRequest, RunResult } from "../core/runner/dotnetTest";
import { mapHistoryEntry, mapLastRun } from "../api/pilotRunApiMapper";
import { parseTrx } from "../core/results/trxParser";
import { OutcomeStore } from "../providers/outcomeStore";
import type { RunRequest, RunService } from "../providers/runService";

/**
 * Characterization of the current `RunService.runExecution` orchestration.
 *
 * The VS Code extension host and `dotnet test` are replaced in this process only.
 * Production modules are not patched on disk.
 */

const nodeRequire = createRequire(__filename);
const STDOUT_SECRET = "stdout-secret-value";
const STDERR_SECRET = "stderr-secret-value";
const ENV_SECRET = "env-only-secret-value";
const TRX_SECRET = "trx-error-secret";

type RunServiceCtor = new (loadPersisted?: () => RunHistoryEntry[]) => RunService;

type ScriptMode = "complete" | "abort-before" | "abort-during" | "abort-during-with-trx" | "throw";

interface Script {
  mode: ScriptMode;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  forced?: boolean;
  trxXml?: string;
  /** Resolved by the test. The planned script is snapshotted so a later run can finish first. */
  gate?: Promise<void>;
}

interface DotnetTestExports {
  runDotnetTest: (
    req: DotnetRunRequest,
    callbacks: RunCallbacks,
    signal: AbortSignal,
  ) => Promise<RunResult>;
  buildArgs: (req: DotnetRunRequest) => string[];
  resolveTrxPath: (req: DotnetRunRequest) => string;
  __bddPilotRunShim?: boolean;
}

interface RequireFn {
  (this: unknown, id: string): unknown;
}

interface NodeModuleWithRequire {
  prototype: { require: RequireFn };
}

class TestEventEmitter<T> {
  private readonly listeners = new Set<(value: T) => void>();

  readonly event = (listener: (value: T) => void): { dispose: () => void } => {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  };

  fire(value: T): void {
    for (const listener of [...this.listeners]) {
      listener(value);
    }
  }

  dispose(): void {
    this.listeners.clear();
  }
}

const vscodeMock = {
  EventEmitter: TestEventEmitter,
  workspace: {
    workspaceFolders: undefined as { uri: { fsPath: string } }[] | undefined,
  },
  window: {
    showWarningMessage: async () => undefined,
    showErrorMessage: async () => undefined,
    showInformationMessage: async () => undefined,
  },
  debug: { startDebugging: async () => false },
  extensions: { getExtension: () => undefined },
  TestMessage: class TestMessage {
    constructor(readonly message: string) {}
  },
  Location: class Location {
    constructor(
      readonly uri: unknown,
      readonly position: unknown,
    ) {}
  },
  Uri: { file: (fsPath: string) => ({ fsPath, path: fsPath }) },
  Position: class Position {
    constructor(
      readonly line: number,
      readonly character: number,
    ) {}
  },
};

let RunServiceCtor: RunServiceCtor | undefined;
let originalRequire: RequireFn | undefined;
let script: Script = { mode: "complete" };
let signalAbortedAtEntry = false;
let lastDotnetFilter: string | undefined;
let lastExtraEnv: Record<string, string> | undefined;
const tempDirs: string[] = [];

function installHost(): void {
  if (originalRequire) {
    return;
  }
  const Module = nodeRequire("module") as NodeModuleWithRequire;
  originalRequire = Module.prototype.require;
  const original = originalRequire;
  Module.prototype.require = function (this: unknown, id: string): unknown {
    if (id === "vscode") {
      return vscodeMock;
    }
    const loaded = original.call(this, id);
    return shimDotnetTest(loaded);
  };
}

function shimDotnetTest(loaded: unknown): unknown {
  if (!loaded || typeof loaded !== "object") {
    return loaded;
  }
  const mod = loaded as DotnetTestExports;
  if (mod.__bddPilotRunShim) {
    return loaded;
  }
  if (
    typeof mod.runDotnetTest !== "function" ||
    typeof mod.buildArgs !== "function" ||
    typeof mod.resolveTrxPath !== "function"
  ) {
    return loaded;
  }
  mod.runDotnetTest = (req, callbacks, signal) => simulateDotnetTest(mod, req, callbacks, signal);
  mod.__bddPilotRunShim = true;
  return loaded;
}

function simulateDotnetTest(
  mod: DotnetTestExports,
  req: DotnetRunRequest,
  callbacks: RunCallbacks,
  signal: AbortSignal,
): Promise<RunResult> {
  const planned = script;
  signalAbortedAtEntry = signal.aborted;
  lastDotnetFilter = req.filter;
  lastExtraEnv = req.extraEnv;
  const args = mod.buildArgs(req);
  callbacks.onStart?.(`${req.dotnetPath} ${args.join(" ")}`);
  const trxPath = mod.resolveTrxPath(req);

  return (async () => {
    if (planned.mode === "throw") {
      throw new Error("runner failed before a result");
    }

    if (planned.mode === "abort-before") {
      return {
        exitCode: null,
        canceled: true,
        forced: planned.forced,
        trxPath,
      };
    }

    if (planned.gate) {
      await planned.gate;
    }

    if (planned.stdout) {
      callbacks.onStdout?.(planned.stdout);
    }
    if (planned.stderr) {
      callbacks.onStderr?.(planned.stderr);
    }

    const canceled = planned.mode === "abort-during" || planned.mode === "abort-during-with-trx";
    if (planned.trxXml && (planned.mode === "complete" || planned.mode === "abort-during-with-trx")) {
      fs.mkdirSync(path.dirname(trxPath), { recursive: true });
      fs.writeFileSync(trxPath, planned.trxXml, "utf8");
    }

    return {
      exitCode: planned.exitCode ?? (canceled ? null : 0),
      canceled,
      forced: planned.forced,
      trxPath,
    };
  })();
}

let fixtureProjectDir = "";

function createProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdd-pilot-runexec-"));
  fixtureProjectDir = dir;
  tempDirs.push(dir);
  fs.writeFileSync(
    path.join(dir, "Orders.csproj"),
    `<Project><PropertyGroup><RootNamespace>Sample</RootNamespace></PropertyGroup><ItemGroup><PackageReference Include="Reqnroll" Version="2.4.1" /></ItemGroup></Project>`,
    "utf8",
  );
  return dir;
}

function feature(projectDir: string): FeatureInfo {
  return {
    name: "Orders",
    filePath: path.join(projectDir, "Features", "Orders.feature"),
    tags: [],
    scenarios: [],
  };
}

function placeOrder(): ScenarioInfo {
  return { name: "Place order", tags: [], line: 12, isOutline: false };
}

function addItem(): ScenarioInfo {
  return { name: "Add item", tags: [], line: 8, isOutline: true };
}

function widgetRow(): OutlineExample {
  return {
    rowIndex: 1,
    line: 15,
    headers: ["sku"],
    values: ["widget"],
    label: "sku=widget",
  };
}

function scenarioTarget(projectDir: string): RunTarget {
  return { kind: "scenario", feature: feature(projectDir), scenario: placeOrder() };
}

const PROJECT_KEY = "orders/Orders.csproj";

function domainsForScenario(target: RunTarget): DomainGroup[] {
  if (target.kind !== "scenario") {
    return [];
  }
  return [{ name: "Orders", features: [{ ...target.feature, scenarios: [target.scenario] }] }];
}

function rerunLabel(runService: RunService, target?: RunTarget, projectKey?: string): string {
  const decision = runService.decideSessionRerun(
    target ? domainsForScenario(target) : [],
    projectKey,
    DEFAULT_SETTINGS.filterMapping,
  );
  return decision.kind === "unavailable" ? decision.reason : decision.kind;
}

function domainsFromTargets(targets: RunTarget[]): DomainGroup[] {
  const features = new Map<string, FeatureInfo>();
  for (const target of targets) {
    if (target.kind !== "scenario" && target.kind !== "outlineRow" && target.kind !== "feature") {
      continue;
    }
    const current = features.get(target.feature.filePath) ?? { ...target.feature, scenarios: [] as ScenarioInfo[] };
    if (target.kind === "scenario" || target.kind === "outlineRow") {
      const existing = current.scenarios.find((scenario) => scenario.line === target.scenario.line && scenario.name === target.scenario.name);
      if (!existing) {
        current.scenarios.push({
          ...target.scenario,
          ...(target.kind === "outlineRow" ? { isOutline: true, examples: [target.example] } : {}),
        });
      } else if (target.kind === "outlineRow") {
        existing.isOutline = true;
        existing.examples = [...(existing.examples ?? []), target.example];
      }
    }
    features.set(target.feature.filePath, current);
  }
  return features.size === 0 ? [] : [{ name: "Orders", features: [...features.values()] }];
}

function executionRequest(
  projectDir: string,
  targets: RunTarget[],
  overrides: Partial<RunRequest> = {},
): RunRequest {
  return {
    targets,
    stage: "test",
    mode: "parallel",
    settings: { ...DEFAULT_SETTINGS },
    projectDir,
    testTarget: path.join(projectDir, "Orders.csproj"),
    domains: domainsFromTargets(targets),
    locale: "en",
    totalExpected: 1,
    ...overrides,
  };
}

function trxDocument(resultsXml: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">
  <TestDefinitions>
    <UnitTest id="place-order"><TestMethod className="Sample.Features.OrdersFeature" name="PlaceOrder" codeBase="${fixtureProjectDir}/bin/Orders.dll" /></UnitTest>
    <UnitTest id="add-item"><TestMethod className="Sample.Features.OrdersFeature" name="AddItem" codeBase="${fixtureProjectDir}/bin/Orders.dll" /></UnitTest>
  </TestDefinitions>
  <Results>
    ${resultsXml}
  </Results>
</TestRun>`;
}

function unitResult(input: {
  testName: string;
  outcome: "Passed" | "Failed" | "Skipped";
  duration?: string;
  message?: string;
  testId?: string;
}): string {
  const duration = input.duration ? ` duration="${input.duration}"` : "";
  const testName = input.testName.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const testId =
    input.testId ??
    (input.testName.startsWith("OrdersFeature.PlaceOrder")
      ? "place-order"
      : input.testName.startsWith("OrdersFeature.AddItem")
        ? "add-item"
        : "missing");
  const body = input.message
    ? `<Output><ErrorInfo><Message>${input.message}</Message></ErrorInfo></Output>`
    : "";
  return `<UnitTestResult testId="${testId}" testName="${testName}" outcome="${input.outcome}"${duration}>${body}</UnitTestResult>`;
}

function passedPlaceOrderTrx(): string {
  return trxDocument(
    unitResult({
      testName: "OrdersFeature.PlaceOrder",
      outcome: "Passed",
      duration: "00:00:01.2500000",
    }),
  );
}

function expectNoSecret(value: unknown, secret: string): void {
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  assert.strictEqual(typeof serialized, "string");
  assert.ok(!serialized.includes(secret));
}

function service(): RunService {
  if (!RunServiceCtor) {
    throw new Error("RunService host was not installed");
  }
  return new RunServiceCtor();
}

describe("RunService.runExecution characterization", { concurrency: false }, () => {
  before(async () => {
    installHost();
    const loaded = nodeRequire("../providers/runService") as typeof import("../providers/runService");
    RunServiceCtor = loaded.RunService;
  });

  after(() => {
    const Module = nodeRequire("module") as NodeModuleWithRequire;
    if (originalRequire) {
      Module.prototype.require = originalRequire;
    }
  });

  beforeEach(() => {
    script = { mode: "complete" };
    signalAbortedAtEntry = false;
    lastDotnetFilter = undefined;
    lastExtraEnv = undefined;
  });

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("records a passed scenario, the Reqnroll filter, duration, and history", async () => {
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    script = { mode: "complete", exitCode: 0, trxXml: passedPlaceOrderTrx() };
    const runService = service();
    const historyEvents: string[] = [];
    const completed: number[] = [];
    runService.onHistoryChanged((entries) => {
      historyEvents.push(entries[entries.length - 1]?.id ?? "");
    });
    runService.onRunCompleted(() => {
      completed.push(1);
    });

    const result = await runService.runExecution(executionRequest(projectDir, [target]));

    const entry = result.historyEntry;
    assert.ok(entry);
    assert.strictEqual(result.canceled, false);
    assert.strictEqual(result.exitCode, 0);
    assert.strictEqual(result.summary?.source, "trx");
    assert.strictEqual(result.summary?.passed, 1);
    assert.strictEqual(result.summary?.failed, 0);
    assert.strictEqual(result.summary?.total, 1);
    assert.strictEqual(result.summary?.results[0]?.outcome, "passed");
    assert.strictEqual(result.summary?.results[0]?.durationMs, 1250);
    assert.strictEqual(entry.filter, "(FeatureTitle=Orders&Description=Place order)");
    assert.strictEqual(lastDotnetFilter, entry.filter);
    assert.strictEqual(entry.scopeLabel, "Orders.feature · Place order (scenario)");
    assert.strictEqual(entry.scopeLabel, formatRunTargetScopeLabels([target]).join(" | "));
    assert.strictEqual(entry.stage, "test");
    assert.strictEqual(entry.mode, "parallel");
    assert.strictEqual(entry.runKind, "run");
    assert.strictEqual(entry.status, "completed");
    assert.strictEqual(entry.passed, 1);
    assert.strictEqual(entry.failed, 0);
    assert.strictEqual(entry.skipped, 0);
    assert.strictEqual(entry.total, 1);
    assert.ok(entry.durationMs !== undefined && entry.durationMs >= 0 && entry.durationMs < 10_000);
    assert.match(entry.id, /^e[0-9a-f]{16}$/);
    assert.ok(entry.trxPath?.endsWith(`bdd-pilot-${entry.id}.trx`));
    assert.strictEqual(entry.scenarios.length, 1);
    const scenario = entry.scenarios[0];
    assert.ok(scenario);
    assert.strictEqual(scenario.featurePath, target.kind === "scenario" ? target.feature.filePath : "");
    assert.strictEqual(scenario.scenarioLine, 12);
    assert.strictEqual(scenario.scenarioName, "Place order");
    assert.strictEqual(scenario.outcome, "passed");
    assert.strictEqual(scenario.durationMs, 1250);
    assert.strictEqual(
      entry.intervals?.find((item) => item.kind === "result-read")?.status,
      "measured",
    );
    assert.strictEqual(
      scenarioHistoryKey(scenario.featurePath, scenario.scenarioLine, scenario.scenarioName),
      `${scenario.featurePath}::12::Place order`,
    );
    assert.ok(entry.trxPath && path.isAbsolute(entry.trxPath) && fs.existsSync(entry.trxPath));
    const command = runService.getLastEffectiveDotnetCommand();
    assert.ok(command?.commandLine.includes("--filter"));
    assert.ok(command?.commandLine.includes("(FeatureTitle=Orders&Description=Place order)"));
    assert.strictEqual(runService.getHistory().length, 1);
    assert.strictEqual(runService.getHistory()[0], entry);
    assert.deepStrictEqual(historyEvents, [entry.id]);
    assert.strictEqual(completed.length, 1);
    assert.strictEqual(runService.getLastRunSnapshot()?.status, "completed");
    assert.strictEqual(runService.getLastRunSnapshot()?.summary.passed, 1);
    assert.strictEqual(rerunLabel(runService), "no-failure");
    assert.strictEqual(runService.getLastFailedRunSnapshot(), undefined);
  });

  it("records a failed scenario outcome, duration, and the parsed error", async () => {
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    const errorMessage = "Expected 401 but got 200";
    script = {
      mode: "complete",
      exitCode: 1,
      trxXml: trxDocument(
        unitResult({
          testName: "OrdersFeature.PlaceOrder",
          outcome: "Failed",
          duration: "00:00:00.5000000",
          message: errorMessage,
        }),
      ),
    };

    const runService = service();
    const result = await runService.runExecution(
      executionRequest(projectDir, [target], { projectKey: PROJECT_KEY }),
    );
    const entry = result.historyEntry;
    assert.ok(entry);
    assert.strictEqual(result.exitCode, 1);
    assert.strictEqual(result.canceled, false);
    assert.strictEqual(entry.status, "completed");
    assert.strictEqual(entry.passed, 0);
    assert.strictEqual(entry.failed, 1);
    assert.strictEqual(entry.total, 1);
    assert.strictEqual(entry.filter, "(FeatureTitle=Orders&Description=Place order)");
    const scenario = entry.scenarios[0];
    assert.ok(scenario);
    assert.strictEqual(scenario.outcome, "failed");
    assert.strictEqual(scenario.durationMs, 500);
    assert.strictEqual(scenario.errorMessage, errorMessage);
    assert.strictEqual(scenario.scenarioLine, 12);
    assert.strictEqual(scenario.scenarioName, "Place order");

    const failed = runService.getLastFailedRunSnapshot();
    assert.ok(failed);
    assert.strictEqual(failed.exitCode, 1);
    assert.strictEqual(failed.summary.failed, 1);
    assert.strictEqual(failed.failedScenarios[0]?.errorMessage, errorMessage);
    assert.strictEqual(failed.filter, "(FeatureTitle=Orders&Description=Place order)");
    assert.strictEqual(rerunLabel(runService, target, PROJECT_KEY), "resolved-intent");
    assert.strictEqual(
      runService.decideSessionRerun([], PROJECT_KEY, DEFAULT_SETTINGS.filterMapping).kind,
      "unavailable",
    );
    assert.strictEqual(runService.getLastRunSnapshot()?.failedScenarios[0]?.errorMessage, errorMessage);
    assert.strictEqual(runService.getLastRunSnapshot()?.status, "completed");
    const artifact = readLastFailureArtifact(projectDir);
    assert.ok(artifact);
    assert.strictEqual(artifact.summary.failed, 1);
    assert.strictEqual(artifact.filter, "(FeatureTitle=Orders&Description=Place order)");
  });

  it("stores an unmatched TRX row as testName at line 0", async () => {
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    const errorMessage = "boom";
    script = {
      mode: "complete",
      exitCode: 1,
      trxXml: trxDocument(
        unitResult({
          testName: "HelperTests.TotallyDifferent",
          outcome: "Failed",
          duration: "00:00:00.5000000",
          message: errorMessage,
        }),
      ),
    };
    const runService = service();

    const result = await runService.runExecution(
      executionRequest(projectDir, [target], { projectKey: PROJECT_KEY }),
    );
    assert.deepStrictEqual(result.historyEntry?.scenarios, []);
    const residue = result.historyEntry?.reconciliation?.residue.find((item) => item.displayName === "HelperTests.TotallyDifferent");
    assert.strictEqual(residue?.attribution, "unattributed");
    assert.strictEqual(residue?.outcome, "failed");
    assert.strictEqual(residue?.errorMessage, errorMessage);
    assert.strictEqual(result.historyEntry?.failed, 1);
    assert.strictEqual(rerunLabel(runService, target, PROJECT_KEY), "partial-attribution");
    assert.strictEqual(result.historyEntry?.filter, "(FeatureTitle=Orders&Description=Place order)");
  });

  it("keeps only matched scenarios when another TRX row does not match", async () => {
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    script = {
      mode: "complete",
      exitCode: 1,
      trxXml: trxDocument(
        [
          unitResult({
            testName: "OrdersFeature.PlaceOrder",
            outcome: "Passed",
            duration: "00:00:01.2500000",
          }),
          unitResult({
            testName: "HelperTests.TotallyDifferent",
            outcome: "Failed",
            duration: "00:00:00.2500000",
            message: "unmatched boom",
          }),
        ].join(""),
      ),
    };
    const runService = service();

    const result = await runService.runExecution(
      executionRequest(projectDir, [target], { projectKey: PROJECT_KEY }),
    );

    assert.strictEqual(result.summary?.results.length, 2);
    assert.strictEqual(result.historyEntry?.scenarios.length, 1);
    assert.strictEqual(result.historyEntry?.scenarios[0]?.scenarioName, "Place order");
    assert.strictEqual(result.historyEntry?.scenarios[0]?.outcome, "passed");
    assert.strictEqual(result.historyEntry?.passed, 1);
    assert.strictEqual(result.historyEntry?.failed, 1);
    assert.strictEqual(rerunLabel(runService, target, PROJECT_KEY), "partial-attribution");
  });

  it("drops the previous rerun target when a later failure does not match", async () => {
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    const runService = service();
    script = {
      mode: "complete",
      exitCode: 1,
      trxXml: trxDocument(
        unitResult({
          testName: "OrdersFeature.PlaceOrder",
          outcome: "Failed",
          duration: "00:00:00.5000000",
          message: "first",
        }),
      ),
    };
    await runService.runExecution(executionRequest(projectDir, [target], { projectKey: PROJECT_KEY }));
    assert.strictEqual(rerunLabel(runService, target, PROJECT_KEY), "resolved-intent");

    script = {
      mode: "complete",
      exitCode: 1,
      trxXml: trxDocument(
        unitResult({
          testName: "HelperTests.TotallyDifferent",
          outcome: "Failed",
          message: "second",
        }),
      ),
    };
    await runService.runExecution(executionRequest(projectDir, [target], { projectKey: PROJECT_KEY }));

    assert.strictEqual(rerunLabel(runService, target, PROJECT_KEY), "partial-attribution");
  });

  it("records an outline row on the scenario identity and the row filter", async () => {
    const projectDir = createProject();
    const orders = feature(projectDir);
    const scenario = addItem();
    const example = widgetRow();
    const target: RunTarget = { kind: "outlineRow", feature: orders, scenario, example };
    script = {
      mode: "complete",
      exitCode: 0,
      trxXml: trxDocument(
        unitResult({
          testName: 'Add item(sku: "widget")',
          testId: "add-item",
          outcome: "Passed",
          duration: "00:00:01.2500000",
        }),
      ),
    };

    const runService = service();
    const result = await runService.runExecution(executionRequest(projectDir, [target]));
    const recorded = result.historyEntry?.scenarios[0];
    assert.ok(recorded);
    assert.strictEqual(
      result.historyEntry?.filter,
      "(FullyQualifiedName~OrdersFeature.AddItem&DisplayName~sku: %22widget%22)",
    );
    assert.strictEqual(
      lastDotnetFilter,
      "(FullyQualifiedName~OrdersFeature.AddItem&DisplayName~sku: %22widget%22)",
    );
    const commandLine = runService.getLastEffectiveDotnetCommand()?.commandLine ?? "";
    assert.ok(commandLine.includes("DisplayName~sku: %22widget%22"));
    assert.ok(commandLine.includes("FullyQualifiedName~OrdersFeature.AddItem"));
    assert.strictEqual(recorded.featurePath, orders.filePath);
    assert.strictEqual(recorded.scenarioLine, 8);
    assert.notStrictEqual(recorded.scenarioLine, example.line);
    assert.strictEqual(recorded.scenarioName, "Add item");
    assert.strictEqual(recorded.rowIndex, 1);
    assert.ok(recorded.rowFingerprint);
    assert.strictEqual(recorded.outcome, "passed");
    assert.strictEqual(recorded.durationMs, 1250);
    assert.strictEqual(
      scenarioHistoryKey(recorded.featurePath, recorded.scenarioLine, recorded.scenarioName),
      `${orders.filePath}::8::Add item`,
    );
    assert.notStrictEqual(
      scenarioHistoryKey(recorded.featurePath, recorded.scenarioLine, recorded.scenarioName),
      outlineRowKey(orders, scenario, example.rowIndex),
    );
    assert.strictEqual(
      result.historyEntry?.scopeLabel,
      "Orders.feature · Add item — sku=widget (outline row)",
    );
  });

  it("reloads persisted history and records rawFilter, counts, and duration", async () => {
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    script = { mode: "complete", exitCode: 0, trxXml: passedPlaceOrderTrx() };
    const first = service();
    const firstResult = await first.runExecution(executionRequest(projectDir, [target]));
    assert.ok(firstResult.historyEntry);
    if (!RunServiceCtor) {
      throw new Error("RunService host was not installed");
    }
    const saved = first.getHistory();
    const second = new RunServiceCtor(() => saved);

    assert.strictEqual(second.getHistory().length, 1);
    assert.strictEqual(second.getHistory()[0]?.id, firstResult.historyEntry.id);

    script = { mode: "complete", exitCode: 0, trxXml: passedPlaceOrderTrx() };
    const rawFilter = "FullyQualifiedName~Custom.Override";
    const secondResult = await second.runExecution(
      executionRequest(projectDir, [target], { rawFilter }),
    );

    assert.strictEqual(second.getHistory().length, 2);
    assert.strictEqual(second.getHistory()[0]?.id, firstResult.historyEntry.id);
    assert.strictEqual(secondResult.historyEntry?.filter, rawFilter);
    assert.strictEqual(lastDotnetFilter, rawFilter);
    assert.strictEqual(secondResult.historyEntry?.scopeLabel, "Orders.feature · Place order (scenario)");
    assert.strictEqual(secondResult.historyEntry?.passed, 1);
    assert.strictEqual(secondResult.historyEntry?.failed, 0);
    assert.strictEqual(secondResult.historyEntry?.scenarios[0]?.durationMs, 1250);
    assert.ok(second.getLastEffectiveDotnetCommand()?.commandLine.includes(rawFilter));
    assert.ok(
      !second.getLastEffectiveDotnetCommand()?.commandLine.includes("(FeatureTitle=Orders&Description=Place order)"),
    );
  });

  it("clears the failure snapshot and the rerun slot after a later pass", async () => {
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    const runService = service();
    script = {
      mode: "complete",
      exitCode: 1,
      trxXml: trxDocument(
        unitResult({
          testName: "OrdersFeature.PlaceOrder",
          outcome: "Failed",
          message: "first failure",
        }),
      ),
    };
    await runService.runExecution(executionRequest(projectDir, [target], { projectKey: PROJECT_KEY }));
    assert.ok(readLastFailureArtifact(projectDir));
    assert.strictEqual(rerunLabel(runService, target, PROJECT_KEY), "resolved-intent");

    script = { mode: "complete", exitCode: 0, trxXml: passedPlaceOrderTrx() };
    const result = await runService.runExecution(executionRequest(projectDir, [target]));

    assert.strictEqual(result.historyEntry?.scenarios[0]?.outcome, "passed");
    assert.strictEqual(runService.getHistory().length, 2);
    assert.strictEqual(runService.getLastFailedRunSnapshot(), undefined);
    assert.strictEqual(rerunLabel(runService, target, PROJECT_KEY), "no-failure");
    assert.strictEqual(readLastFailureArtifact(projectDir), undefined);
    assert.strictEqual(fs.existsSync(resolveLastFailureLogPath(projectDir)), false);
    assert.strictEqual(runService.getLastRunSnapshot()?.status, "completed");
    assert.strictEqual(runService.getLastRunSnapshot()?.summary.failed, 0);
  });

  it("does not seal when the runner throws before a result", async () => {
    const projectDir = createProject();
    const runService = service();
    script = { mode: "throw" };
    let completed = 0;
    const sub = runService.onRunCompleted(() => {
      completed += 1;
    });
    await assert.rejects(
      () => runService.runExecution(executionRequest(projectDir, [scenarioTarget(projectDir)])),
      /runner failed before a result/,
    );
    sub.dispose();
    assert.strictEqual(completed, 0);
    assert.strictEqual(runService.getHistory().length, 0);
    assert.strictEqual(runService.hasUnrecordedFinish(), false);
  });

  it("does not admit a run whose preflight is denied", async () => {
    const projectDir = createProject();
    const runService = service();
    let completed = 0;
    const sub = runService.onRunCompleted(() => {
      completed += 1;
    });
    const result = await runService.run(
      executionRequest(projectDir, [scenarioTarget(projectDir)], {
        stage: "prod",
        settings: { ...DEFAULT_SETTINGS, allowProductionRuns: false },
      }),
    );
    sub.dispose();
    assert.strictEqual(result.historyEntry, undefined);
    assert.strictEqual(result.startedAt, undefined);
    assert.strictEqual(completed, 0);
    assert.strictEqual(runService.getHistory().length, 0);
  });

  it("records no history when the run aborts before any result", async () => {
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    const runService = service();
    script = {
      mode: "complete",
      exitCode: 1,
      trxXml: trxDocument(
        unitResult({
          testName: "OrdersFeature.PlaceOrder",
          outcome: "Failed",
          message: "keep me",
        }),
      ),
    };
    await runService.runExecution(executionRequest(projectDir, [target], { projectKey: PROJECT_KEY }));
    const failedBefore = runService.getLastFailedRunSnapshot();
    const sessionBefore = runService.getLastRunSnapshot();
    assert.ok(failedBefore);
    assert.ok(sessionBefore);
    // createRunTrxFileName() is `bdd-pilot-${Date.now()}.trx`. Separate the calls so abort cannot reopen that file.
    await new Promise((resolve) => setTimeout(resolve, 5));

    const controller = new AbortController();
    controller.abort();
    script = { mode: "abort-before", forced: true };
    let historyEvents = 0;
    let completed = 0;
    const historySub = runService.onHistoryChanged(() => {
      historyEvents += 1;
    });
    const completedSub = runService.onRunCompleted(() => {
      completed += 1;
    });

    const result = await runService.runExecution(
      executionRequest(projectDir, [target], { signal: controller.signal }),
    );

    historySub.dispose();
    completedSub.dispose();
    assert.strictEqual(signalAbortedAtEntry, true);
    assert.strictEqual(result.canceled, true);
    assert.strictEqual(result.forced, true);
    assert.strictEqual(result.exitCode, null);
    assert.strictEqual(result.historyEntry, undefined);
    assert.strictEqual(result.summary, undefined);
    assert.strictEqual(runService.getHistory().length, 1);
    assert.strictEqual(runService.getHistory()[0]?.status, "completed");
    assert.strictEqual(historyEvents, 0);
    assert.strictEqual(completed, 1);
    assert.strictEqual(runService.getLastFailedRunSnapshot(), failedBefore);
    assert.deepStrictEqual(runService.getLastRunSnapshot(), sessionBefore);
    assert.strictEqual(rerunLabel(runService, target, PROJECT_KEY), "resolved-intent");
    assert.ok(result.outputBuffer.includes("[bdd-pilot]"));
    assert.ok(!result.outputBuffer.includes("Run canceled"));
  });

  it("records canceled history from live progress when no TRX is available", async () => {
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    script = {
      mode: "abort-during",
      stdout: "[xUnit.net 00:00:01.00] Passed OrdersFeature.PlaceOrder [10 ms]\n",
    };
    const runService = service();

    const result = await runService.runExecution(executionRequest(projectDir, [target]));
    const entry = result.historyEntry;
    assert.ok(entry);
    assert.strictEqual(result.canceled, true);
    assert.strictEqual(result.exitCode, null);
    assert.strictEqual(result.summary, undefined);
    assert.match(entry.id, /^e[0-9a-f]{16}$/);
    assert.strictEqual(entry.status, "canceled");
    assert.strictEqual(entry.passed, 1);
    assert.strictEqual(entry.failed, 0);
    assert.strictEqual(entry.skipped, 0);
    assert.strictEqual(entry.total, 1);
    assert.deepStrictEqual(entry.scenarios, []);
    assert.strictEqual(entry.filter, "(FeatureTitle=Orders&Description=Place order)");
    assert.ok(entry.durationMs !== undefined && entry.durationMs >= 0);
    assert.strictEqual(runService.getLastFailedRunSnapshot(), undefined);
    assert.strictEqual(rerunLabel(runService, target), "no-failure");
    assert.strictEqual(runService.getLastRunSnapshot()?.status, "canceled");
    assert.strictEqual(runService.getLastRunSnapshot()?.summary.passed, 1);
    assert.strictEqual(runService.getLastRunSnapshot()?.summary.total, 1);
    assert.deepStrictEqual(runService.getLastRunSnapshot()?.failedScenarios, []);
  });

  it("prefers the TRX summary over live counts when a canceled run still has results", async () => {
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    script = {
      mode: "abort-during-with-trx",
      stdout: "[xUnit.net 00:00:01.00] Passed OrdersFeature.PlaceOrder [10 ms]\n",
      trxXml: trxDocument(
        unitResult({
          testName: "OrdersFeature.PlaceOrder",
          outcome: "Failed",
          duration: "00:00:00.5000000",
          message: "canceled after failure",
        }),
      ),
    };
    const runService = service();

    const result = await runService.runExecution(executionRequest(projectDir, [target]));
    const entry = result.historyEntry;
    assert.ok(entry);
    assert.strictEqual(result.canceled, true);
    assert.strictEqual(result.summary?.failed, 1);
    assert.strictEqual(entry.status, "canceled");
    assert.strictEqual(entry.passed, 0);
    assert.strictEqual(entry.failed, 1);
    assert.strictEqual(entry.total, 1);
    assert.strictEqual(entry.scenarios.length, 1);
    assert.strictEqual(entry.scenarios[0]?.outcome, "failed");
    assert.strictEqual(entry.scenarios[0]?.durationMs, 500);
    assert.strictEqual(entry.scenarios[0]?.errorMessage, "canceled after failure");
    assert.strictEqual(runService.getLastFailedRunSnapshot(), undefined);
    assert.strictEqual(rerunLabel(runService, target), "canceled");
    assert.strictEqual(runService.getLastRunSnapshot()?.status, "canceled");
    assert.strictEqual(runService.getLastRunSnapshot()?.summary.failed, 1);
    assert.strictEqual(
      runService.getLastRunSnapshot()?.failedScenarios[0]?.errorMessage,
      "canceled after failure",
    );
  });

  it("does not keep a partial failure set for rerun", async () => {
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    const runService = service();
    script = {
      mode: "complete",
      exitCode: 1,
      trxXml: trxDocument(
        [
          unitResult({ testName: "OrdersFeature.PlaceOrder", outcome: "Failed", message: "known" }),
          unitResult({ testName: "HelperTests.TotallyDifferent", outcome: "Failed", message: "unknown" }),
        ].join(""),
      ),
    };
    await runService.runExecution(executionRequest(projectDir, [target], { projectKey: PROJECT_KEY }));
    assert.strictEqual(rerunLabel(runService, target, PROJECT_KEY), "partial-attribution");
  });

  it("repeats an opaque filter only when every recorded result failed", async () => {
    const projectDir = createProject();
    const runService = service();
    script = {
      mode: "complete",
      exitCode: 1,
      trxXml: trxDocument(
        unitResult({ testName: "HelperTests.TotallyDifferent", outcome: "Failed", message: "opaque" }),
      ),
    };
    await runService.runExecution(
      executionRequest(projectDir, [{ kind: "all" }], {
        rawFilter: "Category=smoke",
        projectKey: PROJECT_KEY,
      }),
    );
    const decision = runService.decideSessionRerun([], PROJECT_KEY, DEFAULT_SETTINGS.filterMapping);
    assert.deepStrictEqual(decision, { kind: "unavailable", reason: "partial-attribution" });
  });

  it("does not repeat an opaque filter when a result was skipped", async () => {
    const projectDir = createProject();
    const runService = service();
    script = {
      mode: "complete",
      exitCode: 1,
      trxXml: trxDocument(
        [
          unitResult({ testName: "HelperTests.One", outcome: "Failed", message: "no" }),
          unitResult({ testName: "HelperTests.Two", outcome: "Skipped" }),
        ].join(""),
      ),
    };
    await runService.runExecution(
      executionRequest(projectDir, [{ kind: "all" }], {
        rawFilter: "Category=smoke",
        projectKey: PROJECT_KEY,
      }),
    );
    assert.strictEqual(rerunLabel(runService, undefined, PROJECT_KEY), "partial-attribution");
  });

  it("does not install an opaque filter when the run is canceled", async () => {
    const projectDir = createProject();
    const runService = service();
    script = {
      mode: "abort-during-with-trx",
      trxXml: trxDocument(
        unitResult({ testName: "HelperTests.TotallyDifferent", outcome: "Failed", message: "stop" }),
      ),
    };
    await runService.runExecution(
      executionRequest(projectDir, [{ kind: "all" }], {
        rawFilter: "Category=smoke",
        projectKey: PROJECT_KEY,
      }),
    );
    assert.strictEqual(rerunLabel(runService, undefined, PROJECT_KEY), "canceled");
  });

  it("does not let a late abandoned finish replace a later invocation", async () => {
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    const runService = service();
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    script = {
      mode: "complete",
      exitCode: 1,
      gate,
      trxXml: trxDocument(
        unitResult({ testName: "OrdersFeature.PlaceOrder", outcome: "Failed", message: "late" }),
      ),
    };
    const first = runService.runExecution(
      executionRequest(projectDir, [target], { projectKey: PROJECT_KEY }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    script = { mode: "complete", exitCode: 0, trxXml: passedPlaceOrderTrx() };
    await runService.runExecution(executionRequest(projectDir, [target], { projectKey: PROJECT_KEY }));
    assert.strictEqual(rerunLabel(runService, target, PROJECT_KEY), "no-failure");
    release();
    const late = await first;
    assert.strictEqual(late.historyEntry?.failed, 1);
    assert.strictEqual(runService.getHistory().length, 2);
    assert.strictEqual(rerunLabel(runService, target, PROJECT_KEY), "no-failure");
  });

  it("replaces the rerun slot when a later invocation uses another project", async () => {
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    const runService = service();
    const other = "other/Other.csproj";
    script = {
      mode: "complete",
      exitCode: 1,
      trxXml: trxDocument(
        unitResult({ testName: "OrdersFeature.PlaceOrder", outcome: "Failed", message: "first" }),
      ),
    };
    await runService.runExecution(executionRequest(projectDir, [target], { projectKey: PROJECT_KEY }));
    assert.strictEqual(rerunLabel(runService, target, PROJECT_KEY), "resolved-intent");
    script = {
      mode: "complete",
      exitCode: 1,
      trxXml: trxDocument(
        unitResult({ testName: "OrdersFeature.PlaceOrder", outcome: "Failed", message: "second" }),
      ),
    };
    await runService.runExecution(executionRequest(projectDir, [target], { projectKey: other }));
    assert.strictEqual(rerunLabel(runService, target, PROJECT_KEY), "project-mismatch");
    assert.strictEqual(rerunLabel(runService, target, other), "resolved-intent");
  });

  it("redacts a TRX error before history, snapshots, and the public history DTO", async () => {
    const projectDir = createProject();
    fs.mkdirSync(path.join(projectDir, "config"), { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, "config", ".env.test"),
      `CLIENT_SECRET=${ENV_SECRET}\n`,
      "utf8",
    );
    const target = scenarioTarget(projectDir);
    const rawError = `CLIENT_SECRET=${TRX_SECRET} expected 401`;
    const storedError = "CLIENT_SECRET=***REDACTED*** expected 401";
    script = {
      mode: "complete",
      exitCode: 1,
      stdout: `password=${STDOUT_SECRET} while running\n`,
      stderr: `api_key=${STDERR_SECRET}\n`,
      trxXml: trxDocument(
        unitResult({
          testName: "OrdersFeature.PlaceOrder",
          outcome: "Failed",
          duration: "00:00:00.5000000",
          message: rawError,
        }),
      ),
    };
    const chunks: string[] = [];
    const runService = service();
    let persistedHistory: unknown;
    const historySub = runService.onHistoryChanged(() => {
      persistedHistory = runService.getHistory();
    });
    const result = await runService.runExecution(
      executionRequest(projectDir, [target], {
        onOutput: (chunk) => {
          chunks.push(chunk);
        },
      }),
    );
    historySub.dispose();

    assert.strictEqual(lastExtraEnv?.CLIENT_SECRET, ENV_SECRET);
    const output = result.outputBuffer;
    assert.strictEqual(chunks.join(""), output);
    assert.ok(output.includes("***REDACTED***"));
    assert.ok(!output.includes(STDOUT_SECRET));
    assert.ok(!output.includes(STDERR_SECRET));
    assert.ok(!output.includes(ENV_SECRET));
    assert.ok(output.includes("password="));
    assert.ok(output.includes("api_key="));
    expectNoSecret(output, TRX_SECRET);

    assert.ok(result.historyEntry);
    assert.strictEqual(result.historyEntry.scenarios[0]?.errorMessage, storedError);
    expectNoSecret(runService.getHistory(), TRX_SECRET);
    expectNoSecret(persistedHistory, TRX_SECRET);
    expectNoSecret(runService.getHistory(), STDOUT_SECRET);
    expectNoSecret(runService.getHistory(), STDERR_SECRET);
    expectNoSecret(runService.getHistory(), ENV_SECRET);

    const failure = runService.getLastFailedRunSnapshot();
    assert.ok(failure);
    assert.strictEqual(failure.failedScenarios[0]?.errorMessage, storedError);
    expectNoSecret(failure.failedScenarios, TRX_SECRET);
    expectNoSecret(failure.outputForAnalysis, TRX_SECRET);
    expectNoSecret(failure.outputForAnalysis, STDOUT_SECRET);
    expectNoSecret(failure.outputForAnalysis, STDERR_SECRET);
    expectNoSecret(failure.outputForAnalysis, ENV_SECRET);
    assert.ok(failure.outputForAnalysis.includes("***REDACTED***"));
    assert.strictEqual(failure.trxSummary?.results[0]?.errorMessage, rawError);

    const session = runService.getLastRunSnapshot();
    assert.ok(session);
    assert.strictEqual(session.failedScenarios[0]?.errorMessage, storedError);
    expectNoSecret(session, TRX_SECRET);
    expectNoSecret(session, STDOUT_SECRET);
    expectNoSecret(session, ENV_SECRET);

    const historyDto = mapHistoryEntry(result.historyEntry);
    const lastRunDto = mapLastRun(session);
    assert.strictEqual(historyDto.scenarios[0]?.errorMessage, storedError);
    assert.strictEqual(lastRunDto.failedScenarios[0]?.errorMessage, storedError);
    expectNoSecret(historyDto, TRX_SECRET);
    expectNoSecret(lastRunDto, TRX_SECRET);

    const artifact = readLastFailureArtifact(projectDir);
    assert.ok(artifact);
    const artifactText = fs.readFileSync(
      path.join(projectDir, "TestResults", "bdd-pilot-last-failure.json"),
      "utf8",
    );
    const logText = fs.readFileSync(resolveLastFailureLogPath(projectDir), "utf8");
    const persisted = `${artifactText}\n${logText}`;
    assert.ok(logText.includes("***REDACTED***"));
    expectNoSecret(persisted, STDOUT_SECRET);
    expectNoSecret(persisted, STDERR_SECRET);
    expectNoSecret(persisted, ENV_SECRET);
    expectNoSecret(persisted, TRX_SECRET);
  });

  it("sanitizes the Test Explorer failure message and leaves the parsed TRX error raw", () => {
    const secret = "explorer-secret-value";
    const raw = `Expected status 200 but received 500. CLIENT_SECRET=${secret}`;
    const parsed = parseTrx(
      trxDocument(
        unitResult({
          testName: "OrdersFeature.PlaceOrder",
          outcome: "Failed",
          message: raw,
        }),
      ),
    );
    assert.strictEqual(parsed.results[0]?.errorMessage, raw);

    const projectDir = createProject();
    const message = service().buildFailureMessage(projectDir, parsed.results[0]?.errorMessage);
    const text = String(message.message);

    assert.strictEqual(
      text,
      "Expected status 200 but received 500. CLIENT_SECRET=***REDACTED***",
    );
    assert.ok(text.includes("Expected status 200 but received 500"));
    assert.ok(text.includes("***REDACTED***"));
    assert.ok(!text.includes(secret));
    assert.strictEqual(parsed.results[0]?.errorMessage, raw);

    const store = new OutcomeStore();
    const key = `${projectDir}/Orders.feature::12::Place order`;
    store.set(key, "failed", 500, parsed.results[0]?.errorMessage);
    const stored = store.getErrorMessage(key) ?? "";
    assert.strictEqual(stored, text);
    assert.ok(!stored.includes(secret));
  });

  it("records live canceled counts when a prior cucumber is rejected", async () => {
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    plantCucumber(
      projectDir,
      JSON.stringify([
        {
          name: "Lane",
          elements: [{ type: "scenario", name: "Stale", steps: [{ result: { status: "failed" } }] }],
        },
      ]),
      Date.UTC(2020, 0, 1),
    );
    script = {
      mode: "abort-during",
      stdout: "[xUnit.net 00:00:01.00] Passed OrdersFeature.PlaceOrder [10 ms]\n",
    };
    const runService = service();

    const result = await runService.runExecution(executionRequest(projectDir, [target]));
    assert.strictEqual(result.summary, undefined);
    assert.strictEqual(result.historyEntry?.status, "canceled");
    assert.strictEqual(result.historyEntry?.passed, 1);
    assert.strictEqual(result.historyEntry?.failed, 0);
    assert.strictEqual(result.historyEntry?.total, 1);
    assert.deepStrictEqual(result.historyEntry?.scenarios, []);
    assert.strictEqual(result.historyEntry?.publication, "partial-live");
    assert.strictEqual(
      result.historyEntry?.intervals?.find((item) => item.kind === "result-read")?.status,
      "measured",
    );
    assert.strictEqual(result.historyEntry?.source, undefined);
    assert.strictEqual(result.publication?.publication, "partial-live");
    assert.strictEqual(runService.getLastRunSnapshot()?.publication, "partial-live");
    assert.strictEqual(runService.getLastRunSnapshot()?.summary.source, undefined);
    assert.strictEqual(runService.getLastRunSnapshot()?.summary.passed, 1);
    assert.strictEqual(runService.getLastRunSnapshot()?.summary.failed, 0);
  });

  it("passes the debug session clock into acceptance after a later run overwrites the shared field", async () => {
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    const previousFolders = vscodeMock.workspace.workspaceFolders;
    vscodeMock.workspace.workspaceFolders = [{ uri: { fsPath: projectDir } }];
    const runService = service();
    try {
      script = { mode: "abort-before" };
      const started = await runService.runExecution(
        executionRequest(projectDir, [target], {
          debug: true,
          projectKey: "aaaaaaaaaaaaaaaa/Debug.csproj",
          projectLabel: "Debug.csproj",
          origin: "tree",
        }),
      );
      assert.match(started.trxPath, /bdd-pilot-debug-e[0-9a-f]{16}\.trx$/);
      assert.strictEqual(started.debugStarted, true);
      await waitPastSecondBoundary();
      plantCucumber(projectDir, passedCucumber("From debug clock"), Date.now());
      await waitPastSecondBoundary();
      const other = createProject();
      script = { mode: "complete", trxXml: passedPlaceOrderTrx() };
      await runService.runExecution(
        executionRequest(other, [scenarioTarget(other)], {
          projectKey: "bbbbbbbbbbbbbbbb/Other.csproj",
          projectLabel: "Other.csproj",
        }),
      );

      const finished = runService.finishDebugSession();
      assert.strictEqual(finished?.summary?.source, "cucumber");
      assert.strictEqual(finished?.summary?.results[0]?.testName, "Lane.From debug clock");
      assert.strictEqual(finished?.historyEntry?.passed, 1);
      assert.strictEqual(finished?.historyEntry?.failed, 0);
      assert.ok((finished?.historyEntry?.durationMs ?? 0) > 1000);
      assert.strictEqual(finished?.historyEntry?.publication, "accepted");
      assert.strictEqual(finished?.historyEntry?.source, "cucumber");
      assert.strictEqual(finished?.historyEntry?.authority, "cucumber");
      assert.strictEqual(finished?.historyEntry?.acceptanceReason, "cucumber-during-run");
      const later = runService.getHistory().at(-2);
      assert.ok((finished?.historyEntry?.startedAt ?? Number.MAX_SAFE_INTEGER) < (later?.startedAt ?? 0));
      assert.strictEqual(finished?.historyEntry?.projectKey, "aaaaaaaaaaaaaaaa/Debug.csproj");
      assert.strictEqual(finished?.historyEntry?.origin, "tree");
      assert.strictEqual(later?.projectKey, "bbbbbbbbbbbbbbbb/Other.csproj");
      assert.strictEqual(runService.getLastRunSnapshot()?.projectKey, "aaaaaaaaaaaaaaaa/Debug.csproj");
      assert.match(finished?.historyEntry?.id ?? "", /^e[0-9a-f]{16}$/);
      assert.ok(started.trxPath.endsWith(`bdd-pilot-debug-${finished?.historyEntry?.id}.trx`));
      assert.notStrictEqual(later?.id, finished?.historyEntry?.id);
    } finally {
      vscodeMock.workspace.workspaceFolders = previousFolders;
      runService.finishDebugSession();
    }
  });

  it("keeps the first invocation's project when a later invocation finishes first", async () => {
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    const keyA = "aaaaaaaaaaaaaaaa/A.csproj";
    const keyB = "bbbbbbbbbbbbbbbb/B.csproj";
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    script = { mode: "complete", trxXml: passedPlaceOrderTrx(), gate };
    const runService = service();
    const first = runService.runExecution(
      executionRequest(projectDir, [target], { projectKey: keyA, projectLabel: "A.csproj", origin: "command" }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    script = { mode: "complete", trxXml: passedPlaceOrderTrx() };
    const second = await runService.runExecution(
      executionRequest(projectDir, [target], { projectKey: keyB, projectLabel: "B.csproj", origin: "tree" }),
    );
    assert.strictEqual(second.historyEntry?.projectKey, keyB);
    assert.strictEqual(runService.getLastRunSnapshot()?.projectKey, keyB);
    release();
    const finishedFirst = await first;
    assert.strictEqual(finishedFirst.historyEntry?.projectKey, keyA);
    assert.strictEqual(finishedFirst.historyEntry?.origin, "command");
    assert.strictEqual(runService.getLastRunSnapshot()?.projectKey, keyA);
    assert.strictEqual(runService.getLastRunSnapshot()?.executionId, finishedFirst.historyEntry?.id);
    assert.strictEqual(runService.getLastRunSnapshot()?.timestamp, finishedFirst.historyEntry?.timestamp);
    assert.strictEqual(
      finishedFirst.historyEntry?.durationMs,
      Math.max(0, (finishedFirst.historyEntry?.timestamp ?? 0) - (finishedFirst.historyEntry?.startedAt ?? 0)),
    );
    assert.strictEqual(
      second.historyEntry?.durationMs,
      Math.max(0, (second.historyEntry?.timestamp ?? 0) - (second.historyEntry?.startedAt ?? 0)),
    );
    const dto = mapLastRun(runService.getLastRunSnapshot()!);
    assert.strictEqual(dto.projectKey, keyA);
    assert.strictEqual(dto.projectLabel, "A.csproj");
    assert.strictEqual((dto as { executionId?: string }).executionId, undefined);
    const ids = runService.getHistory().map((entry) => entry.id);
    assert.strictEqual(new Set(ids).size, 2);
    assert.ok(ids.every((id) => /^e[0-9a-f]{16}$/.test(id)));
  });

  it("keeps a late debug finish on the bag captured for that invocation", async () => {
    const { createInvocationTiming } = nodeRequire(
      "../core/results/observedTiming",
    ) as typeof import("../core/results/observedTiming");
    const projectDir = createProject();
    const target = scenarioTarget(projectDir);
    const previousFolders = vscodeMock.workspace.workspaceFolders;
    vscodeMock.workspace.workspaceFolders = [{ uri: { fsPath: projectDir } }];
    const runService = service();
    try {
      const bagA = createInvocationTiming();
      bagA.listTests.push({ kind: "list-tests", status: "measured", durationMs: 111 });
      script = { mode: "complete", exitCode: 0, trxXml: passedPlaceOrderTrx() };
      const started = await runService.runExecution(
        executionRequest(projectDir, [target], { debug: true, timing: bagA }),
      );
      assert.strictEqual(started.debugStarted, true);
      await new Promise((resolve) => setImmediate(resolve));
      bagA.listTests[0] = { kind: "list-tests", status: "measured", durationMs: 999 };

      const bagB = createInvocationTiming();
      bagB.listTests.push({ kind: "list-tests", status: "measured", durationMs: 222 });
      script = { mode: "complete", exitCode: 0, trxXml: passedPlaceOrderTrx() };
      const other = await runService.runExecution(
        executionRequest(projectDir, [target], { timing: bagB }),
      );
      const finished = runService.finishDebugSession();
      const debugWaits = finished?.historyEntry?.intervals?.filter((item) => item.kind === "list-tests");
      const commandWaits = other.historyEntry?.intervals?.filter((item) => item.kind === "list-tests");
      assert.deepStrictEqual(debugWaits, [{ kind: "list-tests", status: "measured", durationMs: 111 }]);
      assert.deepStrictEqual(commandWaits, [{ kind: "list-tests", status: "measured", durationMs: 222 }]);
      assert.deepStrictEqual(
        finished?.historyEntry?.intervals?.find((item) => item.kind === "test-process"),
        { kind: "test-process", status: "not-applicable" },
      );
      assert.strictEqual(finished?.historyEntry?.unattributedMs, undefined);
      assert.deepStrictEqual(
        other.historyEntry?.intervals?.find((item) => item.kind === "test-process"),
        { kind: "test-process", status: "not-observed" },
      );
      assert.notStrictEqual(finished?.historyEntry?.id, other.historyEntry?.id);
    } finally {
      vscodeMock.workspace.workspaceFolders = previousFolders;
    }
  });

  it("reads persisted timing without rewriting the loaded objects", () => {
    if (!RunServiceCtor) {
      throw new Error("RunService host was not installed");
    }
    const source = [
      {
        id: "e0123456789abcdef",
        timestamp: 1,
        stage: "test",
        mode: "parallel",
        passed: 1,
        failed: 0,
        skipped: 0,
        total: 1,
        scenarios: [],
        intervals: [
          { kind: "list-tests", status: "measured", durationMs: 3 },
          { kind: "list-tests", status: "measured", durationMs: 4 },
          { kind: "test-process", status: "measured", durationMs: 1 },
          { kind: "test-process", status: "not-observed" },
          { kind: "result-read", status: "incomplete" },
        ],
        unattributedMs: 9,
      },
    ];
    const before = JSON.stringify(source);
    const loaded = new RunServiceCtor(() => source as never);
    assert.strictEqual(JSON.stringify(source), before);
    const read = loaded.getHistory()[0];
    assert.strictEqual(read?.unattributedMs, undefined);
    assert.deepStrictEqual(
      read?.intervals?.filter((item) => item.kind === "list-tests").map((item) => item.status === "measured" && item.durationMs),
      [3, 4],
    );
    assert.deepStrictEqual(
      read?.intervals?.map((item) => item.kind),
      ["list-tests", "list-tests", "result-read"],
    );
  });

  it("reruns the failed Welcome user rows from a Run All of minimal-bdd", async () => {
    const projectDir = createProject();
    const sampleDir = path.join(process.cwd(), "samples", "minimal-bdd");
    const domains = discoverDomains(sampleDir);
    const greetings = domains.flatMap((group) => group.features).find((item) => item.name === "Greetings");
    assert.ok(greetings);
    const welcome = greetings.scenarios.find((scenario) => scenario.name === "Welcome user");
    assert.ok(welcome);
    const rowName = (value: string) =>
      `${featureClassName(greetings.name)}.${sanitizeIdentifier(welcome.name)}(name: "${value}", exampleTags: [])`;
    const commerce = domains.flatMap((group) => group.features).find((item) => item.name === "E-Commerce");
    assert.ok(commerce);
    const store = commerce.scenarios.find((scenario) => scenario.name === "Store is available");
    assert.ok(store);
    const passedName = `${featureClassName(commerce.name)}.${sanitizeIdentifier(store.name)}`;
    script = {
      mode: "complete",
      exitCode: 1,
      trxXml: trxDocument(
        [
          unitResult({ testName: rowName("Alice"), outcome: "Failed", message: "alice" }),
          unitResult({ testName: rowName("Bob"), outcome: "Failed", message: "bob" }),
          unitResult({ testName: passedName, outcome: "Passed" }),
          unitResult({ testName: "SmokeFeature.SystemIsReady", outcome: "Passed" }),
          unitResult({ testName: "SmokeFeature.AddTwoNumbers", outcome: "Passed" }),
          unitResult({ testName: "SmokeFeature.AddTwoNumbers", outcome: "Passed" }),
        ].join(""),
      ),
    };
    const runService = service();
    await runService.runExecution(
      executionRequest(projectDir, [{ kind: "all" }], {
        projectKey: PROJECT_KEY,
        domains,
        totalExpected: 6,
      }),
    );
    const decision = runService.decideSessionRerun(domains, PROJECT_KEY, DEFAULT_SETTINGS.filterMapping);
    assert.deepStrictEqual(decision, { kind: "unavailable", reason: "partial-attribution" });
    assert.strictEqual(runService.getHistory().at(-1)?.failed, 2);
    assert.strictEqual(runService.getHistory().at(-1)?.scenarios.length, 0);
  });

  it("reruns failed outline rows from the observed Smoke feature TRX", async () => {
    const projectDir = createProject();
    const domains = discoverDomains(path.join(process.cwd(), "samples", "minimal-bdd"));
    const smoke = domains.flatMap((group) => group.features).find((item) => item.name === "Smoke");
    assert.ok(smoke);
    const first =
      'Add two numbers(first: "1", second: "2", result: "3", __pickleIndex: "1", exampleTags: [])';
    const second =
      'Add two numbers(first: "5", second: "7", result: "12", __pickleIndex: "2", exampleTags: [])';
    script = {
      mode: "complete",
      exitCode: 1,
      trxXml: trxDocument(
        [
          unitResult({ testName: first, outcome: "Failed", message: "first" }),
          unitResult({ testName: second, outcome: "Failed", message: "second" }),
          unitResult({ testName: "System is ready", outcome: "Passed" }),
        ].join(""),
      ),
    };
    const runService = service();
    await runService.runExecution(
      executionRequest(projectDir, [{ kind: "feature", feature: smoke }], {
        projectKey: PROJECT_KEY,
        domains,
        totalExpected: 3,
      }),
    );
    const decision = runService.decideSessionRerun(domains, PROJECT_KEY, DEFAULT_SETTINGS.filterMapping);
    assert.deepStrictEqual(decision, { kind: "unavailable", reason: "partial-attribution" });
    assert.strictEqual(runService.getHistory().at(-1)?.failed, 2);
  });
});

function waitPastSecondBoundary(): Promise<void> {
  const wait = 1000 - (Date.now() % 1000) + 30;
  return new Promise((resolve) => setTimeout(resolve, wait));
}

function plantCucumber(projectDir: string, body: string, mtimeMs: number): void {
  const file = path.join(projectDir, "TestResults", "cucumber.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, "utf8");
  const seconds = mtimeMs / 1000;
  fs.utimesSync(file, seconds, seconds);
}

function passedCucumber(name: string): string {
  return JSON.stringify([
    {
      name: "Lane",
      elements: [{ type: "scenario", name, steps: [{ result: { status: "passed" } }] }],
    },
  ]);
}
