# BDD Pilot

**Run Reqnroll and SpecFlow scenarios from VS Code and Cursor — one click, the right `dotnet test` filter, readable results.**

[![VS Marketplace](https://vsmarketplacebadges.dev/version/anghelll.bdd-pilot.svg)](https://marketplace.visualstudio.com/items?itemName=anghelll.bdd-pilot)
[![Installs](https://vsmarketplacebadges.dev/installs/anghelll.bdd-pilot.svg)](https://marketplace.visualstudio.com/items?itemName=anghelll.bdd-pilot)
[![Open VSX](https://img.shields.io/open-vsx/v/anghelll/bdd-pilot?label=Open%20VSX)](https://open-vsx.org/extension/anghelll/bdd-pilot)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

The official Reqnroll extension targets Visual Studio. On VS Code and Cursor you're left hand-writing `dotnet test --filter` strings and scrolling raw console output to find which scenario failed. BDD Pilot gives you a Gherkin-shaped test tree, runs the selection you click, and maps results back to scenarios.

![BDD Pilot tree: scenarios grouped by domain, last-run summary and outcomes](./media/gallery/01-tree-cockpit.png)

## Why Pilot

- **Run by domain, feature, scenario, `@tag`, or a single Scenario Outline row.** Pilot builds the filter before the test process. A specific filter is the strategy sent to the runner. It is not a check that the runner executed only those tests. An approximate selection may include additional tests or omit requested ones, and Pilot says so once before the process starts.
- **See results on the scenario, not the test method.** Pass, fail, and duration show on the row. The error snippet stays on hover.
- **Know why it failed.** Missing SDK, private NuGet feed, broken Playwright drivers, and pending steps are diagnosed in plain words.
- **Switch environments safely.** Pick `STAGE` (`dev` / `test` / `stg` / `prod`) from the status bar; `stg` and `prod` ask for confirmation, and `prod` stays blocked until you opt in.
- **Hand the failure to your AI assistant.** Copy a sanitized failure summary for Copilot or Cursor, or let the agent read it through the built-in MCP tools.

## Quick start

1. Install BDD Pilot:
   - **VS Code:** Extensions view → *BDD Pilot*, or `ext install anghelll.bdd-pilot`.
   - **Cursor, VSCodium, and other Open VSX editors:** search *BDD Pilot* in Extensions ([Open VSX listing](https://open-vsx.org/extension/anghelll/bdd-pilot)).
2. Open a .NET solution with `.feature` files. The verified stack is .NET 10, Reqnroll 3, and VSTest, on xUnit v2 or xUnit v3. SpecFlow projects that already run on that VSTest contract work the same way.
3. Open the **BDD Pilot** view in the Activity Bar and press **Run** on any row.

No project at hand? Open [`samples/minimal-bdd/`](./samples/minimal-bdd/) from this repo.

Microsoft Testing Platform is opt-in. Set `test.runner` to `Microsoft.Testing.Platform` in the test directory's `global.json`, or set `DOTNET_TEST_RUNNER` to that value. The fixture is [`samples/mtp-bdd`](./samples/mtp-bdd/). VSTest stays the default.

## Who it's for

| | |
|---|---|
| **For** | .NET 10 BDD with `.feature` files — Reqnroll 3 on VSTest, xUnit v2 (`samples/minimal-bdd`) and xUnit v3 (`samples/xunit-v3-bdd`), API, UI, or Playwright. SpecFlow projects on that same VSTest contract |
| **Not for** | Repos without `.feature` files, or plain xUnit/NUnit suites — use [C# Dev Kit](https://marketplace.visualstudio.com/items?itemName=ms-dotnettools.csdevkit) |

Pilot works **alongside** Test Explorer, not instead of it: Test Explorer for unit tests, Pilot for scenarios.

| BDD Pilot | Test Explorer / C# Dev Kit |
|-----------|----------------------------|
| Tree by **domain** folder or **@tag** | Assembly / class / method |
| **STAGE** picker and per-stage env files | Generic run settings |
| Results mapped to **scenarios**, including Outline rows | Results per test method |
| Run history, flaky scenarios, last-run diagnosis | Results list |

## Features

### Run what you click

- **Tree view** grouped by domain (`Features/` folders) or by `@tag`, with pass / fail / skip and duration on every row. Outline rows are the Examples table written in the feature file. A tooltip leads with the row's identity, its state, and any limit on what can be verified. Outline knowledge and retained history follow in the same text, each on its own line. A cell is shown as text. Clicking an example row opens that Examples line. The history of a scenario, an outline, or one example row uses that item and the active project. An example row does not inherit the outline, and a missing record is not described as a run that never happened.
- **CodeLens** Run / Debug above each Feature, Scenario, and Scenario Outline example row.
- **Native Test Explorer** integration with Run and Debug profiles.
- **Search** the tree by name, tag, or path, then **Run filtered**.
- **Re-run failed**, saved **execution profiles**, and **Cancel**. Cancel stops the `dotnet test` process of a Pilot run and of a Test Explorer run. Cancel during a Test Explorer debug stops that debug, and Cancel again during the same debug repeats that stop. A second Cancel of a normal run releases the lock so another run can start while the first process is still finishing. A run that no longer holds the lock does not paint its results or feedback over the run that does. The finished run can still be kept in history. History stays the run that finished, including an older run that finishes later.
- **Copy effective command** gives you the exact `dotnet test …` Pilot ran, ready for CI or a terminal.

### Results you can act on

- **Effective project** — Before tests start, Pilot reads the namespace and package references that apply to that run, including values inherited from a Directory.Build file and versions managed in a central file. Discovery does not do that read. A compiled result belongs to the project when its assembly path matches the project output, not because the DLL has the same name. After an accepted TRX, Pilot reads the generated file next to each feature and matches the arguments the runner reported. That match was measured for Reqnroll 3.3.4 with Reqnroll.xUnit, Reqnroll.NUnit, Reqnroll.MSTest, and Reqnroll.xunit.v3 together with xunit.v3 2.0.0, on VSTest. The xunit.v3 plugin is not one of the stock plugins. A legitimate generator setting no longer blocks the match. A setting that changes compiled names, an invalid file, or an unknown key still withholds a verified name. Two example rows with the same cells stay unresolved. A matching title does not prove the assembly was built from the current feature text. Reqnroll.TUnit was not measured, and Microsoft Testing Platform was not part of this measurement.
- **TRX and Cucumber JSON** outcomes decorate the tree and Test Explorer when the accepted report identifies one scenario. A usable TRX wins when both exist. A matching name alone is not shown as a verified pass or fail, and a result that cannot be verified is not shown as a complete success. Notes from earlier runs stay separate from the run on screen. The accepted counts stay either way. Reopening the project restores the saved verdict and does not read the TRX again. If the feature text changed, those icons are not painted onto the new text.
- **Dashboard** with run history, a pass/fail/skip chart of the visible runs (each bar shows its count), flaky scenarios (failure rate, average duration, last error; the name opens the feature), and the top diagnosis of the last run. History can be limited to the active project, shown for every saved run, or limited to runs that have no project. Totals follow that choice. The hero stays on the active project and is not the same subject as a history row. Opening a row shows the requested intent, the selection and its precision, the observed counts, the accepted evidence, what could be attributed, and the limits stored on that record, in English or Spanish. A missing field is stated as missing. It is not shown as zero, and attribution is not shown as coverage. The flaky indicator names the last 10 retained runs across every project and is not a measurement of one example row. Its rate is unchanged. A TRX from before a project was recorded is not restored on its own. A saved run can also show how long Pilot waited before the test process, how long that process ran, and how long the results took to read, when those times were stored. Those are separate observations, not a split of the recorded duration. Clear history empties every saved run in the workspace and leaves the tree icons. It follows the VS Code theme; set `bddPilot.dashboard.theme` to `stage` for the Forge One dark palette.

  ![BDD Pilot dashboard: run history and flaky scenarios](./media/gallery/03-mapping-or-dashboard.png)

- **Diagnostics** for missing SDKs from `global.json`, NuGet feed and auth errors, vulnerability-as-error builds, filter mismatches, Playwright drivers, and pending or ambiguous steps.
- **Evidence links** to screenshots, traces, and videos when your suite produces them.
- **Unmapped scenarios** that were in the run and were not observed are listed so you can jump to the `.feature` line. A result that could not be tied to one scenario is not added to that list.

### Environments

The status bar hub shows `Pilot · STAGE · mode · project`. Click it to change stage, parallelism mode (`debug` / `parallel` / `ci`), or test project.

![BDD Pilot STAGE hub on the status bar](./media/gallery/02-hub-stage.png)

Optional `config/.env.<stage>` files are merged into the test process **in memory only**. Load order: `config/.env.<stage>` → `config/.env.<stage>.local` → `config/.env.local`. Start from [`config/env.example`](./config/env.example).

### AI-ready failures

- **Copy Failure Context for AI** puts a structured, sanitized markdown summary of the last failed run on the clipboard. There is no embedded LLM.
- **Agent mode (MCP):** on VS Code 1.101+ and Cursor, the extension registers a **BDD Pilot** MCP server automatically. Tools:
  - `pilot_discover_bdd` — map features and scenarios. `enrich` and `testTarget` are still accepted. They do not list tests, they do not add inferred Examples, and the result does not include `enriched` or `executableTestCount`. Discover without `enrich` is unchanged.
  - `pilot_build_filter` — `filter` is the VSTest clause for a tag, feature, or scenario. `runner` and `mtp` describe the strategy when the observed runner is Microsoft Testing Platform
  - `pilot_failure_context` — read the last failure (Pilot writes `TestResults/bdd-pilot-last-failure.json` after a failed run)

  Tool paths are restricted to the workspace root. To run the MCP server from a clone of this repo instead (Claude Desktop, CI), use `npm run pilot:mcp` with [`config/mcp.json.example`](./config/mcp.json.example).

![BDD Pilot: tree, CodeLens, failure hover, diagnostics, Copy for AI](./media/readme-editor-workflow.png)

## Security

- Pilot **never reads or stores credentials**; secrets keep coming from your project's own mechanism.
- Everything written to the terminal, the clipboard, or MCP output is **sanitized**: passwords, tokens, JWTs, connection strings, AWS keys, and PEM keys are redacted.
- `stg` and `prod` runs require confirmation showing the test count and filter. `prod` is blocked until `bddPilot.security.allowProductionRuns` is enabled.
- No remote telemetry. Review copied context before sharing it outside your team.

## Works well with

BDD Pilot is one piece of the **ForgeOne** BDD family. Each extension does one job.

| Extension | Job |
|-----------|-----|
| **BDD Pilot** (this one) | **Runs** scenarios and maps results |
| [BDD Guardian](https://marketplace.visualstudio.com/items?itemName=anghelll.bdd-guardian) | Step ↔ binding navigation, CodeLens, unbound / ambiguous diagnostics |
| [BDD Gherkin Format](https://marketplace.visualstudio.com/items?itemName=anghelll.bdd-gherkin-format) | Format Document, table alignment, syntax colors for `.feature` |

Get Guardian and Format in one install with the [**BDD ForgeOne**](https://marketplace.visualstudio.com/items?itemName=anghelll.bdd-forgeone) pack. With Guardian installed, Pilot can check bindings before a run (`bddPilot.preRun.bindingGate`).

## Configuration

Pilot auto-detects the test project. Settings you're most likely to touch:

| Setting | Default | What it does |
|---------|---------|--------------|
| `bddPilot.projectPath` | `""` | Test project dir, `.csproj`, or `.sln`. Empty = auto-detect |
| `bddPilot.defaultStage` | `test` | Default `STAGE` |
| `bddPilot.defaultMode` | `debug` | Parallelism: `debug`, `parallel`, or `ci` |
| `bddPilot.tree.groupBy` | `domain` | Group the tree by `domain` or `tag` |
| `bddPilot.tree.presentation` | `nativePrecision` | `nativePrecision` (default) or `classic` prefixed labels and previous icons |
| `bddPilot.run.configuration` | `""` | `Debug`, `Release`, or empty |
| `bddPilot.run.runSettings` | `""` | Path to a `.runsettings` file |
| `bddPilot.locale` | `auto` | UI language: `auto`, `en`, or `es` |

<details>
<summary>All settings</summary>

| Setting | Default | What it does |
|---------|---------|--------------|
| `bddPilot.statusBar.display` | `compact` | `compact` single hub, or `detailed` (four items) |
| `bddPilot.requireConfirmationForStages` | `["stg","prod"]` | Stages that ask for confirmation |
| `bddPilot.security.allowProductionRuns` | `false` | Allow `STAGE=prod` (confirmation still applies) |
| `bddPilot.dotnetPath` | `dotnet` | Path to `dotnet` |
| `bddPilot.run.noBuild` | `false` | Pass `--no-build`. Pilot does not compile before that process. A missing project DLL can fail the run even when other DLLs remain under `bin/` |
| `bddPilot.run.suggestScopedWhenLarge` | `true` | Suggest a scoped run before Run All on large suites |
| `bddPilot.run.cliVerbosity` | `""` | `dotnet test --verbosity` |
| `bddPilot.run.blame` | `false` | Pass `--blame` |
| `bddPilot.run.blameHang` | `off` | `on` passes `--blame-hang` |
| `bddPilot.run.blameHangTimeout` | `10m` | Timeout for `--blame-hang-timeout` |
| `bddPilot.run.byStage` | `{}` | Per-stage `configuration` / `runSettings`, e.g. `{ "stg": { "configuration": "Release" } }` |
| `bddPilot.tree.presentation` | `nativePrecision` | `nativePrecision` (default) or `classic` prefixed labels and previous icons |
| `bddPilot.tree.displayMode` | `detailed` | Folder icon tint, and Test Explorer description density. Pilot tree text stays the same |
| `bddPilot.tree.tagDisplay` | `count` | Test Explorer tag text: `hidden`, `count`, `compact`, or `full`. Pilot rows keep tags in the tooltip |
| `bddPilot.tree.compactTagLimit` | `2` | Max tags in `compact` tag display |
| `bddPilot.tree.durationDisplay` | `auto` | `auto`, `ms`, `seconds`, or `compact` |
| `bddPilot.tree.searchRunCap` | `80` | Confirm Run filtered above this many matches (`0` = never) |
| `bddPilot.filter.featureClassSuffix` | `Feature` | Suffix for `FullyQualifiedName` filters |
| `bddPilot.filter.tagTraitName` | `Category` | Trait name used for `@tags` |
| `bddPilot.filter.outlineRowFilter` | `displayName` | `displayName` runs one Outline row; `scenarioOnly` the whole Theory |
| `bddPilot.diagnostics.extendedRules` | `false` | Extra post-run rules (cloud, X-Ray, API HTTP) |
| `bddPilot.feedback.autoShowOutput` | `off` | Show the terminal after a run: `off`, `onFailure`, `always` |
| `bddPilot.feedback.postRunToast` | `failures` | Post-run toast: `off`, `failures`, `always` |
| `bddPilot.ai.rehydrateFromTrx` | `false` | Rebuild failure context from the latest TRX after reload |
| `bddPilot.preRun.bindingGate` | `warn` | Binding check via BDD Guardian before a run: `off`, `warn`, `block` |
| `bddPilot.feedback.dotnetVerbosity` | `filtered` | Kept for compatibility |
| `bddPilot.feedback.diagnosticsInOutput` | `summary` | Kept for compatibility |

</details>

### Same run in CI

Use the same `STAGE` and filter you run from the tree. **BDD Pilot: Copy Effective Dotnet Command** gives you the exact command line.

```yaml
env:
  STAGE: test
steps:
  - uses: actions/setup-dotnet@v4
    with:
      dotnet-version: "10.0.x"
  - run: dotnet test samples/minimal-bdd/MinimalBdd.csproj --filter "Category=smoke"
```

## Requirements

- VS Code 1.145.3+ or Cursor
- .NET SDK, with any NuGet feeds your project needs already reachable and authenticated

## Learn more

- [What's new](CHANGELOG.md)
- [Extension API for other extensions](docs/EXTENSION_API.md)
- [Roadmap](ROADMAP.md)
- [Contributing and local build](CONTRIBUTING.md)

Found a bug? [Open an issue](https://github.com/AngHelll/bdd-pilot/issues). MIT License.
