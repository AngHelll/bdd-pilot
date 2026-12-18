# Changelog

All notable changes to **BDD Pilot** are documented here.  
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).  
Versioning: [Semver](https://semver.org/).

## [Unreleased]

## [1.91.0] — 2026-12-18

### Changed
- **Cancel** — Cancel during a Test Explorer debug stops that debug process. Cancel again during the same debug repeats that stop. A normal run still stops on the first Cancel and releases the lock on the second, so another run can start while the first process is finishing. Stop in Test Explorer still stops the run it belongs to.
- **The run on screen** — A run that no longer holds the lock does not paint its results, progress, or feedback over the run that holds the lock. It still closes its own Test Explorer run. The lock of the later run stays in place.
- **History** — A run that lost the lock can still be stored when it finishes. The history row, the last session, and the completion event follow that finish. They are not reduced to whichever request was newest.

### Unchanged
- **Public run API** — `apiVersion` stays 1. Debug cancellation and this separation between the lock and history stay inside Pilot. `getLastRun()`, `getRunHistory()`, and the completion events do not gain fields.
- **What this release does not change** — Ending a debug session can still write that session's result onto the Test Explorer run that was waiting for it. Cancel does not add a new guarantee for every moment before the process exists. An older run that finishes later can still become the last session. Assembly freshness, enterprise confirmation, reconciliation limits, the flaky rate, and a structured list of capabilities for agents are unchanged.

## [1.90.0] — 2026-12-12

### Added
- **Scenario and example history** — The history of a scenario, an outline, or one example row uses that item's own identity and the active project. An example row does not inherit the outline. An outline summarizes the example rows stored for each run, and a run that did not store a row is listed apart. Another project's runs stay out. A missing record is not described as a run that never happened. An observation that no longer matches the current cells is not treated as the current row, and an older record without a row identity is not promoted to a demonstrated result.
- **Execution record** — A history row can be opened to read the requested intent, the selection that was resolved and its precision, the observed pass, fail, and skip counts, the evidence that was accepted, what reconciliation could attribute, and the limits that record still has. Observed timings appear when they were stored. A reference to an earlier run is labeled as another record, not as a cause or a comparison. The current session stays separate from those rows. A field that was not stored is called missing. It is not shown as zero, and attribution is not shown as coverage. The text is available in English and Spanish.

### Changed
- **Flakiness** — The indicator states that it uses the last 10 retained runs, across every project, and that it is not a measurement of one example row. When a run stores several outline rows, the rate still uses the first stored record for that scenario. The rate itself is unchanged.
- **Tooltips** — Lines that belong to the same section stay on separate lines in the native tree. The length limit, the section order, and the escaping stay the same. A cell is still shown as text.
- **Public run API** — `apiVersion` stays 1. Historical projections and the execution record stay inside Pilot. `getLastRun()`, `getRunHistory()`, and the completion events do not gain fields.

## [1.89.0] — 2026-12-02

### Added
- **Evidence-driven identity** — After an accepted TRX run, Pilot reads the generated file next to each feature and uses the arguments the runner reported. A result is tied to one scenario, or to one example row when those cells match one row. The read happens while that run is reconciled. Discovery, editing, navigation, and refreshing the tree do not read those files and do not start another build.

### Changed
- **Providers** — The same match was measured for Reqnroll 3.3.4 with Reqnroll.xUnit, Reqnroll.NUnit, Reqnroll.MSTest, and Reqnroll.xunit.v3 together with xunit.v3 2.0.0, on VSTest. NUnit and MSTest rows are recovered from the reported arguments. The xunit.v3 plugin is not added to the stock plugin list. An unknown plugin can still be tied to a scenario when the generated file agrees. Other versions, and Reqnroll.TUnit, were not measured.
- **Generator configuration** — A legitimate Reqnroll setting no longer leaves every result unverified. A setting that changes compiled names, an invalid file, an unknown key, or two keys that differ only by case still withholds a verified name. `allowRowTests` set to false is not recovered as example rows.
- **Ambiguous rows** — Two example rows with the same cells stay unresolved. A broken or incomplete argument list does not choose a row, and the parent scenario is not shown as verified because the method was recognized. A test that is not a BDD scenario stays out of the verified icons.
- **What the match does not prove** — A matching title and path do not prove the assembly was built from the current feature text. A replaced generated file that keeps the same class, titles, and cells is not distinguished from the original. The assembly still belongs to the run only when its path matches that run's output. A specific filter is still the request sent before the process. It is not a certificate that every runner executed only those tests. Enterprise projects were not revalidated. Microsoft Testing Platform was not part of this measurement.
- **Public run API** — `apiVersion` stays 1. Generated identity and generator-configuration admission stay inside Pilot. `getLastRun()`, `getRunHistory()`, and the completion events do not gain fields.

## [1.88.0] — 2026-12-01

### Added
- **Effective project** — Before tests start, Pilot reads the namespace and package references that apply to that run, including values inherited from a Directory.Build file and versions managed in a central file. The read uses the configuration of the run. Discovery, reopening the project, and reading the results do not start another read, and the evaluation is not saved for a later run.

### Changed
- **Compiled results** — A result belongs to the project when its assembly path matches the project output. The same DLL name in another folder is not enough. A path that contradicts the known output stays unverified. A missing assembly path is not shown as verified. Pilot does not check that the assembly was built from the current sources. A solution with several projects, or a project that targets more than one framework without an explicit framework, does not invent one output path.
- **Generator adapters** — Reqnroll.xUnit, Reqnroll.NUnit, and Reqnroll.MSTest are recognized when the referenced package and the stock plugin path agree. That pair was measured for Reqnroll 3.3.4. A plugin whose file name only looks official, an unknown plugin, or a generator setting that can change the compiled names leaves the result unverified. An empty plugin list is not treated as proof that no plugin exists. Reqnroll.TUnit was not measured.
- **Unverified results** — A result that cannot be tied to one scenario is not presented as a complete success. The accepted pass, fail, and skip counts stay the counts from the report. Notes from earlier runs stay separate from the run on screen, and the tree shows when attribution stopped.
- **Tooltips** — A tooltip leads with what the row is, its state, and the limit that applies. Outline knowledge and retained history follow, in English and Spanish. A cell is shown as text and cannot open a command, a link, or HTML.
- **Public run API** — `apiVersion` stays 1. Project evaluation, attribution limits, and the reorganized tooltips stay inside Pilot. `getLastRun()`, `getRunHistory()`, and the completion events do not gain fields.

## [1.87.0] — 2026-11-30

### Added
- **Historical evidence** — An outline tooltip and each row tooltip say how many retained runs still match that declared row, how many passed, failed, or were skipped, and when the last compatible observation was. A row with no compatible observation says so. It does not say the row never ran. A changed feature file withholds older observations, including when that row's cells did not change. A canceled run can count only when its accepted result identified the row, and the tooltip does not call that run completed. The view does not read the TRX again and does not add a score or a coverage percentage.
- **Select Examples** — From an outline, choose one column value or one Examples tag and run those declared rows. The request stays those rows. A row with the same cells is named in the confirmation and is not added to the request. If the feature, project, runner, or selection changes before the process starts, the run does not start. A row the filter cannot name blocks the whole selection. The existing row filter can still store a cell value, including one `sanitize` does not recognize.

### Changed
- **Outline rows** — The tree shows the Examples table written in the feature file. It no longer runs `dotnet test --list-tests` to invent rows. An outline with no Examples table stays one node. A declared Examples block with no rows stays a block with zero rows.
- **Tooltips** — An outline tooltip describes that declared table: blocks, rows, distinct values, and rows that share the same cells. A row tooltip shows that row. The text is capped. A cell is shown as text and cannot open a command, a link, or HTML.
- **Discover** — `discover --enrich`, MCP `enrich: true`, and `testTarget` are still accepted. They no longer acquire Examples with `dotnet test --list-tests`, and they no longer emit `enriched` or `executableTestCount`. Pilot does not invent rows from runner display names. A caller that used that inventory does not get the same result. This is not behavioral compatibility. Discover without the flag is unchanged, and it does not include cell values. The extension API stays at version 1.

## [1.86.0] — 2026-11-30

### Changed
- **Verified results** — A pass, fail, or skip icon is shown only when the accepted report identifies one Reqnroll scenario, including the example cells when the scenario is an outline. A matching name is not enough. Results that cannot be tied to one scenario stay out of the verified icons.
- **Accepted counts** — The pass, fail, and skip totals stay the counts from the accepted report. They are not reduced to the scenarios that could be identified.
- **Reload** — Reopening the project restores the saved verdict. It does not read the TRX again. If the feature text no longer matches that verdict, verified icons are not painted onto the current text.
- **Rerun** — Failed is repeated only for scenarios that verdict identified. A display name, an opaque filter, or an example row whose cells changed is not run again as that failure. The same line and row number are not enough when the cells changed.
- **Uncertainty** — A result that cannot be tied to one scenario is not shown as a verified pass or fail. Test Explorer still has to close a started item; that close is not a verified skip.
- **Older runs** — A saved run from before this version stays readable. A name-only row is not promoted to a verified scenario, and it is not repeated as one.
- **Public run API** — `apiVersion` stays 1. The verdict stays inside Pilot. `getLastRun()`, `getRunHistory()`, and the completion events do not gain fields.

## [1.85.0] — 2026-11-30

### Changed
- **One record per run** — Each run keeps its own start time, the selection that was sent, the accepted result, and the failure notes that belong to that run. The history row, the dashboard, and Copy for AI use that same record. A later run does not replace the clock or the counts of an earlier one.
- **Copy for AI after reload** — Reopening the project builds the failure context from the saved run. A leftover log file is not treated as that run. The original command output is not kept after reload. A missing error is taken from the designated TRX only when the saved scenario name is exactly the test name and the row is not already identified. A similar name is left blank.
- **Rerun link** — When Failed is run again in the same window, or a saved run is repeated, the new entry can record the earlier run it came from. That link is only the id already known for the request. It does not retry an outline row after reload.
- **Older history** — Entries saved before this version stay readable. A field that was not stored stays unknown. It is not filled in as the open project, and it is not treated as a verified match.
- **Public run API** — `apiVersion` stays 1. The record stays inside Pilot. `getLastRun()`, `getRunHistory()`, and the completion events do not gain fields.

## [1.84.0] — 2026-11-30

### Changed
- **Selection** — A run, `build-filter`, and `pilot_build_filter` share one selection. `filter` stays the VSTest clause, or null when nothing is filtered. `precision` says whether that clause is specific, approximate, or unknown. `runner` and `mtp` are included only for the runner that was observed. Resolved MTP arguments stay separate from the VSTest clause. A specific clause is what is sent before the process. It does not show which tests the runner executed.
- **Rerun** — Rerun Failed uses a recovered row selection when those rows still belong to the open project, or repeats an opaque filter only when every recorded result of that invocation failed. Failed outline rows from a suite, feature, domain, or tag run are selected again as those rows. The row match is the same cell match the tree uses. A runner index such as `__pickleIndex` does not create a second row when the cells do not match, and two listings of the same feature file are one identity. A row that cannot be identified is not expanded to its scenario, and the suite is not run in its place. When no reliable selection can be recovered, Pilot says so and does not start a run. A history entry without a project, or an outline without a row, stays unavailable. The choice lasts for the current window and is cleared on reload. A late finish from an older run does not replace the choice of a newer run. With lifecycle trace on, a rerun request records its surface and decision, and whether an ambiguous target was found while attributing results or while checking that the target still exists.

## [1.83.0] — 2026-11-29

### Changed
- **Selection** — Running a feature or scenario can send a narrower filter when the project file supports it. On VSTest, a feature title that is unique in the discovered model is sent as `FeatureTitle`. Two features with the same title use a namespace-qualified class filter when the project has one unconditional `RootNamespace` and the title fits the measured Reqnroll class rule. A single Microsoft Testing Platform feature in that same case uses `--filter-class` without wildcards. Other selections keep the previous filter. A specific filter is the strategy sent before the process. It does not show that the runner executed only those tests. An approximate selection shows one message before the process: it may include additional tests or omit requested tests.
- **Results** — A result row whose name matches more than one scenario is no longer shown as a pass or a failure on those scenarios. The row remains in the summary, the history, and the debug pack. Those scenarios stay undecorated. They are not reported as missing from the results.
- **Compatibility** — The narrower filters were measured for Reqnroll 3 on VSTest, and for one Microsoft Testing Platform class filter without wildcards. SpecFlow, NUnit, MSTest, and other generators are outside that measurement. A `PackageReference` whose name starts with Reqnroll is a hint, not proof of the generator that produced the assembly.

## [1.82.0] — 2026-11-29

### Changed
- **Purpose-driven discovery** — A filtered run spends less time getting ready. Running a feature, scenario, tag, outline row, domain, or combined selection no longer starts a separate `dotnet test --list-tests` before the test process. That listing did not choose the tests. The filter sent to `dotnet test` stays the same. Outline rows that are not written in the feature file are still looked up when a run needs them, and that lookup remains the wait you see.
- **Observed Timing** — When a run did not wait for list-tests, the dashboard says so. It does not invent a zero-length wait.
- **No build** — `bddPilot.run.noBuild` still tells the test process not to compile. When outline discovery is not needed, a filtered run no longer compiles by accident through the old listing. With no-build on, Pilot uses the assembly that is already there, and the existing check still only looks for any DLL under `bin/`. An older assembly can produce the results of that earlier compile. If the project DLL is missing, the run can fail even when other DLLs remain. Leaving no-build off lets `dotnet test` compile, as before. A run that needs outline discovery can still compile during that lookup. This release does not change which tests a filter matches, and it does not change how missing build outputs are judged.

## [1.81.0] — 2026-11-29

### Added
- **Observed timing** — A saved run can show the waits before the test process, the test process from the moment it was observed to start until it closed, and the time spent reading the results. The dashboard hero names the longest finished observation when it belongs to the run on screen. Open a history row to see each time as a label and a value, and open the notes for how those clocks differ. A debug session includes time spent paused. Runs saved before this version stay as they were. These times are separate observations. They are not a split of the recorded duration.

### Changed
- **Public run API** — `apiVersion` stays 1. The observed times are not fields of `getLastRun()`, `getRunHistory()`, or the completion events.

## [1.80.0] — 2026-11-28

### Added
- **Execution identity** — A run that designates a TRX gets one id, separate from the lifecycle trace. That id is the history entry and the suffix of the new TRX name. It identifies the invocation. It does not prove who wrote the report.
- **Executed target** — The history entry stores a portable key and the file name of the target that ran, plus where the run was started: the tree, CodeLens, a command, Test Explorer, or the dashboard.
- **Project history** — The dashboard can show This project, All, or No project. Totals follow that choice. The chart and the stage, outcome, and run-kind filters still apply to the rows inside it. The hero and the tree tooltip stay on the active project when All is selected. Flaky counts still use every saved run, and the dashboard says so.
- **Contextual restore** — Opening the project restores from the TRX that project designated. Copy Failure Context uses the same association and does not present another project's in-memory failure as evidence for the project that is open.

### Changed
- **Older runs** — Entries and numeric TRX names from before this version stay valid. An entry with no project stays under No project and All. It is not treated as the project that is open, and a TRX with no project association is not restored on its own.
- **Clear history** — Still clears every saved run in the workspace, including other projects and runs with no project. Tree results stay. The confirmation says so.
- **Public run API** — `apiVersion` stays 1. A history entry may include optional `projectKey`, `projectLabel`, and `origin`. `getLastRun()` may include optional `projectKey` and `projectLabel`. There is no public execution id on last run. Older entries omit the new fields. A missing field means the context was not stored. `getLastRun()`, `getRunHistory()`, and the completion events keep their current meaning, including a later finish from another project.

## [1.79.0] — 2026-11-28

### Added
- **Result evidence** — The tree tooltip, the dashboard hero, and an expandable history row say whether the counts come from an accepted TRX, an accepted Cucumber report, a cancellation that still has an accepted report, live output captured before a report, or a restore from TRX. A cancellation stays in the chart as a muted mark and keeps its pass, fail, and skip counts. History entries from before this change stay unlabeled. The Cucumber sentence uses the report modification time. It does not say who wrote the file.

### Changed
- **Public run API** — `apiVersion` stays 1. A new history entry may include optional `publication` (`accepted` | `partial-live`) and, only when that publication is `accepted`, optional `source` (`trx` | `merged` | `cucumber`). `getLastRun()` may include optional `publication`. The accepted artifact's source stays on `summary.source`. Older entries omit the new fields. `trxPath` remains the designated results path.

## [1.78.0] — 2026-11-28

### Fixed
- **Results you can trust** — A Cucumber report from before the run is not applied to the run that just finished when that run's TRX is missing, empty, or unreadable. A usable TRX still supplies the rows and the counts, including when a Cucumber file disagrees. Counts the live process already produced during a cancel stay; a rejected report does not replace them.

### Changed
- **Restored results** — Opening the project restores scenario results only from a usable Pilot TRX. An unreadable or empty TRX is not filled in from Cucumber, and that restore does not add a history entry or a success notice.
- **Public run API** — `PilotRunApiV1` is unchanged. After a force-unlock, a canceled run that finishes later can still become `getLastRun()`, append history, and fire `onDidCompleteRun`.

File modification times are a conservative check. They do not prove who wrote the report.

## [1.77.0] — 2026-11-27

### Fixed
- **Run cancellation** — Cancel from BDD Pilot aborts the same signal that owns a Test Explorer `dotnet test` process. The lock is released only by the run that holds it. A second Cancel clears that lock so another run can start; the first process still goes through the existing terminate-then-kill watchdog. A cancel during command preflight does not start `dotnet test`. A run that has lost the lock does not write live progress, tree results, or post-run feedback onto the run that replaced it.

### Changed
- **Public run API** — `PilotRunApiV1` is unchanged. After a force-unlock, a canceled run that finishes later can still become `getLastRun()`, append history, and fire `onDidCompleteRun`. Documented in `docs/EXTENSION_API.md`.

## [1.76.0] — 2026-11-17

### Added
- **Lifecycle diagnostics** — Setting `bddPilot.diagnostics.lifecycleTrace` writes local JSON lines to the BDD Pilot output channel. Off by default. Nothing leaves the machine. Enabling only that setting does not rescan features.

## [1.75.0] — 2026-11-14

### Changed
- **Host baseline** — Install requires VS Code 1.145.3+ (CVE-2026-120779). CI compiles with Node 22.23.5 (CVE-2026-123871).

## [1.74.0] — 2026-11-09

### Changed
- **Build output readiness** — After `dotnet clean` removes the selected project's assemblies, the summary row says the next run rebuilds. With `no-build` on, Run does not start `dotnet` and offers **Run and build** for that launch only. The setting stays on. While a run is blocked by a file lock (MSB3021, MSB3026, MSB3027), the summary row says the build files are in use. An external build that restores the assemblies clears the notice. Scenario icons and run history stay.

## [1.73.0] — 2026-11-09

### Changed
- **Live progress** — The progress line names the test that just finished, including a pass. After a failure, `! N failed` stays and the name moves to the latest test. The compact status bar shows ` · N/M` during the run and drops it when the run ends. xUnit v3 passes still arrive with the TRX.

## [1.72.0] — 2026-11-09

### Changed
- **Run not started** — If a run does not start, the summary row keeps one line (`Tests did not start · …`) and a warning icon until a run actually begins. Binding warnings are one sentence; the step list stays in the terminal, and closing the warning does not add a second toast. An empty scope, a missing feature, and a blocked production run use that same sentence, with Show terminal. When the filter lists 0 tests, the progress line and the summary row say `0 tests listed` while the run continues.

## [1.71.0] — 2026-11-06

### Changed
- **Dashboard** — The latest-run header shows the time and duration already stored on that history entry. Under them, the first stored failure of that entry shows its name, feature file, duration, and message, and opens the feature when the record has a path and a line.

## [1.70.0] — 2026-11-06

### Fixed
- **Examples tags** — A tag written immediately before an Examples block stays on that block and its rows. It is not copied onto the outline or the next scenario. A later Examples block without its own tag does not inherit it. Run by tag still selects scenarios that declare the tag, not those rows.

## [1.69.0] — 2026-11-06

### Fixed
- **Feature header Run** — Run on the Feature line counts the discovered scenarios and rows. A feature that is not in the tree asks you to save, refresh, and select the project. An empty feature still does not start. The lens title is Run Feature.
- **Outline row filter** — A row filter includes the scenario method, so two outlines that share an example value stay apart. Several rows are combined as complete clauses. Identical rows in one scenario are announced and are not expanded to the whole scenario.
- **Examples tables** — A step DataTable or a DocString is not read as Examples. Rows come from each Examples table, including more than one block in the same outline.

## [1.68.0] — 2026-10-26

### Changed
- **Tree rows** — A folder shows only its failure count. A passed scenario shows a duration greater than zero. A failed scenario shows a short error when it fits, otherwise the word failed. Tags, path, duration, and the full diagnostic stay on the hover. Clicking an Examples row still opens that data line.
- **Dashboard** — The latest run is the primary count (passed, failed, skipped). Recorded history is a secondary line. Flaky example names use the same `header=value` form as the tree and omit `exampleTags`.
- **Settings copy** — `bddPilot.tree.displayMode` and `bddPilot.tree.tagDisplay` describe folder-icon tint and Test Explorer text. Pilot row text no longer changes with those settings.

## [1.67.0] — 2026-10-24

### Fixed
- **Example navigation** — Clicking an Examples row opens that data line, and the tooltip shows the same line. A scenario and a Scenario Outline header still open their own line. Tree item ids are unchanged.

## [1.66.0] — 2026-10-24

### Changed
- **Execution awareness** — A finished scenario or example keeps its status icon and shows its duration on the row when the result includes one. The error snippet stays in the tooltip. Native Precision screen readers hear the node type, state, duration, and name. An unknown result is announced as unknown, distinct from a scenario that has not run. Compact mode keeps the duration when a scenario fails. Test Explorer rows are unchanged.

## [1.65.0] — 2026-10-24

### Changed
- **Tree presentation** — `bddPilot.tree.presentation` defaults to `nativePrecision`: scenario, outline, and example names have no prefix, idle rows use a distinct icon, and each row has a screen-reader label. Set `classic` to keep the prefixed labels and previous icons. An existing explicit `classic` value is left as-is. Changing only this setting repaints the tree.
- **Live results** — each completion looks up candidate scenarios instead of scanning the whole tree. Outcome keys, match rules, and the 120 ms refresh are unchanged.

## [1.64.1] — 2026-10-23

### Changed
- **Dashboard chart** — Each visible run keeps a fixed width and shows its count. A run with failures colors that count as a failure. Clear history stays a small control beside the totals. The flaky scenario name opens the feature; it is no longer a separate Open button or a link.

## [1.64.0] — 2026-10-23

### Changed
- **Dashboard fit** — The panel stays at editor height; the runs table and the detail rail scroll inside it. Below 760px, Runs and Detail are tabs. A stacked pass/fail/skip chart shows the same runs as the table, newest on the right. Flaky names are text with an Open button. Clear history confirms and wipes only the workspace run history. Spec `dashboard-fit-v1.64.0.md`

## [1.63.0] — 2026-10-23

### Changed
- **Dashboard Stage** — Full-width header, wide recent-runs table, and a rail for the diagnostic, last known results, actions, and flaky scenarios. Filters are segmented buttons. Re-run Failed is the only primary action. An open panel patches in place, so scroll position stays. Setting `bddPilot.dashboard.theme`: `editor` (default, follows VS Code) or `stage` (Forge One dark palette). Spec `dashboard-stage-v1.63.0.md`

## [1.62.0] — 2026-10-23

### Changed
- **Microsoft Testing Platform (opt-in)** — When `global.json` `test.runner` or `DOTNET_TEST_RUNNER` is `Microsoft.Testing.Platform`, Pilot runs `dotnet test` with `--report-trx` and the xUnit MTP filters. VSTest projects keep the current argv. Fixture: `samples/mtp-bdd`. Spec `mtp-runner-v1.62.0.md`

## [1.60.0] — 2026-10-23

### Changed
- **xUnit v3 on VSTest** — `samples/xunit-v3-bdd` runs Reqnroll 3 with `Reqnroll.xunit.v3` and the xUnit v3 VSTest adapter. Live progress counts `[FAIL]` and `[SKIP]` lines from that adapter. `samples/minimal-bdd` stays on xUnit v2. Spec `xunit-v3-vstest-v1.60.0.md`

## [1.59.0] — 2026-10-23

### Changed
- **Sample on Reqnroll 3** — `samples/minimal-bdd` uses `Reqnroll.xUnit` 3.3.4 with the same VSTest stack (xUnit 2, `net10.0`). The README names that stack as the one Pilot verifies. Spec `stack-reqnroll3-v1.59.0.md`

## [1.58.1] — 2026-10-20

### Changed
- **Sample and Playwright hint** — `samples/minimal-bdd`, the CI smoke job, and the README CI snippet target the .NET 10 SDK (`net10.0` / `10.0.x`). The incomplete-Playwright hint no longer hardcodes `net8.0`. Spec `sample-net10-v1.58.1.md`

## [1.58.0] — 2026-10-05

### Fixed
- **Debug stops on breakpoints** — Debug (tree, CodeLens, Test Explorer) runs `dotnet test` with `VSTEST_HOST_DEBUG=1` / `VSTEST_DEBUG_NOBP=1` and attaches the `coreclr` debugger to each `testhost` PID it prints. Before, the debugger was attached to the `dotnet` CLI process and step definition breakpoints never hit. The session ends when `dotnet test` exits, so the TRX is complete. Cancel kills the process tree; Stop on the Debug toolbar detaches and lets the run finish. Without a C# debugger, a toast explains it and the run is canceled. Debug output goes to the **BDD Pilot** terminal. Spec `debug-attach-testhost-v1.58.md`
- **Sanitized TRX failure messages** in failure snapshots rebuilt from artifacts.

### Changed
- **Publish** — `publish:marketplace` also publishes the same VSIX to Open VSX (`OVSX_PAT` in `config/maintainer.local`).
- **Marketplace listing** — new README, description, keywords, gallery banner, and `Debuggers` category.

## [1.57.0] — 2026-09-28

### Changed
- **Live progress** — the run notification and summary label append the short name of the latest failure, and prefix `waiting —` after 20s without a new result once at least one test has finished. Spec `live-progress-detail-v1.57.md`

## [1.56.0] — 2026-09-28

### Changed
- **Feature save** — saving a `.feature` updates that file in the tree instead of rediscovering the project. Unchanged scenario structure does not refresh the Test Explorer. `list-tests` runs only when that file still needs theory rows and the cached list is stale; otherwise rows are reapplied in memory. A save during a run waits until the lock is free. Spec `editor-save-responsiveness-v1.56.md`

## [1.55.0] — 2026-09-28

### Changed
- **Tree identity** — the Pilot summary description always shows `Pilot · STAGE {stage} · by domain` or `by @tag` (Spanish: `por dominio` / `por @tag`), including when a run chip is present. Counts stay on the label. Scenario, Outline, and Example rows use localized Gherkin prefixes. Test Explorer labels are unchanged. Spec `tree-identity-v1.55.md`

## [1.54.0] — 2026-09-28

### Changed
- **Terminal run output** — the `dotnet test` stream is written to the integrated terminal **BDD Pilot** (reused, raw). Pilot no longer prints triage, diagnostics, honesty, rehydrate, or section headers to the Output channel. The live summary, the one-line toast, and Copy Matching Debug Pack stay. Cancel, preflight decline, file-lock, and empty-scope discover use that terminal. `bddPilot.showOutput` and `feedback.autoShowOutput` reveal it. Spec `terminal-run-output-v1.54.md`

## [1.53.0] — 2026-09-28

### Changed
- **Quiet run communication** — a failed run toast is one action line (`Review first: …` or `N failed`) without repeating counts or the diagnostic paragraph. `listed=0` stays on the progress notification and in Output, not a second toast. Output no longer opens when a run starts or during preflight; `feedback.autoShowOutput` is the only automatic reveal, at the end. Spec `quiet-run-communication-v1.53.md`

## [1.52.1] — 2026-09-24

### Fixed
- **Busy-lock recovery after external clean/build** — Theory enrich always uses the 15s `list-tests` budget; Cancel aborts background enrich; a second Cancel after abort force-clears the run lock; Output hints on MSB3021 / file-in-use. Spec `msbuild-contention-containment-v1.52.1.md`

## [1.52.0] — 2026-09-18

### Changed
- **Activation performance** — Theory `list-tests` enrich no longer blocks activate; idle schedule (~1 s) only when outlines need discovery; Refresh / project switch / pre-run still enrich immediately
- **Run estimate** — scoped counts reuse the tree domain snapshot instead of rediscovering features from disk

## [1.51.0] — 2026-09-18

### Added
- **Failure triage (review-first)** — after failed runs, Results Output and the post-run toast show which failure class to review first (`pending` → `testData` → …), optional domain hotspot, Jump to failure lands on that class, and **Filter Failures by Class** collapses the tree to one bucket

## [1.50.0] — 2026-09-18

### Fixed
- **Hard cancel** — Cancel kills the `dotnet test` process tree (testhost / browsers), not only the child PID. If the host ignores SIGTERM, Pilot escalates to SIGKILL / `taskkill /T /F` and always releases the run lock. Debug Cancel stops the Pilot debug session instead of reporting “no active run”.

## [1.49.0] — 2026-09-12

### Added
- **Discover-time matching** — scoped runs compare `dotnet test --list-tests` (same `--filter`) to the Gherkin leaf estimate: listed=0 toast + Output (run continues); 1 vs N Output only; empty Gherkin scope toast and no start; silence if aligned or list-tests times out. No extra list-tests on Run All.

## [1.48.0] — 2026-09-12

### Changed
- **Leaf story strip (CF2)** — failed leaves show a sanitized error snippet on the tree and Test Explorer description (not only hover); `displayMode=compact` drops tags (and duration on fail) so the narrative wins. Same helper for Pilot tree and TE.

## [1.47.0] — 2026-09-12

### Fixed
- **Residual Outline / Theory keys** (1.46) — ignore Reqnroll runner metadata (`__*` / `exampleTags`) when matching Theory↔Examples; parse unquoted Theory scalars; do not first-apply a Theory that still matches K>1 leaves; `__pickleIndex` is a 0-based Examples-row tie-break only. Debug Pack adds `theoryKeys=` vs `exampleHeaders=`
- **Skipped honesty** — when `ResultSummary` reports 0 skipped but `UnitTestResult` rows are `NotExecuted`/`Skipped`/`Inconclusive`, Output `Results (trx)` / toast / snapshot use the row count (never lower a skip the runner already declared)

## [1.45.0] — 2026-09-11

### Added
- **Diagnostics by domain** — after a multi-domain failed run, Output adds a roll-up of TRX failure buckets (`pending`, `testData`, `http`, …) grouped by Pilot discovery domain

## [1.44.0] — 2026-09-11

### Added
- **Unused TRX split** — Matching health and Output/Debug Pack separate unused rows into gherkin-like vs other (helpers/unit) using structural `testName` heuristics (`unused_gherkin` / `unused_other`)

## [1.43.0] — 2026-09-11

### Added
- **Run-domain-first nudge** — before Run All on large multi-domain (or multi-tag) suites, suggest picking a scope; after Run All, Output tips when failures concentrate in one container (`bddPilot.run.suggestScopedWhenLarge`)

## [1.42.0] — 2026-09-11

### Fixed
- **Outline match fidelity** — Theory/Examples rows no longer all match every Outline leaf when apply checks a single example (`length===1` short-circuit); each Theory maps 1:1 to its Examples row (reduces spurious `ambiguous` / unused Theory siblings)

## [1.41.0] — 2026-09-11

### Added
- **Matching Debug Pack — layout/grouping** — pack includes `## Layout / grouping` with Pilot domain rule, `groupBy`, relative feature paths, subpath segments, gaps-by-domain aggregate, and local layout hints (`layout_clustered` / `layout_general_bucket` / `layout_deep_subpath`)

## [1.40.0] — 2026-09-11

### Added
- **Matching Debug Pack** — palette **Copy Matching Debug Pack** copies sanitized markdown of last-session mapping gaps (unmapped / unused TRX / ambiguous / shared) plus candidate TRX names when available; clipboard-only, no telemetry
- **Matching health** — after a run with mapping gaps, Output adds one `Matching health: …` line with local cause hints (`likely_not_ours_or_mixed_sln`, `review_matcher_or_outline`, `missing_trx_or_filter`)

## [1.39.0] — 2026-09-11

### Added
- **Tree container health tint** — domain / feature / tag icons use a warning color when a large container has 1–2 failures (≤10%); failed leaves and roll-up text stay fail-first

## [1.38.1] — 2026-09-11

### Added
- **CI parity docs** — README recipe for Stage-faithful GitHub Actions (`STAGE` + `--filter`) and bridge to Copy Effective Dotnet Command; `sample-smoke` sets `STAGE=test`

## [1.38.0] — 2026-09-11

### Changed
- **Mapped vs TRX counts** — summary and dashboard last-known show both when they diverge; Run All Output lists unused TRX rows (capped)

## [1.37.0] — 2026-09-11

### Changed
- **Diagnostics per failed test** — pending/setup/HTTP/AWS counts come from unique TRX `UnitTestResult`s (mutually exclusive); generic `fixture`/`test data` matches no longer inflate `TEST_DATA_SETUP`

## [1.36.2] — 2026-09-11

### Fixed
- **VSIX TRX parser** — bundle `fast-xml-parser` into the headless `trxParser` so Copy for AI / MCP `failure-context` can parse TRX on a clean install (no `node_modules` in the VSIX)

## [1.36.1] — 2026-09-01

### Fixed
- **Scope target resolution** — shared `resolveFeatureInDomains` / `resolveScenarioInDomains` with canonical `path.normalize` so run scope clear and binding gate resolve the same feature/scenario (fixes latent Windows / mixed-path mismatch)

## [1.36.0] — 2026-09-01

### Added
- **Pre-run dry filter** (Cockpit fidelity CF3) — stg/prod confirmation shows estimated test count and the `dotnet test --filter` (truncated); the same summary is logged when the run starts. `dev`/`test` still skip the confirm dialog.

## [1.35.0] — 2026-08-21

### Added
- **Mapping honesty 2-way** — after a **scoped** run, Output lists TRX rows that did not map to a Gherkin leaf (capped) and notes ambiguous matches (first row still applied) plus a one-line shared-row count; match semantics unchanged (not a unit-test runner)

## [1.33.0] — 2026-08-16

### Added
- **Copy effective `dotnet` command** (Cockpit fidelity CF1) — palette **BDD Pilot: Copy Effective Dotnet Command** copies the exact `dotnet test …` from the last Pilot run/debug (target, filter, P1/P2 flags, TRX logger); toast if no session run yet

## [1.32.1] — 2026-08-01

### Security
- Bump `fast-xml-parser` 4 → 5, `esbuild` → 0.25.x, `@vscode/vsce` 2 → 3, and `@typescript-eslint/*` 7 → 8 (npm audit clean; no product behavior change)

## [1.32.0] — 2026-07-30

### Added
- **Marketplace gallery** — cockpit frames in `media/gallery/` (tree + summary, STAGE hub, dashboard run story) with signal captions in README; ForgeOne family line names Pilot · Guardian · Jarvis

## [1.31.0] — 2026-07-30

### Added
- **Dotnet flags P2** — `bddPilot.run.cliVerbosity` (`--verbosity`), `run.blame` (`--blame`), `run.blameHang` + `run.blameHangTimeout` (`--blame-hang` / `--blame-hang-timeout`); run/debug parity; hub tooltip shows non-default diagnostic flags; README distinguishes CLI verbosity from Output `feedback.dotnetVerbosity`

## [1.30.0] — 2026-07-29

### Added
- **Hub Cancel** — while a run is active, the status bar hub QuickPick puts **Cancel run** first (then STAGE / mode / project); reuses `bddPilot.cancel`

## [1.29.0] — 2026-07-29

### Changed
- **Gherkin cockpit visual** — README “Pilot vs Test Explorer” + Iconography cockpit signals; summary chip priority (unmapped → diagnostic → filter → STAGE); hub/tooltip/dashboard copy speaks Gherkin/STAGE; Marketplace description positions Pilot alongside TE (no API changes)

## [1.28.0] — 2026-07-29

### Changed
- **Run control (busy lock UX)** — while a run/debug is active: inline Run/Debug and Run All/Filtered hide; Cancel moves to the front of the tree toolbar; summary row click cancels; CodeLens Run/Debug omit; busy lock claimed before preflight so multi-click cannot start a second process; toasts mention how to cancel

## [1.27.0] — 2026-07-29

### Added
- **Jump to first failure** — command + post-run toast action reveals the first failed tree leaf and opens the `.feature` line
- **Collapse to failures** — toolbar / overflow command collapses the BDD tree then expands only paths that contain failures
- **`bddPilot.feedback.autoShowOutput`** — `off` (default) | `onFailure` | `always` shows the Output channel when a run finishes (tree and Test Explorer paths)

## [1.26.0] — 2026-07-29

### Added
- **Output clarity** — section headers (`Run` / `Results` / `Diagnostics`), run context line (stage · mode · scope · time), and `bddPilot.feedback.dotnetVerbosity` (`filtered` default | `raw`) to hide common `dotnet test` discovery/build noise without dropping failures or stacks
- **Tree scan** — compact outline parents show fail-first roll-up when children failed; pending leaves show `not run` after a session has results; `not_in_trx` uses a distinct question icon vs runner skip

### Changed
- Output channel append path filters the live stream for display only — analyzer / Copy for AI / Run API still see the full sanitized buffer (no Jarvis API changes)
- **`filtered` verbosity** — tighter drop catalog from dogfood: `Determining projects…`, restore up-to-date, Reqnroll `Processing`/`Identity=` inventories, successful `Project -> …dll` redirects; `Passed!` / `Failed!` / `Results File:` still kept

## [1.25.0] — 2026-07-20

### Added
- **Release & dogfood loop** — `npm run release:prep` (dogfood/verify, package.json↔CHANGELOG gate, VSIX checklist stdout); `npm run docs:sync-check` (src/ vs CHANGELOG guard)

## [1.24.0] — 2026-07-20

### Added
- **Per-stage run profile** — `bddPilot.run.byStage` overrides `run.configuration` / `run.runSettings` per STAGE (`dev`/`test`/`stg`/`prod`); run and debug share the merge; Output logs when stage flags differ from globals
- **Hub tooltip** — shows effective run flags (e.g. `Release · stg.runsettings`) when non-empty

## [1.23.0] — 2026-07-20

### Changed
- **Brand unification (Iconography Tier 2)** — Marketplace `media/icon.png` is now a real 128×128 PNG derived from the same silhouette as `media/pilot.svg` (source: `media/icon-marketplace.svg`); README Iconography documents Opción B (shared silhouette; color vs monochrome)

## [1.22.0] — 2026-07-20

### Added
- **Post-run narrative (arco)** — skip-reason continuity after Reload, scenario history QuickPick, dashboard history filters
- **Skip reason snapshot** — scoped `not_in_trx` / `canceled` reasons persist in workspaceState and restore with TRX rehydrate (same path/age gates); Mapping UX unmapped list rehydrates from snapshot
- **Scenario history** — command **Show Scenario History** (tree context / More menu) lists recent runs for a scenario via QuickPick; open feature from the pick
- **Dashboard filters** — filter Recent runs by stage, outcome (any failure / all passed / canceled), and session kind (run / debug / profile); flaky table unchanged

### Changed
- **Test Explorer** — leaf descriptions append stored skip reasons when present (parity with tree tooltips after rehydrate)

## [1.21.0] — 2026-07-15

### Added
- **AI snapshot from TRX** — opt-in `bddPilot.ai.rehydrateFromTrx` (default **false**) rebuilds Copy for AI context after Reload from the latest Pilot TRX (same age/history gates as outcome rehydrate), with a clear provenance note in the markdown

## [1.20.0] — 2026-07-15

### Added
- **Mapping UX** — scoped runs with `unmapped > 0` list labels in Output (capped), command **Show Unmapped Scenarios** (QuickPick → reveal `.feature`), and pilot summary chip `{n} unmapped`
- **Core** — `TreeMappingReport` / `listUnmappedScopedLeaves` with stable labels (session report in memory only)

## [1.19.0] — 2026-07-15

### Added
- **Strict production** — `bddPilot.security.allowProductionRuns` (default **false**) blocks STAGE=`prod` until opt-in; confirmation modal still applies when enabled
- **Sanitizer audit** — redacts AWS Access Key Ids (`AKIA…`), PEM private key blocks, and generic `secret=` assignments (plus existing patterns)

### Changed
- **README Security** — documents production opt-in and expanded sanitizer coverage
- **envGuard** — `evaluateRun` supports deny vs confirm decisions for prod policy

## [1.18.1] — 2026-07-15

### Changed
- **Settings i18n** — `defaultStage` / `defaultMode` descriptions + enumDescriptions via `package.nls` EN/ES (Mode copy clarifies xUnit parallelism ≠ Debug session / runKind)

## [1.18.0] — 2026-07-15

### Added
- **Tree ↔ TE parity tests** — core contract suite for `displayMode` / container labels, leaf tags, outcome keys, and shared TRX mapping
- **`treeDisplaySettings` core** — typed `TreeDisplaySettings` / `TreeGroupBy` + pure parsers shared by tree and Test Explorer

### Changed
- Domain / tag container structural bases unified (`1 feature` singularization matches TE)
- Test Explorer reads display settings via `providers/treeSettings` (no longer coupled to `testTreeProvider` types)

## [1.17.0] — 2026-07-15

### Changed
- **Matching v2** — TRX / live / history → Gherkin leaves prefer Reqnroll `FeatureClass.ScenarioMethod` FQN tokens (and Theory `name: "value"` for Outline rows) over bare name `includes`
- **Call sites** — `trxTreeMapping`, `matchRunTarget`, tree live updates, Test Explorer apply, and failure artifact mapping share the FQN-first helpers

### Fixed
- Same scenario title in different features no longer cross-attributes outcomes when TRX carries a feature-class FQN
- Prefix siblings (e.g. `Place order` vs `Place order batch`) no longer collide under FQN matching

## [1.16.0] — 2026-07-15

### Added
- **Dashboard `runKind`** — history entries record session kind (`run` | `debug` | `profile`), independent of xUnit parallelism `mode`
- **Recent runs badges** — Debug / Profile badges on Env column (normal runs stay quiet)
- **Run API** — optional additive `runKind` on `PilotRunHistoryEntryDto` (no `apiVersion` bump)

### Changed
- **Execution profiles** — `bddPilot.runProfile` sets `runKind: profile` (Re-run Failed stays `run`)

## [1.15.1] — 2026-07-12

### Changed
- **Settings i18n (Capa C parcial)** — Spanish `enumDescriptions` + descriptions for 7 tree/feedback/outcomes settings via `package.nls.es.json`
- **Tests** — `packageNls.test.ts` validates configuration nls key parity EN/ES

## [1.15.0] — 2026-07-12

### Added
- **Env Tier 1 — `.env.<stage>.local`** — loader merges `config/.env.<stage>` → `.env.<stage>.local` → `.env.local` (last wins)
- **Hub env indicator** — execution hub tooltip shows env file basenames (or optional-missing hint) without values

### Changed
- **`resolveStageEnvFileStatus`** — core helper for file existence only (hub + tests)
- **Docs** — `env.example` and README document three-step load order and gitignore hints

## [1.14.0] — 2026-07-12

### Added
- **Discover enrich** — `pilot discover [--enrich]` and MCP `pilot_discover_bdd` param `enrich` (opt-in `dotnet test --list-tests`; outline examples + `executableTestCount`)
- **Rehydrate artifact** — TRX rehydrate with failures writes `bdd-pilot-last-failure.json` when no newer live artifact exists (TRX-only, no log)
- **README Agent recipes** — Copilot/Cursor workflow: map → filter → failure context → reopen workspace

### Changed
- **`buildCliDiscoverReport`** — async with 90s timeout, partial success via `listTestsWarnings`
- **MCP T2** — optional `testTarget` for enrich list-tests scope

## [1.13.0] — 2026-07-12

### Added
- **MCP Fase 2** — `registerMcpServerDefinitionProvider` auto-registers **BDD Pilot** MCP in VS Code 1.101+ / Cursor (no manual `mcp.json` when installed from VSIX)
- **VSIX headless bundle** — `dist/pilot-mcp.cjs` + `dist/headless/` at prepublish; packaged MCP skips runtime `tsc`
- **Last-failure artifact** — `TestResults/bdd-pilot-last-failure.json` (+ optional sanitized log) written after failed runs; cleared on all-pass
- **MCP T4** — `pilot_failure_context` accepts only `projectDir` when artifact exists (implicit `useLastFailure`)

### Changed
- **pilot-cli / pilot-mcp** — shared `pilot-out-test.js` resolves `BDD_PILOT_OUT_TEST` for VSIX vs repo dev
- **README** — Agent/MCP section documents VSIX auto-discovery path

## [1.12.0] — 2026-07-12

### Added
- **MCP Fase 1** — stdio server (`npm run pilot:mcp`) with 4 read-only tools: `pilot_analyze_log`, `pilot_discover_bdd`, `pilot_build_filter`, `pilot_failure_context` (thin wrapper over pilot-cli)
- **Security** — path jail (`BDD_PILOT_WORKSPACE_ROOT`), 5 MB artifact cap, sanitize on CLI diagnostics + failure-context + MCP payloads
- **Docs** — `config/mcp.json.example`, README Agent/CLI/MCP section

### Changed
- **pilot-cli analyze** — sanitizes diagnostic fields in JSON output
- **failure-context** — sanitizes failed-scenario error snippets and diagnostic lines in markdown

## [1.11.0] — 2026-07-10

### Added
- **pilot-cli v2** — headless subcommands on `npm run pilot`: `discover`, `build-filter`, `failure-context` (JSON stdout; stepping stone to MCP Fase 1)
- **Core** — `resolveCliFilterTarget()`, `buildCliDiscoverReport()`, `buildFailureSnapshotFromArtifacts()` with unit tests
- **CLI** — auto-compile `out-test/` when missing (`tsc -p tsconfig.test.json`)

## [1.10.0] — 2026-07-10

### Changed
- **Extension modularization** — extract activation wiring from `extension.ts` into `src/activation/` (commands, run execution, post-run, rehydrate, project hub, settings readers); no UX or API behavior change

## [1.9.5] — 2026-07-10

### Changed
- **Env docs** — `config/env.example` documents real load order (`.env.<stage>` → `.env.local`); removed misleading `.env.test.local` pattern
- **Stage confirmation copy** — generic `stg` prompt EN/ES (no vendor-specific tooling references)
- **Sample env** — `samples/minimal-bdd/config/.env.test` placeholder for dogfood and Capa B env-loaded verification

## [1.9.4] — 2026-07-09

### Changed
- **Iconography polish** — README tree preview asset updated (`pilot.svg`, summary row, toolbar); **Iconography** section documents codicon vocabulary and dual brand (`icon.png` vs `pilot.svg`)
- **Command palette icons** — `selectProject`, `openStatusBarHub`, `selectStage`, `selectMode`, `cycleTreeGroupBy`, `copyFailureContextForAi`

## [1.9.3] — 2026-07-09

### Changed
- **Binding gate pre-flight** — stage confirmation and binding gate run before “Running tests” progress and scope clear
- **Decline ≠ cancel** — rejecting gate or stage logs *Run not started* without cancel toast or clearing tree icons
- **Unbound prompt** — prefixed with *Before running tests* / *Antes de ejecutar tests* (EN/ES)
- **Test Explorer** — `run.started` and scope clear only after pre-flight passes

## [1.9.2] — 2026-07-08

### Changed
- **Scoped run summary** — pilot summary shows only live progress while running (no global rollup from other domains/scopes); `0/N` from run start
- **Progress notification** — no longer cancelable on dismiss; use toolbar Stop instead
- **Failure visibility** — progress message prefixes `! N failed —` when tests fail mid-run
- **Binding gate** — ambiguous-only runs append Output line that execution continues

## [1.9.1] — 2026-07-08

### Changed
- **Cancel during prep** — toolbar Stop and progress notification X work while `list-tests` discovers outline rows (before `dotnet test` starts)
- **Cancel toast** — generic *Run canceled* when no expected count; partial `N/M` preserved (including `0/M` before first test)

## [1.9.0] — 2026-07-08

### Added
- **Tree mapping report** — post-run Output line `{mapped}/{inScope} scenarios matched TRX` for scoped runs (EN/ES)
- **Tree `not_in_trx` parity** — scoped leaves without TRX match show skip icon + tooltip (Test Explorer parity)
- **Summary chip from store** — first failed error snippet on pilot summary row after rehydrate when no session diagnostic
- **`matchRunTarget` domain/tag** — run history attributes `featurePath` / `scenarioLine` for domain and tag runs

### Changed
- **Rehydrate gate** — restore outcomes only when on-disk TRX matches last history `trxPath`
- **Theory enrichment** — await `enrichTheoryRows()` before non-debug runs when outline discovery is pending

## [1.8.4] — 2026-07-08

### Changed
- **Pre-run binding gate UX** — ambiguous bindings log to Output only (no modal); unbound in `warn` mode uses a non-modal notification with Run anyway / Cancel (EN/ES)

## [1.8.3] — 2026-07-07

### Fixed
- **Dashboard flaky scenario links** — single webview script (`acquireVsCodeApi` once); resolve relative feature paths when opening `.feature`

## [1.8.2] — 2026-07-07

### Added
- **Live progress on pilot summary row** — tree summary description shows aggregated progress (`7/19 · 2 failed`) during runs via `formatProgressMessage` (EN/ES)

## [1.8.1] — 2026-07-07

### Added
- **Dashboard flaky table enriched** — average duration, last sanitized error snippet, click scenario to open `.feature` at scenario line (EN/ES)

## [1.8.0] — 2026-07-07

### Added
- **`bddPilot.run.configuration`** — optional `dotnet test --configuration` (`Debug` / `Release`)
- **`bddPilot.run.noBuild`** — pass `--no-build` when enabled
- **`bddPilot.run.runSettings`** — optional `.runsettings` path for `--settings` (run + debug parity)

## [1.7.3] — 2026-07-07

### Added
- **Dashboard last-run diagnostic** — top post-run diagnostic card in the webview dashboard (parity with tree summary v1.7.2)

### Changed
- **README** — v1.7.x features, who it's for / not for, configuration table, diagnostics surfacing

## [1.7.2] — 2026-07-06

### Added
- **Tree summary diagnostic** — top post-run diagnostic on the BDD tree summary row (chip + tooltip with hint)

### Changed
- Summary row icon shows `warning` / `info` when the last run has an error/warning diagnostic
- Shared `pickPrimaryDiagnostic` helper for toast and tree (same selection rules)

## [1.7.1] — 2026-07-06

### Added
- **Debug inline** — `bddPilot.debugNode` on BDD tree rows (parity with CodeLens / Test Explorer)
- **More menu** — toolbar overflow (`…`) for Re-run Failed and Execution Profiles

### Changed
- **GroupBy toolbar** — icon reflects current mode (`$(folder)` domain / `$(tag)` tag) with descriptive tooltips
- **Cancel** — visible in tree toolbar only while a run is active
- **Toolbar order** — Run · Search · Dashboard · Refresh · GroupBy · More

## [1.7.0] — 2026-07-06

### Added
- **Tree search visibility** — filter chip on summary row; persist per workspace; `bddPilot.clearSearch`; active search toolbar state
- **Run filtered** — `bddPilot.runFiltered` runs only visible scenarios when a filter is active (toolbar swaps with Run All)
- **`@tag` syntax** — tag-only matching when query starts with `@`
- **`bddPilot.tree.searchRunCap`** — confirmation before large filtered runs (default 80)
- **Keybinding** — `Ctrl+Alt+F` / `Cmd+Alt+F` to open search when BDD Pilot tree is focused

### Changed
- Summary row click opens search editor when a filter is active (dashboard when no filter)
- Search guide tooltips document Pilot Search vs workbench **Ctrl+F**

## [1.6.0] — 2026-07-05

### Added
- **Diagnostics hygiene** — framework-agnostic post-run copy; no dogfood references (CSV, UserProfileTracking) in default hints
- **`bddPilot.diagnostics.extendedRules`** (default `false`) — opt-in for cloud credentials, X-Ray, and API HTTP diagnostics
- **`bddPilot.feedback.diagnosticsInOutput`** — `summary` (default) | `full` | `off` for Output channel density
- **i18n EN/ES** for diagnostic titles, hints, and Output summary lines
- **Env missing notice** — log once per workspace/stage when `config/.env.{stage}` is absent

### Changed
- **`NO_TEST_USERS` → `TEST_DATA_SETUP`** in analyzer/CLI JSON output (generic test data / fixture messaging)
- **`TEST_RUN_FAILED`** hint and failure breakdown use generic category labels
- **Extended analyzers** (`AWS_CREDENTIALS`, `XRAY_CONFIG`, `API_HTTP_ERRORS`) run only when `extendedRules` is enabled

## [1.5.0] — 2026-07-05

### Added
- **Pre-run binding gate (P2b)** — optional check via BDD Guardian `resolveStep` before `dotnet test`; setting `bddPilot.preRun.bindingGate`: `off` | `warn` (default) | `block`
- **Unbound vs ambiguous** — `block` applies only to missing bindings; ambiguous steps always allow Run anyway
- **Output log** when gate is enabled but Guardian is unavailable (fail-open)

## [1.4.0] — 2026-07-05

### Added
- **Run API v1** — read-only `extension.exports` surface for companion extensions (BDD Jarvis): run history, last run snapshot, outcome rollup, completion events
- **`docs/EXTENSION_API.md`** — public API reference (pattern aligned with BDD Guardian)
- **Session run snapshot** — `getLastRun()` covers all completed/canceled runs including all-green; diagnostics cached at finish without exporting stdout

### Changed
- **`activate()`** returns `PilotRunApiV1` via `extension.exports`
- **Run history** — optional absolute `trxPath` persisted per entry
- **Reqnroll identifier matching** — `sanitizeIdentifier` aligned with Reqnroll `ToIdentifierPart` (hyphens/dots → `_` in generated class names); fixes scoped runs on features like `E-Commerce` / `Pre-order`

## [1.3.0] — 2026-07-02

### Added
- **Compact status bar hub** — single branded item `$(beaker) Pilot` with STAGE, mode, and project; click opens unified execution settings QuickPick (EN/ES)
- **Status bar display mode** — `bddPilot.statusBar.display`: `compact` (default) or `detailed` (legacy four items)
- **Hub descriptions** — STAGE and parallelism pickers show thread hints and stg/prod confirmation warnings; shared by hub and Command Palette
- **Activity bar badge** — numeric badge on the BDD Pilot sidebar icon while a run or debug session is active
- **Execution Settings command** — `BDD Pilot: Execution Settings` (`bddPilot.openStatusBarHub`)

### Changed
- **Execution feedback** — run/debug state in tree summary row (dynamic icon) and activity badge; compact status bar stays static (no spinner)
- **Pilot summary icon** — `loading~spin` during runs, `debug-alt` during debug, `history` when idle

## [1.2.8] — 2026-06-13

### Added
- **Run target performance** — when a solution is selected but exactly one BDD `.csproj` exists, `dotnet test` and `--list-tests` use that project for faster runs; feature discovery and picker label unchanged
- **Status bar solution hint** — tooltip recommends selecting the `.csproj` for faster runs when a solution is the active selection (EN/ES)

### Changed
- **Theory row enrichment debounce** — saving `.feature` files refreshes the tree immediately but coalesces `list-tests` calls (~2 s) to avoid repeated slow dotnet invocations

## [1.2.7] — 2026-06-13

### Added
- **Empty-state guide** — contextual pilot summary text and an informational guide row when no project is selected, no `.feature` files exist, or search filters hide all scenarios; Reqnroll/SpecFlow tooltip with README link; actions for *Select Test Project* and *Search Tests* where applicable (EN/ES)
- **Post-run feedback unified** — single toast after runs from BDD tree and Test Explorer; actionable diagnostics merged into the same message; `TEST_RUN_FAILED` excluded from toast (still in Output); cancel partial toast from Test Explorer; deduped `always` mode
- **Progress notification i18n** — live run progress messages localized (EN/ES via `bddPilot.locale`)

### Changed
- **Post-run toast enumDescriptions** — clarified `bddPilot.feedback.postRunToast` options in settings

## [1.2.6] — 2026-06-11

### Changed
- **Test Explorer `displayMode` parity** — native Test Explorer descriptions now follow `bddPilot.tree.displayMode`: `compact` hides all-passed roll-ups on domain/tag/feature folders, shows row counts on outlines, and hides leaf tags (failures always surface); `detailed` unchanged

### Fixed
- **BDD tree `detailed` roll-ups localized** — folder roll-up descriptions now use EN/ES labels in `detailed` mode (parity with `compact` and Test Explorer)

## [1.2.5] — 2026-06-11

### Added
- **`.slnx` solution support** — modern XML solution files (`dotnet` SDK 9.0.200+) are now accepted everywhere `.sln` was: `bddPilot.projectPath` (file or directory), the *Select Test Project* picker, and as explicit `dotnet test` target

### Fixed
- **Directory project path with a single solution** — resolving `bddPilot.projectPath` pointed at a directory containing one solution now stores the absolute solution path (was a bare file name)

## [1.2.3] — 2026-06-06

### Added
- **Tree display mode** — `bddPilot.tree.displayMode`: `detailed` (default) vs `compact` (less duplicate roll-ups on folders)
- **Pilot summary row** — clickable status line at the top of the BDD tree (`history` icon → dashboard); `buildPilotSummaryViewModel` shared with dashboard *Last known*
- **Dashboard scope labels** — run history stores `scopeLabel`; full-suite runs show **All tests** in the Scope column (localized)

### Changed
- **Compact tree** (opt-in) — global summary row for roll-up; structural folder labels; roll-up on containers only when tests failed; neutral folder icons; leaves show duration/error without tag clutter
- **Dashboard toolbar** — `$(graph)` opens the dashboard directly (no submenu flyout)
- **Summary row UX** — status-only label (`3 passed`, `Running…`); dashboard hint in tooltip only

### Fixed
- **Activation order** — register commands before tree summary / dashboard refresh
- **`copyFailureContextForAi`** — always registered (declared in manifest)

## [1.2.2] — 2026-06-04

### Added
- **Dashboard actions** — Show Output, Re-run Failed, and Copy for AI buttons (parity with post-run toast)
- **History re-run** — Re-run Failed from last history entry with failures when no session snapshot

## [1.2.1] — 2026-06-04

### Added
- **Dashboard — last known results** — snapshot from `OutcomeStore` (or last history entry) aligned with tree/Test Explorer after reload
- **Dashboard — TRX rehydrate notice** — session banner when v1.2 restores outcomes without a new run
- **Dashboard — scope column** — shows the filter used for each recent run
- **Canceled run history** — partial cancel runs recorded with `canceled` status; global KPIs exclude their pass/fail counts

## [1.2.0] — 2026-06-04

### Added
- **Outcome rehydration on activate** — restore pass/fail icons from the latest BDD Pilot TRX in `TestResults/` when opening the workspace (tree + Test Explorer)
- **Settings** — `bddPilot.outcomes.rehydrateOnActivate` (`on` | `off`) and `bddPilot.outcomes.rehydrateMaxAgeHours` (default 7 days)
- **BDD tree skip tooltips** — localized skip reason line on hover for `skipped` / `unknown` outcomes (parity with Test Explorer messaging)

### Changed
- **Project switch** — clears in-memory outcomes and rehydrates from the new project's latest Pilot TRX when eligible

## [1.1.0] — 2026-06-04

### Added
- **Post-debug results** — TRX logger on debug launch; tree and Test Explorer update when the BDD Pilot debug session ends
- **Status bar run indicator** — spinner while a run or debug session is active
- **Cancel partial preservation** — completed tests keep pass/fail; toast with `{completed}/{expected}` when known
- **Test Explorer skip reasons** — localized descriptions (`not in results`, `canceled before completion`, etc.)
- **Infra vs test failures** — SDK/host/no-TRX cases surface as `errored` in Test Explorer with actionable messages

### Changed
- **Unified run/debug policy** — block Debug while a run is active (and vice versa)
- **TRX `unknown` outcomes** — roll-up aware; leaves show skip reason instead of misleading pass/fail

## [1.0.0] — 2026-05-30

**First stable release** on the VS Code Marketplace — Reqnroll/SpecFlow BDD execution for VS Code and Cursor.

### Added
- **Post-run feedback** — sanitized error snippets on failed scenarios (tree description + hover, localized outcomes); domain roll-up tooltips; `bddPilot.feedback.postRunToast` for summary toast with Show Output, Re-run Failed, and Copy for AI
- **AI-ready failure context** (from 0.4.x) — clipboard markdown of the last failed run for Cursor/Copilot (`bddPilot.ai.*`)
- **Test Explorer parity** — localized outcomes, roll-ups, and durations aligned with the BDD tree
- **i18n EN/ES**, execution profiles, outline-row filters, runtime diagnostics, and secure multi-stage runs (`dev`/`test`/`stg`/`prod`)

### Highlights
- Gherkin tree grouped by **domain** or **@tag**; run feature, scenario, tag, or single outline row
- Native **Test Explorer** + CodeLens; TRX/Cucumber results, dashboard, re-run failed
- Works with any .NET BDD stack via `dotnet test` (API, Playwright, etc.)
- Pairs with [**BDD Guardian**](https://github.com/AngHelll/bdd-guardian) for step bindings and navigation

## [0.4.0] — 2026-05-30

### Added
- **AI-ready failure context** — command `BDD Pilot: Copy Failure Context for AI` copies structured markdown (run metadata, failed scenarios, analyzer diagnostics, sanitized output tail, evidence paths) to the clipboard; optional **Copy for AI** action on post-failure diagnostic toasts; settings `bddPilot.ai.enabled` and `bddPilot.ai.contextMaxOutputLines`

## [0.3.9] — 2026-05-30

### Changed
- Test Explorer visual parity with BDD tree — localized outcome and roll-up descriptions, duration in leaf descriptions (`bddPilot.tree.durationDisplay`), domain/feature container roll-ups; state rehydrated from `OutcomeStore` on refresh

## [0.3.8] — 2026-05-30

### Fixed
- Execution Profiles submenu toolbar button — codicon `$(list-selection)` on `contributes.submenus` (was grey placeholder)

## [0.3.7] — 2026-05-30

### Added
- i18n EN/ES — setting `bddPilot.locale` (`auto` | `en` | `es`); status bar, dashboard, CodeLens, command palette (nls), toasts, progress, and stg/prod confirmation dialogs

### Changed
- Marketplace publish scripts compare local version to Marketplace before `vsce publish`

## [0.3.6] — 2026-05-30

### Added
- Test Explorer grouped by `@tag` — follows `bddPilot.tree.groupBy` (`domain` | `tag`); run/debug from tag nodes with `Category=<tag>` filter; roll-up on tag folders

## [0.3.5] — 2026-05-30

### Added
- `npm run pilot -- analyze <log-file>` — headless CLI that returns JSON diagnostics for agents/CI (wraps `analyzer.ts`)

### Changed
- Marketplace dogfood Capa B checklist closed on VSIX 0.3.5; GitHub Release ↔ Marketplace publish sync

## [0.3.4] — 2026-05-30

### Added
- `npm run verify:local` — Capa A gate (compile, lint, unit tests, VSIX package)

### Changed
- Marketplace dogfood gate completed on v0.3.3 codebase; release sync through v0.3.4

## [0.3.3] — 2026-05-30

### Added
- Diagnostics for test host crash/abort, port already in use, and test execution timeout

## [0.3.2] — 2026-05-30

### Added
- Tree grouped by `@tag` — setting `bddPilot.tree.groupBy` (`domain` | `tag`) and toolbar toggle (tag icon)
- Run from tag group nodes maps to `Category=<tag>` filters (case-insensitive tag matching)
- Outcome roll-up on tag group folders

## [0.3.1] — 2026-05-30

### Added
- Theory row discovery from `dotnet test --list-tests` when scenarios have `<params>` but no Examples table in the feature file
- Parser support for `Scenarios` / localized Examples keywords and `stepParams` extraction from steps
- Shared `OutcomeStore` so Test Explorer keeps pass/fail across partial runs (scoped clear, like the BDD tree)
- Sample `Greetings.feature` using the `Scenarios:` keyword (Reqnroll + xUnit theory rows)

### Changed
- Test Explorer rebuilds from enriched domains and shows stored outcome descriptions between runs

## [0.3.0] — 2026-05-30

### Added
- `samples/minimal-bdd/` — minimal Reqnroll + xUnit project for CI smoke and extension discovery tests
- CI job `sample-smoke`: `dotnet test` on sample + tag/feature filter checks
- Unit tests (`sampleSmoke.test.ts`) validating parser, project locator, and filter builder against the sample
- `npm run dogfood` — automated pre-release smoke script (`scripts/dogfood-smoke.sh`)
- GitHub issue template for manual release dogfood checklist
- README Install section and tree preview asset (`media/readme-tree-preview.png`, source SVG in repo)

## [0.2.7] — 2026-05-29

### Changed
- Sync `ROADMAP.md` and `README.md` with v0.2.6 feature set, test count (96), and Marketplace readiness checklist

## [0.2.6] — 2026-05-29

### Fixed
- **FEED_AUTH** only triggers on NuGet restore failures, not API HTTP 401 during test execution

### Added
- Runtime diagnostics after test runs: pending/ambiguous steps, missing test users, AWS credentials, X-Ray config, API HTTP errors, and test-run summary breakdown

## [0.2.5] — 2026-05-29

### Added
- **Select Test Project** command and status bar picker for `.csproj` / `.sln` when auto-detect is ambiguous
- `CHANGELOG.md`, GitHub issue templates, PR template
- `dotnet test` passes explicit `.csproj` or `.sln` target when selected

### Changed
- Feature discovery uses workspace root when a solution is selected

## [0.2.4] — 2026-05-29

### Fixed
- Tree pass/fail decorations persist across partial runs; only in-scope tests reset before execution

### Added
- `runScope.ts` — pure logic for run-scope outcome keys

## [0.2.3] — 2026-05-29

### Added
- CodeLens **Run row** / **Debug row** on Scenario Outline Examples table lines
- CodeLens **Run all rows** on Scenario Outline headers
- `OutlineExample.line` in parser for CodeLens placement

## [0.2.2] — 2026-05-29

### Added
- Per-row Scenario Outline execution via VSTest `DisplayName~` filter
- Settings: `bddPilot.filter.featureClassSuffix`, `tagTraitName`, `outlineRowFilter`
- `config/env.example` and README section for optional `config/.env.<stage>`

## [0.2.1] — 2026-05-29

### Added
- Live execution progress (`7/19 · 5 passed, 2 failed`) during `dotnet test`
- Live tree and Test Explorer updates from xUnit stdout
- `LiveProgressParser` and `estimateTestCount()`

## [0.2.0] — 2026-05-29

### Added
- Scenario Outline example rows in tree and Test Explorer
- TRX mapping per outline row; tag inheritance for search/counts
- Domain/feature folder result roll-up and duration display settings

## [0.1.0] — 2026-05-29

### Added
- BDD tree, `dotnet test --filter`, STAGE/mode selector, TRX/Cucumber results
- Test Explorer, CodeLens, dashboard, execution profiles, diagnostics, output sanitizer
- MIT license; ecosystem link with [BDD Guardian](https://github.com/AngHelll/bdd-guardian)

[Unreleased]: https://github.com/AngHelll/bdd-pilot/compare/v0.3.1...HEAD
[0.3.1]: https://github.com/AngHelll/bdd-pilot/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/AngHelll/bdd-pilot/compare/v0.2.7...v0.3.0
[0.2.7]: https://github.com/AngHelll/bdd-pilot/compare/v0.2.6...v0.2.7
[0.2.6]: https://github.com/AngHelll/bdd-pilot/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/AngHelll/bdd-pilot/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/AngHelll/bdd-pilot/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/AngHelll/bdd-pilot/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/AngHelll/bdd-pilot/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/AngHelll/bdd-pilot/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/AngHelll/bdd-pilot/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/AngHelll/bdd-pilot/releases/tag/v0.1.0
