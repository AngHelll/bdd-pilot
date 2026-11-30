import { PilotLocale } from "./locale";

const EN = {
  "statusBar.stageTooltip": "BDD Pilot: select environment",
  "statusBar.modeTooltip": "BDD Pilot: select parallelism mode",
  "statusBar.projectTooltip": "BDD Pilot: select test project or solution",
  "statusBar.solutionSlowHint":
    "Running against the full solution can be slower. Select the .csproj test project for faster runs.",
  "statusBar.projectMissingTooltip":
    "BDD Pilot: select test project — multiple or none detected",
  "statusBar.stageLabel": "STAGE",
  "statusBar.modeLabel": "mode",
  "statusBar.projectNotSet": "project: (not set)",
  "statusBar.running": "Running…",
  "statusBar.runningTooltip": "BDD Pilot test run in progress — click to cancel",
  "statusBar.debugRunningTooltip": "BDD Pilot debug session in progress — stop from the Debug toolbar",
  "statusBar.compactProjectNotSet": "(not set)",
  "statusBar.hubTooltipTitle": "BDD Pilot — Gherkin cockpit (STAGE · mode · project)",
  "statusBar.hubTooltipStage": "Environment (STAGE)",
  "statusBar.hubTooltipMode": "Parallelism",
  "statusBar.hubTooltipProject": "Test target",
  "statusBar.hubTooltipEnv": "Env files: {files}",
  "statusBar.hubTooltipEnvMissing": "Env: no file for this stage (optional)",
  "statusBar.hubTooltipRunFlags": "Run flags: {flags}",
  "statusBar.hubTooltipAction": "Click to change STAGE, mode, or project",
  "statusBar.hubRunningHint":
    "Gherkin run in progress — cancel from the Pilot tree toolbar or summary row",
  "statusBar.hubCancel": "Cancel run",
  "statusBar.hubCancelDetail": "Stop the current Gherkin run",
  "statusBar.hubSectionStage": "Environment (STAGE)",
  "statusBar.hubSectionMode": "Parallelism",
  "statusBar.hubSectionProject": "Test target",

  "hub.stage.dev": "Local development",
  "hub.stage.test": "Integration (default)",
  "hub.stage.stg": "$(warning) Requires confirmation",
  "hub.stage.prod": "$(warning) Requires confirmation · production",
  "hub.mode.debug": "1 thread · sequential",
  "hub.mode.parallel": "4 threads · parallel collections",
  "hub.mode.ci": "8 threads · parallel assemblies",

  "badge.running": "BDD Pilot test run in progress",
  "badge.debugging": "BDD Pilot debug session in progress",

  "dashboard.panelTitle": "BDD Pilot Dashboard",
  "dashboard.title": "BDD Pilot Dashboard",
  "dashboard.subtitle": "Gherkin run history and quality signals for your BDD suite.",
  "dashboard.statRuns": "runs",
  "dashboard.statPassed": "passed (all runs)",
  "dashboard.statFailed": "failed (all runs)",
  "dashboard.recentRuns": "Recent Gherkin runs",
  "dashboard.noRuns": "No Gherkin runs recorded yet.",
  "dashboard.emptyHint":
    "Run scenarios from the <strong>BDD Pilot</strong> Gherkin tree (play on a feature or scenario). History is per workspace — not related to execution profiles.",
  "dashboard.flakyTitle": "Flaky scenarios (recent window)",
  "dashboard.flakyEmpty": "Not enough data yet (need 2+ runs per scenario).",
  "dashboard.colWhen": "When",
  "dashboard.colEnv": "Env",
  "dashboard.colPass": "Pass",
  "dashboard.colFail": "Fail",
  "dashboard.colSkip": "Skip",
  "dashboard.colDuration": "Duration",
  "dashboard.colScenario": "Scenario",
  "dashboard.colFailureRate": "Failure rate",
  "dashboard.colAvgDuration": "Avg duration",
  "dashboard.colLastError": "Last error",
  "dashboard.flakyNoError": "—",
  "dashboard.flakyOpenFailed": "Could not open feature file.",
  "dashboard.lastKnownTitle": "Last known results",
  "dashboard.lastKnownEmpty": "No results yet",
  "dashboard.lastKnownFromLiveSession": "From current session outcomes",
  "dashboard.lastKnownFromHistory": "From last recorded run ({when})",
  "dashboard.lastKnownFromRehydrate": "Restored from TestResults (not a new test run)",
  "dashboard.lastRunDuration": "Last run duration: {duration}",
  "dashboard.lastRunWhen": "Last run: {when}",
  "dashboard.firstFailureTitle": "First stored failure",
  "dashboard.firstFailureTitleOf": "First stored failure · 1 of {count}",
  "dashboard.firstFailureDuration": "Duration: {duration}",
  "dashboard.latestPassed": "passed",
  "dashboard.latestFailed": "failed",
  "dashboard.latestSkipped": "skipped",
  "dashboard.historyOneRun": "1 run",
  "dashboard.historyManyRuns": "{count} runs",
  "dashboard.historyTotals": "History · {runs} · {passed} passed · {failed} failed",
  "dashboard.historyCanceled": "{count} canceled",
  "dashboard.rehydrateNotice":
    "Outcomes restored from TestResults/{file} — not a new test run.",
  "dashboard.colScope": "Scope",
  "dashboard.statusCanceled": "canceled",
  "dashboard.runKind.debug": "Debug",
  "dashboard.runKind.profile": "Profile",
  "dashboard.statCanceled": "canceled",
  "dashboard.scopeCanceled": "— (canceled)",
  "dashboard.scopeAllTests": "All tests",
  "dashboard.actionsTitle": "Actions",
  "dashboard.primaryDiagnosticTitle": "Last run diagnostic",
  "dashboard.actionShowOutput": "Show Output",
  "dashboard.actionRerunFailed": "Re-run Failed",
  "dashboard.actionCopyForAi": "Copy for AI",
  "dashboard.actionsTarget": "Last failed run · {stage}/{mode} · {failed} failed · {when}",
  "dashboard.actionRerunDisabled": "No failed-test filter available",
  "dashboard.actionCopyDisabledHistory":
    "Available after a run in this session (output not stored in history)",
  "dashboard.filterStage": "Stage",
  "dashboard.filterOutcome": "Outcome",
  "dashboard.filterRunKind": "Session",
  "dashboard.filterAll": "All",
  "dashboard.filterAnyFailure": "Any failure",
  "dashboard.filterAllPassed": "All passed",
  "dashboard.filterCanceled": "Canceled",
  "dashboard.filterRun": "Run",
  "dashboard.filterReset": "Reset filters",
  "dashboard.filterNoMatches": "No runs match the current filters.",
  "dashboard.clearHistory": "Clear all history",
  "dashboard.clearHistoryConfirm":
    "Clear every saved run in this workspace, including other projects and runs with no project? Tree results stay.",
  "dashboard.clearHistoryAction": "Clear all history",
  "dashboard.filterProject": "Project",
  "dashboard.projectThis": "This project · {label}",
  "dashboard.projectThisBare": "This project",
  "dashboard.projectAll": "All",
  "dashboard.projectUnknown": "No project",
  "dashboard.projectEmpty": "No saved runs for this project.",
  "dashboard.projectEmptyHint": "All and No project still show the other saved runs.",
  "dashboard.totalsScopeThis": "This project · {label}",
  "dashboard.totalsScopeThisBare": "This project",
  "dashboard.totalsScopeAll": "All projects",
  "dashboard.totalsScopeUnknown": "No project",
  "dashboard.flakyScope": "Counts use every saved run, not the project filter.",
  "dashboard.tabRuns": "Runs",
  "dashboard.tabDetail": "Detail",
  "dashboard.chartLabel": "Last {count} runs",
  "dashboard.chartBar": "{passed} passed, {failed} failed, {skipped} skipped",
  "evidence.currentTrx": "Accepted TRX",
  "evidence.currentCucumber": "Accepted Cucumber",
  "evidence.cucumberClock": "Accepted based on the report's modification time.",
  "evidence.canceledTrx": "Canceled · Accepted TRX",
  "evidence.canceledCucumber": "Canceled · Accepted Cucumber",
  "evidence.partialLive": "Partial · Live output",
  "evidence.partialLiveDetail": "Counts are from output captured before an accepted report.",
  "evidence.restoredTrx": "Restored from TRX",
  "evidence.noEvidence": "No accepted evidence",
  "evidence.noEvidenceDetail": "This run did not leave an accepted report.",
  "timing.hero.listTests": "Longest observed: list-tests wait, {duration}.",
  "timing.hero.listTestsUnfinished":
    "Longest observed: list-tests wait, {duration}. Unfinished observations excluded.",
  "timing.hero.process": "Longest observed: test process, {duration}.",
  "timing.hero.processUnfinished":
    "Longest observed: test process, {duration}. Unfinished observations excluded.",
  "timing.hero.resultRead": "Longest observed: reading results, {duration}.",
  "timing.hero.resultReadUnfinished":
    "Longest observed: reading results, {duration}. Unfinished observations excluded.",
  "timing.hero.tie": "Longest observed: {kinds}, {duration}.",
  "timing.hero.tieUnfinished": "Longest observed: {kinds}, {duration}. Unfinished observations excluded.",
  "timing.hero.debug": "Debug session, including pauses.",
  "timing.hero.title.listTests": "Finished before the recorded duration.",
  "timing.hero.title.process": "The child process Pilot launched, not exclusive scenario time.",
  "timing.hero.title.resultRead": "Pilot reading the report, not scenario time.",
  "timing.hero.title.debug": "The recorded duration includes time spent stopped.",
  "timing.recorded": "Recorded duration: {duration}.",
  "timing.recordedAbsent": "The recorded duration was not observed.",
  "timing.beforeClock": "Before the recorded duration, list-tests waits totaled {duration}.",
  "timing.beforeClockNone": "This run did not wait for list-tests.",
  "timing.beforeClockIncomplete": "A list-tests wait did not finish. There is no combined total.",
  "timing.listTests.measured":
    "list-tests wait: {duration}. This is time Pilot waited. It does not show that the child process had exited.",
  "timing.listTests.notApplicable": "list-tests does not apply to this run.",
  "timing.listTests.incomplete": "A list-tests wait did not finish. No duration is recorded for it.",
  "timing.listTests.notObserved": "The list-tests wait was not observed.",
  "timing.process.measured":
    "Test process, from the observed spawn to the observed close: {duration}. This is not exclusive scenario execution time.",
  "timing.process.notApplicable": "Pilot did not launch a child test process.",
  "timing.process.incomplete": "The test process close was not observed. No process duration is recorded.",
  "timing.process.notObserved": "The test process was not observed.",
  "timing.process.canceled":
    "The process interval ended after cancellation. The duration is the time until close.",
  "timing.resultRead.measured": "Reading results: {duration}.",
  "timing.resultRead.incomplete": "Reading results did not finish. No duration is recorded.",
  "timing.resultRead.notObserved": "Reading results was not observed.",
  "timing.unattributed":
    "Unattributed time inside the monotonic bracket, not a subtraction from the recorded duration: {duration}.",
  "timing.scenarios.absent": "No accepted scenario durations.",
  "timing.scenarios.complete":
    "Accepted scenario durations total {duration} across {count} rows. That is time the report attributes to scenarios. It is not subtracted from the process.",
  "timing.scenarios.partial":
    "Accepted scenario durations that are present total {duration} across {count} rows. {missing} rows have no duration and are not counted as zero. That is time the report attributes to scenarios. It is not subtracted from the process.",
  "timing.scenarios.exceedsProcess":
    "The scenario total is greater than the process interval. Pilot does not treat the difference as overhead.",
  "timing.kind.listTests": "list-tests wait",
  "timing.kind.process": "test process",
  "timing.kind.resultRead": "reading results",
  "timing.row.recorded": "Recorded",
  "timing.row.unattributed": "Unattributed",
  "timing.row.scenarios": "Scenarios",
  "timing.row.listTestsTotal": "list-tests, total",
  "timing.value.notApplicable": "Does not apply",
  "timing.value.incomplete": "Not finished",
  "timing.value.notObserved": "Not observed",
  "timing.value.afterCancel": "{duration} · after cancel",
  "timing.value.scenariosNone": "None",
  "timing.value.scenarios": "{duration} · {count}",
  "timing.value.scenariosPartial": "{duration} · {count}, {missing} missing",
  "timing.notes.summary": "About these times",
  "timing.notes.clocks":
    "list-tests waits finish before the recorded duration, which starts when the TRX is designated. A wait is time Pilot held, not proof the child had exited.",
  "timing.notes.noTotal": "A list-tests wait did not finish, so there is no combined total.",
  "timing.notes.process":
    "The test process is the child Pilot launched, from the observed spawn to the observed close. It is not exclusive scenario time.",
  "timing.notes.scenarios":
    "Scenario figures come from the report. They are not subtracted from the process, and a row without a duration is not zero.",
  "timing.notes.exceeds":
    "The scenario total is greater than the process interval. That difference is not overhead.",
  "timing.notes.unattributed":
    "Unattributed time sits inside the monotonic bracket. It is not a subtraction from the recorded duration.",
  "timing.notes.debug":
    "This recorded duration is the debug session, including time spent stopped. Pilot did not time a child test process.",
  "evidence.staleCucumber": "The Cucumber report is older than this run.",
  "evidence.trxUnusable": "The TRX for this run could not be used.",
  "evidence.cucumberUntied": "The Cucumber report could not be tied to this run.",
  "evidence.detailStatusCompleted": "Completed",
  "evidence.detailStatusCanceled": "Canceled",
  "evidence.detailProject": "Project · {label}",
  "evidence.detailExternal": "Target outside the workspace",
  "evidence.detailRoot": "Workspace root",
  "evidence.originTree": "Tree",
  "evidence.originCodeLens": "CodeLens",
  "evidence.originCommand": "Command",
  "evidence.originTestExplorer": "Test Explorer",
  "evidence.originDashboard": "Dashboard",
  "evidence.detailLive": "Live output",
  "evidence.chartCanceled": "Canceled · {passed} passed, {failed} failed, {skipped} skipped",
  "dashboard.flakyOpen": "Open",
  "dashboard.flakyOpenLabel": "Open {name}",
  "scenarioHistory.title": "Scenario history — {name}",
  "scenarioHistory.empty": "No history for this scenario yet.",
  "scenarioHistory.parentNote": "Showing history for the parent scenario (outline row not recorded separately).",
  "scenarioHistory.openFeature": "Open feature",
  "scenarioHistory.placeholder": "Select a past run",
  "toast.scenarioHistoryNeedLeaf": "Select a scenario or outline row in the BDD Pilot tree.",

  "tree.summaryEmpty": "Run Gherkin scenarios from the Pilot tree to see results.",
  "tree.emptyNoProject": "Select a BDD test project to begin.",
  "tree.emptyNoFeatures": "No .feature files found in this project.",
  "tree.emptySearchNoMatch": "No scenarios match the current filter.",
  "tree.guideNoProject.title": "No test project selected",
  "tree.guideNoProject.subtitle": "Click to choose a .csproj or solution",
  "tree.guideNoFeatures.title": "BDD features not found",
  "tree.guideNoFeatures.subtitle": "Add Reqnroll/SpecFlow .feature files to run tests here",
  "tree.guideNoFeatures.tooltip":
    "BDD Pilot runs **Reqnroll/SpecFlow** scenarios from `.feature` files — not plain xUnit unit tests.\n\nAdd a `Features/` folder with Gherkin scenarios, or open a repo that already has them.\n\n[Learn more](https://github.com/AngHelll/bdd-pilot#quick-start)",
  "tree.guideSearch.title": "No matching scenarios",
  "tree.guideSearch.subtitle": "Clear or change the search filter",
  "tree.guideSearch.tooltip":
    "The active tree filter hid every scenario. Use **Search Tests** to change or clear the filter.\n\n**Pilot Search** filters which scenarios you can run. **Ctrl+F** (Cmd+F on Mac) only highlights rows in the list — it does not change the run scope.",
  "tree.summaryRunning": "Running Gherkin…",
  "tree.notStartedDetail": "Detail is in the BDD Pilot terminal.",
  "tree.outputsRemoved": "Build outputs removed · next run rebuilds",
  "tree.outputsMissingNoBuild": "No build outputs · no-build is on",
  "tree.buildFilesInUse": "Build files are in use",
  "tree.summaryRehydrate": "Restored (not a new run)",
  "tree.pilotSummaryHint": "Click for Gherkin run history and dashboard",
  "tree.pilotSummaryEditFilter": "Click to edit tree search filter",
  "tree.pilotSummaryCancelHint": "Click to cancel the current Gherkin run",
  "tree.summaryStageChip": "STAGE: {stage}",
  "tree.identity": "Pilot · {by}",
  "tree.identityWithStage": "Pilot · STAGE {stage} · {by}",
  "tree.identityByDomain": "by domain",
  "tree.identityByTag": "by @tag",
  "tree.labelScenario": "Scenario: {name}",
  "tree.labelOutline": "Outline: {name}",
  "tree.labelExample": "Example: {name}",
  "tree.summaryFilterChip": "Filter: {query}",
  "tree.summaryFilterTooltip":
    "Active filter: **{query}**\n\nPilot Search filters which scenarios you can run. **Ctrl+F** only highlights in the list.\n\nUse **Clear Search Filter** or empty the search box to show all tests.",
  "tree.summaryDiagnosticChip": "⚠ {title}",
  "tree.summaryStoreFailureChip": "⚠ {title}",
  "tree.summaryDiagnosticTooltip": "**{code}** — {title}\n\n{hint}",
  "tree.outlineRowCountOne": "1 row",
  "tree.outlineRowCount": "{count} rows",
  "tree.leafPending": "not run",
  "tree.a11y.levelSummary": "Summary",
  "tree.a11y.levelDomain": "Domain",
  "tree.a11y.levelTag": "Tag",
  "tree.a11y.levelFeature": "Feature",
  "tree.a11y.levelScenario": "Scenario",
  "tree.a11y.levelOutline": "Outline",
  "tree.a11y.levelExample": "Example",
  "tree.a11y.levelGuide": "Guide",
  "tree.a11y.running": "Running",

  "codeLens.run": "$(play) Run",
  "codeLens.debug": "$(debug) Debug",
  "codeLens.runFeature": "$(play) Run Feature",
  "codeLens.debugFeature": "$(debug) Debug Feature",
  "codeLens.runRow": "$(play) Run row",
  "codeLens.debugRow": "$(debug) Debug row",
  "codeLens.runAllRows": "$(play) Run all rows",
  "codeLens.debugAllRows": "$(debug) Debug all rows",

  "toast.dashboardEmpty":
    "Dashboard opened. Run tests from the BDD Pilot tree to record history here.",
  "toast.noActiveRun": "No test run is currently active.",
  "toast.noFailedRerun": "No failed tests from the last run to re-run.",
  "toast.rerunUnavailable":
    "The last run had failures, but their selection cannot be recovered.",
  "toast.profileSaved": 'Saved profile "{name}".',
  "toast.profileRemoved": 'Removed profile "{name}".',
  "toast.noProfilesRun":
    "No saved execution profiles. Use Command Palette → 'BDD Pilot: Save Execution Profile'. For run history and flaky stats, use the graph icon (Show Dashboard).",
  "toast.noProfilesManage": "No saved profiles.",
  "toast.treeGroupByTag": "BDD Pilot tree: group by @tag.",
  "toast.treeGroupByDomain": "BDD Pilot tree: group by domain.",
  "toast.runInProgress":
    "A test run is already in progress. Cancel from the tree toolbar or summary row.",
  "toast.forceUnlock":
    "Busy lock cleared. You can run again. If a terminal build is still running, wait for it to finish.",
  "toast.debugWhileRunning":
    "Stop the current run before starting a debug session. Cancel from the tree toolbar or summary row.",
  "toast.debugAlreadyActive": "A BDD Pilot debug session is already active.",
  "toast.debugNoTrx":
    "Debug session ended. No test results file was produced — check the terminal.",
  "toast.debugNoDebugger":
    "No C# debugger available to attach. Install a C# extension with debugging support.",
  "toast.debugMtpNoAttach":
    "BDD Pilot cannot attach the debugger: this Microsoft Testing Platform run does not print a process id. The tree is free.",
  "toast.runCanceled": "Run canceled.",
  "toast.runCanceledPartial": "Run canceled — {completed}/{expected} tests finished.",
  "toast.projectNotFound":
    "BDD Pilot: could not locate the .NET test project. Use 'Select Test Project' or set 'bddPilot.projectPath'.",
  "toast.discoverEmptyScope":
    "No Gherkin leaves in this scope. The run will not start.",
  "toast.runTargetUnresolved":
    "This feature is not in the discovered tree. Save the file, refresh BDD Pilot, and select the test project. The run will not start.",
  "toast.outlineRowIdentical":
    "Two rows in this scenario have the same values. The run includes every identical row, not the whole scenario.",
  "toast.selectionApproximate":
    "This selection may include additional tests or omit requested tests.",
  "toast.discoverListedZero":
    "The filter listed 0 tests (Gherkin scope is non-empty). The run will continue.",
  "toast.noProjectsFound":
    "No .NET test projects found. Add .feature files and a .csproj, or set bddPilot.projectPath.",
  "toast.multiProjectPrompt": "BDD Pilot found multiple test projects. Select which one to use.",
  "toast.noFailureContext": "No failed run to copy. Run tests first and wait for failures.",
  "toast.failureContextCopied": "Failure context copied to clipboard.",
  "toast.noEffectiveCommand": "No recent run to copy. Run or debug tests with BDD Pilot first.",
  "toast.noMatchingReport": "No mapping report in this session. Run tests with BDD Pilot first.",
  "toast.matchingDebugNoGaps": "Last mapping report has no gaps (unmapped / unused / ambiguous / shared).",
  "toast.matchingDebugCopied": "Matching debug pack copied to clipboard.",
  "log.matchingHealth": "Matching health: {buckets}",
  "log.failConcentrationTip":
    "Tip: {fails}/{total} failures are in {container}. Re-run that domain or tag instead of Run All to limit fixture cascades.",
  "scopedRunNudge.message":
    "This suite looks large (multiple domains or tags). A scoped run usually isolates fixture or environment cascades better than Run All.",
  "scopedRunNudge.detail": "{containers} groups · ~{leaves} tests (estimated)",
  "scopedRunNudge.pickDomainPlaceholder": "Select a domain to run",
  "scopedRunNudge.pickTagPlaceholder": "Select a tag to run",
  "scopedRunNudge.pickCount": "~{count} tests",
  "action.pickDomainScope": "Pick a domain…",
  "action.pickTagScope": "Pick a tag…",
  "action.continueRunAll": "Continue Run All",
  "action.dontAskThisSession": "Don’t ask this session",
  "toast.effectiveCommandCopied": "Effective dotnet command copied to clipboard.",
  "ai.rehydratedFromTrxNote":
    "Source: rehydrated from TRX `{file}` (may not match current code).",
  "toast.failureContextProdWarning":
    "This context may include staging or production environment details. Review before sharing with external AI.",
  "toast.runSummary": "{failed} failed, {passed} passed, {skipped} skipped ({total} total)",
  "toast.runSummaryFailures": "{failed} failed, {passed} passed ({total} total)",
  "toast.runFailedShort": "{failed} failed",
  "toast.runInfraFallback":
    "The test run did not complete successfully. Check the BDD Pilot output for details.",
  "toast.searchNoMatches": "No scenarios match the current filter.",
  "toast.runFilteredConfirm": "Run {count} filtered tests?",
  "action.runFiltered": "Run filtered",
  "action.clearSearch": "Clear filter",

  "prompt.searchFilter": "Filter by name, tag (@Smoke), or path…",
  "prompt.searchClear": "Leave empty to clear the filter",
  "prompt.selectStage": "Current: {current}. Select environment (STAGE)",
  "prompt.selectMode": "Current: {current}. Select parallelism mode",
  "prompt.profileName": "Profile name",
  "prompt.profileFilter": "Filter expression",
  "prompt.profileFilterExample": "Category=Smoke or FullyQualifiedName~LoginFeature",
  "prompt.selectProfileRun": "Select an execution profile",
  "prompt.selectProfileDelete": "Select a profile to delete",
  "prompt.selectProject": "Select test project or solution for BDD Pilot",

  "progress.running": "Running tests ({stage}/{mode})",
  "progress.discovering": "Discovering outline rows…",
  "progress.debugging": "Debugging tests ({stage})",
  "progress.starting": "Starting…",
  "progress.failurePrefix": "! {count} failed — ",
  "progress.quietPrefix": "waiting — ",
  "progress.doneCount": "{count} done",

  "envGuard.prodConfirm":
    "You are about to run tests against PRODUCTION. This may affect live data and trigger external reporting. Continue?",
  "envGuard.stageConfirm":
    "You are about to run tests against the '{stage}' environment. This may use staging data or external services. Continue?",
  "envGuard.prodBlocked":
    "Production runs are blocked. Enable Setting «BDD Pilot › Security: Allow Production Runs» (bddPilot.security.allowProductionRuns), then confirm the production warning.",
  "envGuard.dryCount": "{count} tests (estimated)",

  "action.run": "Run",
  "action.debug": "Debug",
  "action.selectProject": "Select Project",
  "action.showOutput": "Show terminal",
  "action.runAndBuild": "Run and build",
  "action.copyForAi": "Copy for AI",
  "action.copyAnyway": "Copy anyway",
  "action.rerunFailed": "Re-run Failed",
  "action.jumpToFailure": "Jump to failure",
  "toast.noFailedScenarios": "No failed scenarios in the current tree results.",
  "toast.noFailedScenariosFocus": "No failed scenarios to focus in the tree.",

  "bindingGate.skipped": "Binding gate skipped: {reason}",
  "bindingGate.skipReason.notInstalled":
    "BDD Guardian not installed (install anghelll.bdd-guardian v0.8.3+ to enable pre-run binding checks)",
  "bindingGate.skipReason.disabled": "BDD Guardian is disabled in this workspace",
  "bindingGate.skipReason.notReady": "BDD Guardian index is not ready yet",
  "bindingGate.skipReason.unsupported":
    "BDD Guardian does not expose resolveStep (upgrade to v0.8.3+)",
  "bindingGate.skipReason.error": "BDD Guardian could not be activated",
  "bindingGate.modalSummary":
    "{total} binding issue(s) in run scope ({unbound} unbound, {ambiguous} ambiguous).",
  "bindingGate.outputHeader": "[bdd-pilot] Binding check:",
  "bindingGate.outputAmbiguousSummary": "{count} ambiguous binding(s) in run scope.",
  "bindingGate.ambiguousContinue":
    "Ambiguous bindings do not block this run — tests will execute.",
  "bindingGate.preflightTitle": "Before running tests",
  "bindingGate.promptUnboundSummary": "{count} unbound step(s) in run scope.",
  "bindingGate.promptWarn":
    "{count} steps have no binding. Tests will not start unless you choose Run anyway.",
  "bindingGate.promptBlock": "{count} steps have no binding. Tests will not start.",
  "runNotStarted.gate": "Tests did not start · {count} steps have no binding",
  "runNotStarted.gateNoCount": "Tests did not start · steps have no binding",
  "runNotStarted.stage": "Tests did not start · stage not confirmed",
  "runNotStarted.prod": "Tests did not start · production is blocked",
  "runNotStarted.emptyScope": "Tests did not start · no scenarios in this scope",
  "runNotStarted.unresolved": "Tests did not start · feature is not in the tree",
  "runNotStarted.outputsMissing": "Tests did not start · no build outputs",
  "bindingGate.modalMore": "+{count} more",
  "bindingGate.issueUnbound": "[unbound]",
  "bindingGate.issueAmbiguous": "[ambiguous]",
  "bindingGate.runAnyway": "Run anyway",
  "bindingGate.cancel": "Cancel",
  "bindingGate.ok": "OK",

  "tooltip.errorLine": "Error: {snippet}",
  "tooltip.skipReasonLine": "Skip: {reason}",
  "log.rehydrateRestored":
    "Restored test outcomes from TestResults/{file} ({passed} passed, {failed} failed, {skipped} skipped, {total} total).",
  "log.rehydrateSkippedHistoryMismatch":
    "Skipped outcome rehydrate: TRX on disk does not match last run history.",
  "log.treeMapping":
    "Tree mapping: {mapped}/{inScope} scenarios matched TRX ({unmapped} unmapped in run scope).",
  "log.treeMappingUnmappedItem": "  unmapped: {label}",
  "log.treeMappingUnmappedMore": "  … and {count} more unmapped",
  "log.treeMappingUnused":
    "TRX unused: {unused}/{trxTotal} rows did not map to a Gherkin leaf.",
  "log.treeMappingUnusedGherkin": "  Unused TRX (gherkin-like): {count}",
  "log.treeMappingUnusedGherkinMore": "  … and {count} more gherkin-like unused",
  "log.treeMappingUnusedOther": "  Unused TRX (other): {count}",
  "log.treeMappingUnusedOtherMore": "  … and {count} more other unused",
  "log.treeMappingUnusedItem": "  unused: {testName}",
  "log.treeMappingUnusedMore": "  … and {count} more unused",
  "log.treeMappingAmbiguous":
    "TRX ambiguous: {count} Gherkin leaves matched more than one TRX row (first applied).",
  "log.treeMappingAmbiguousItem": "  ambiguous: {label} ({count} rows)",
  "log.treeMappingAmbiguousMore": "  … and {count} more ambiguous",
  "log.treeMappingShared":
    "TRX shared: {count} TRX rows applied to more than one Gherkin leaf.",
  "toast.noUnmappedScenarios": "No unmapped scenarios from the last scoped run.",
  "toast.unmappedOpenFailed": "Could not open the feature file for that scenario.",
  "quickPick.unmappedPlaceholder": "Unmapped scenarios (last scoped run)",
  "tree.summaryUnmappedChip": "{count} unmapped — Show Unmapped",
  "tree.summaryTrxCounts": "TRX {passed} passed, {failed} failed, {skipped} skipped",
  "tree.summaryTrxTooltip":
    "TRX counts include tests not mapped to Gherkin (mixed solution or outlines).",
  "log.envLoaded":
    "[bdd-pilot] Loaded environment from {files} ({count} variables, values hidden).",
  "log.envMissing":
    "[bdd-pilot] No config/.env.{stage} found. Tests will rely on the current process environment.",
  "log.runNotStarted": "[bdd-pilot] Run not started.",
  "log.runNotStartedStage": "[bdd-pilot] Stage confirmation declined.",
  "log.runNotStartedGate": "[bdd-pilot] Binding gate declined.",
  "log.runNotStartedProd":
    "[bdd-pilot] Production run blocked (enable bddPilot.security.allowProductionRuns).",
  "log.sectionRun": "[bdd-pilot] ── Run ──",
  "log.sectionResults": "[bdd-pilot] ── Results ──",
  "log.sectionDiagnostics": "[bdd-pilot] ── Diagnostics ──",
  "log.reviewFirst": "[bdd-pilot] Review first: {buckets}",
  "log.reviewFirstThen": "then",
  "log.hotspot": "[bdd-pilot] Hotspot: {domain} ({count} fails)",
  "toast.reviewFirstHint": "Review first: {bucket} ({count})",
  "toast.noFailureClasses": "No failure classes to filter in the current results.",
  "prompt.filterFailuresByClass": "Filter tree to failure class",
  "log.runContext": "[bdd-pilot] {stage} · {mode} · {scope} · {time}",
  "log.runContextAll": "all",
  "log.preRunDry": "[bdd-pilot] {summary}",

  "diagnostic.output.header": "\n[bdd-pilot] Diagnostics:",
  "diagnostic.output.summaryLine":
    "[bdd-pilot] Diagnostics: {code} — {title} (+{more} more). Open Output for full log.",
  "diagnostic.output.summaryLineSingle":
    "[bdd-pilot] Diagnostics: {code} — {title}. Open Output for full log.",
  "diagnostic.output.hintPrefix": "→",

  "diagnostic.byDomain.header": "[bdd-pilot] Diagnostics by domain:",
  "diagnostic.byDomain.line": "  {domain}: {buckets} ({total})",
  "diagnostic.byDomain.more": "  … and {count} more domains",
  "diagnostic.byDomain.unmapped": "_(unmapped)_",

  "diagnostic.breakdown.pending": "{n} pending/missing step definition(s)",
  "diagnostic.breakdown.testData": "{n} test data / fixture setup failure(s)",
  "diagnostic.breakdown.nullRef": "{n} NullReferenceException (often failed setup/Given steps)",
  "diagnostic.breakdown.apiHttp": "{n} API/HTTP error(s)",
  "diagnostic.breakdown.cloudCreds": "{n} cloud credential failure(s)",
  "diagnostic.breakdown.ambiguous": "{n} ambiguous step definition(s)",
  "diagnostic.breakdown.assert": "{n} assertion failure(s)",
  "diagnostic.breakdown.code": "{n} code exception(s)",
  "diagnostic.breakdown.other": "{n} other failure(s)",

  "diagnostic.DOTNET_NOT_FOUND.title": ".NET SDK is not installed or not on PATH.",
  "diagnostic.DOTNET_NOT_FOUND.hint":
    "Install the .NET SDK and ensure `dotnet` is available in your shell PATH.",
  "diagnostic.SDK_NOT_FOUND.title": "Required .NET SDK {version} is not installed.",
  "diagnostic.SDK_NOT_FOUND.titleFallback": "Required .NET SDK version is not installed.",
  "diagnostic.SDK_NOT_FOUND.hint":
    "Install the SDK version from global.json, or update global.json to match an installed SDK.",
  "diagnostic.FEED_AUTH.title": "A NuGet feed rejected the request (unauthorized).",
  "diagnostic.FEED_AUTH.hint":
    "Provide valid credentials for the private feed (PAT env var or credential provider). Do not commit secrets.",
  "diagnostic.PACKAGE_NOT_FOUND.title": "Package not found: {pkg}",
  "diagnostic.PACKAGE_NOT_FOUND.titleFallback": "A required NuGet package was not found.",
  "diagnostic.PACKAGE_NOT_FOUND.hint":
    "Check package version in the .csproj and that your feed credentials can access the private feed.",
  "diagnostic.VULNERABILITY_AS_ERROR.title": "Vulnerability policy blocked package: {pkg}",
  "diagnostic.VULNERABILITY_AS_ERROR.titleFallback": "A package vulnerability is treated as an error.",
  "diagnostic.VULNERABILITY_AS_ERROR.hint":
    "Upgrade the affected package or adjust NuGet audit settings for local development.",
  "diagnostic.NO_TESTS_MATCHED.title": "No tests matched the current filter.",
  "diagnostic.NO_TESTS_MATCHED.hint":
    "Clear filters or pick a scenario/feature that exists in the test assembly.",
  "diagnostic.PENDING_STEPS.title": "Tests have pending or missing step definitions.",
  "diagnostic.PENDING_STEPS.titleMany": "{n} tests have pending or missing step definitions.",
  "diagnostic.PENDING_STEPS.hint":
    "Implement the missing step bindings in Steps/ or mark scenarios @ignore until steps exist.",
  "diagnostic.AMBIGUOUS_STEPS.title": "Reqnroll found duplicate step definitions for the same step text.",
  "diagnostic.AMBIGUOUS_STEPS.hint":
    "Remove or rename duplicate [Given]/[When]/[Then] bindings so each step text maps to one method.",
  "diagnostic.TEST_DATA_SETUP.title": "Test data or fixture setup failed.",
  "diagnostic.TEST_DATA_SETUP.titleMany": "{n} failures due to test data or fixture setup.",
  "diagnostic.TEST_DATA_SETUP.hint":
    "Check test data files, database seeds, or Given/setup steps required by your project.",
  "diagnostic.AWS_CREDENTIALS.title": "Cloud credentials are invalid or expired.",
  "diagnostic.AWS_CREDENTIALS.hint":
    "Refresh cloud credentials in your environment file and verify the target account/region.",
  "diagnostic.XRAY_CONFIG.title": "X-Ray integration is not configured.",
  "diagnostic.XRAY_CONFIG.hint":
    "Set X-Ray client credentials in your environment file, or skip @XRay scenarios locally.",
  "diagnostic.API_HTTP_ERRORS.title": "An API call failed during tests{statuses}.",
  "diagnostic.API_HTTP_ERRORS.titleMany": "{n} API calls failed during tests{statuses}.",
  "diagnostic.API_HTTP_ERRORS.detailNoContracts":
    "Some failures: authenticated user has no contracts in test environment.",
  "diagnostic.API_HTTP_ERRORS.hint":
    "Verify test users, endpoints in your environment file, and that the target environment has the expected data.",
  "diagnostic.MTP_TRX_REPORT_MISSING.title":
    "The TRX report extension is not available for this Microsoft Testing Platform run.",
  "diagnostic.MTP_TRX_REPORT_MISSING.hint":
    "Microsoft Testing Platform rejected the run (exit code 5) before writing the TRX. Add the Microsoft.Testing.Extensions.TrxReport package to the test project.",
  "diagnostic.PLAYWRIGHT_DRIVER_INCOMPLETE.title":
    "Playwright driver bundle is incomplete in the test output folder.",
  "diagnostic.PLAYWRIGHT_DRIVER_INCOMPLETE.hint":
    "Run `dotnet build` then `pwsh bin/Debug/<TargetFramework>/playwright.ps1 install` (or rebuild so Playwright copies driver assets).",
  "diagnostic.PLAYWRIGHT_RUNTIME.title": "Playwright failed to launch or connect to the browser.",
  "diagnostic.PLAYWRIGHT_RUNTIME.hint":
    "Run `playwright install` for the browsers you need, then retry. Check for sandbox/CI restrictions.",
  "diagnostic.TEST_HOST_CRASH.title": "The .NET test host process crashed or aborted.",
  "diagnostic.TEST_HOST_CRASH.hint":
    "Inspect the stack trace above for OOM, native crashes, or unhandled exceptions. Try `dotnet test --blame-crash` or run one scenario to isolate.",
  "diagnostic.PORT_IN_USE.title": "Port {port} is already in use.",
  "diagnostic.PORT_IN_USE.titleFallback": "A required network port is already in use.",
  "diagnostic.PORT_IN_USE.hint":
    "Stop the process holding the port (`lsof -i :PORT` on macOS) or change the test app's URL in .env / launchSettings.",
  "diagnostic.TEST_TIMEOUT.title": "Test execution timed out after {duration}.",
  "diagnostic.TEST_TIMEOUT.titleFallback": "Test execution timed out.",
  "diagnostic.TEST_TIMEOUT.hint":
    "Increase xUnit/Reqnroll timeout settings, or debug the hanging step (API wait, browser, deadlock). Run a single scenario to find the blocker.",
  "diagnostic.TEST_RUN_FAILED.title":
    "Test run finished with {failed} failure(s) ({passed} passed, {skipped} skipped).",
  "diagnostic.TEST_RUN_FAILED.hint":
    "Review failure categories above; fix step definitions, test data, env vars, or API/environment issues first.",

  "quickPick.solution": "Solution",

  "outcome.passed": "passed",
  "outcome.failed": "failed",
  "outcome.skipped": "skipped",
  "skip.runner": "skipped by runner",
  "skip.notInTrx": "not in results",
  "skip.canceled": "canceled before completion",
  "skip.unknown": "unknown result",
  "rollup.failed": "{count} failed",
  "rollup.passed": "{count} passed",
  "rollup.skipped": "{count} skipped",
  "rollup.separator": " · ",
} as const;

const ES: Record<keyof typeof EN, string> = {
  "statusBar.stageTooltip": "BDD Pilot: seleccionar entorno",
  "statusBar.modeTooltip": "BDD Pilot: seleccionar modo de paralelismo",
  "statusBar.projectTooltip": "BDD Pilot: seleccionar proyecto o solución de tests",
  "statusBar.solutionSlowHint":
    "Ejecutar contra la solución completa puede ser más lento. Selecciona el .csproj de tests para runs más rápidos.",
  "statusBar.projectMissingTooltip":
    "BDD Pilot: seleccionar proyecto — varios detectados o ninguno",
  "statusBar.stageLabel": "STAGE",
  "statusBar.modeLabel": "modo",
  "statusBar.projectNotSet": "proyecto: (sin asignar)",
  "statusBar.running": "Ejecutando…",
  "statusBar.runningTooltip": "Ejecución BDD Pilot en curso — clic para cancelar",
  "statusBar.debugRunningTooltip":
    "Depuración BDD Pilot en curso — detén desde la barra Debug",
  "statusBar.compactProjectNotSet": "(sin asignar)",
  "statusBar.hubTooltipTitle": "BDD Pilot — cockpit Gherkin (STAGE · modo · proyecto)",
  "statusBar.hubTooltipStage": "Entorno (STAGE)",
  "statusBar.hubTooltipMode": "Paralelismo",
  "statusBar.hubTooltipProject": "Objetivo de tests",
  "statusBar.hubTooltipEnv": "Archivos env: {files}",
  "statusBar.hubTooltipEnvMissing": "Env: sin archivo para este stage (opcional)",
  "statusBar.hubTooltipRunFlags": "Flags de run: {flags}",
  "statusBar.hubTooltipAction": "Clic para cambiar STAGE, modo o proyecto",
  "statusBar.hubRunningHint":
    "Ejecución Gherkin en curso — cancela desde la toolbar del árbol Pilot o la fila de resumen",
  "statusBar.hubCancel": "Cancelar ejecución",
  "statusBar.hubCancelDetail": "Detener la ejecución Gherkin actual",
  "statusBar.hubSectionStage": "Entorno (STAGE)",
  "statusBar.hubSectionMode": "Paralelismo",
  "statusBar.hubSectionProject": "Objetivo de tests",

  "hub.stage.dev": "Desarrollo local",
  "hub.stage.test": "Integración (por defecto)",
  "hub.stage.stg": "$(warning) Requiere confirmación",
  "hub.stage.prod": "$(warning) Requiere confirmación · producción",
  "hub.mode.debug": "1 hilo · secuencial",
  "hub.mode.parallel": "4 hilos · colecciones en paralelo",
  "hub.mode.ci": "8 hilos · ensamblados en paralelo",

  "badge.running": "Ejecución BDD Pilot en curso",
  "badge.debugging": "Depuración BDD Pilot en curso",

  "dashboard.panelTitle": "Panel BDD Pilot",
  "dashboard.title": "Panel BDD Pilot",
  "dashboard.subtitle": "Historial de ejecuciones Gherkin y señales de calidad de tu suite BDD.",
  "dashboard.statRuns": "ejecuciones",
  "dashboard.statPassed": "correctos (total)",
  "dashboard.statFailed": "fallidos (total)",
  "dashboard.recentRuns": "Ejecuciones Gherkin recientes",
  "dashboard.noRuns": "Aún no hay ejecuciones Gherkin registradas.",
  "dashboard.emptyHint":
    "Ejecuta escenarios desde el árbol Gherkin <strong>BDD Pilot</strong> (play en feature o escenario). El historial es por workspace — no está ligado a perfiles de ejecución.",
  "dashboard.flakyTitle": "Escenarios inestables (ventana reciente)",
  "dashboard.flakyEmpty": "Datos insuficientes (se necesitan 2+ ejecuciones por escenario).",
  "dashboard.colWhen": "Cuándo",
  "dashboard.colEnv": "Entorno",
  "dashboard.colPass": "OK",
  "dashboard.colFail": "Fallo",
  "dashboard.colSkip": "Omit.",
  "dashboard.colDuration": "Duración",
  "dashboard.colScenario": "Escenario",
  "dashboard.colFailureRate": "Tasa de fallo",
  "dashboard.colAvgDuration": "Duración media",
  "dashboard.colLastError": "Último error",
  "dashboard.flakyNoError": "—",
  "dashboard.flakyOpenFailed": "No se pudo abrir el archivo .feature.",
  "dashboard.lastKnownTitle": "Último estado conocido",
  "dashboard.lastKnownEmpty": "Sin resultados aún",
  "dashboard.lastKnownFromLiveSession": "Desde resultados de la sesión actual",
  "dashboard.lastKnownFromHistory": "Desde la última ejecución registrada ({when})",
  "dashboard.lastKnownFromRehydrate": "Restaurado desde TestResults (no es una nueva ejecución)",
  "dashboard.lastRunDuration": "Duración última ejecución: {duration}",
  "dashboard.lastRunWhen": "Última ejecución: {when}",
  "dashboard.firstFailureTitle": "Primer fallo guardado",
  "dashboard.firstFailureTitleOf": "Primer fallo guardado · 1 de {count}",
  "dashboard.firstFailureDuration": "Duración: {duration}",
  "dashboard.latestPassed": "correctos",
  "dashboard.latestFailed": "fallidos",
  "dashboard.latestSkipped": "omitidos",
  "dashboard.historyOneRun": "1 ejecución",
  "dashboard.historyManyRuns": "{count} ejecuciones",
  "dashboard.historyTotals": "Historial · {runs} · {passed} correctos · {failed} fallidos",
  "dashboard.historyCanceled": "{count} canceladas",
  "dashboard.rehydrateNotice":
    "Resultados restaurados desde TestResults/{file} — no es una nueva ejecución.",
  "dashboard.colScope": "Ámbito",
  "dashboard.statusCanceled": "cancelada",
  "dashboard.runKind.debug": "Debug",
  "dashboard.runKind.profile": "Perfil",
  "dashboard.statCanceled": "canceladas",
  "dashboard.scopeCanceled": "— (cancelada)",
  "dashboard.scopeAllTests": "Todos los tests",
  "dashboard.actionsTitle": "Acciones",
  "dashboard.primaryDiagnosticTitle": "Diagnóstico del último run",
  "dashboard.actionShowOutput": "Mostrar salida",
  "dashboard.actionRerunFailed": "Reejecutar fallidos",
  "dashboard.actionCopyForAi": "Copiar para IA",
  "dashboard.actionsTarget": "Última ejecución fallida · {stage}/{mode} · {failed} fallidos · {when}",
  "dashboard.actionRerunDisabled": "No hay filtro de tests fallidos disponible",
  "dashboard.actionCopyDisabledHistory":
    "Disponible tras una ejecución en esta sesión (la salida no se guarda en el historial)",
  "dashboard.filterStage": "Entorno",
  "dashboard.filterOutcome": "Resultado",
  "dashboard.filterRunKind": "Sesión",
  "dashboard.filterAll": "Todos",
  "dashboard.filterAnyFailure": "Con fallos",
  "dashboard.filterAllPassed": "Todos passed",
  "dashboard.filterCanceled": "Canceladas",
  "dashboard.filterRun": "Run",
  "dashboard.filterReset": "Quitar filtros",
  "dashboard.filterNoMatches": "Ninguna ejecución coincide con los filtros.",
  "dashboard.clearHistory": "Limpiar todo el historial",
  "dashboard.clearHistoryConfirm":
    "¿Borrar todas las corridas guardadas de este workspace, incluidos los otros proyectos y las que no tienen proyecto? Los resultados del árbol se quedan.",
  "dashboard.clearHistoryAction": "Limpiar todo el historial",
  "dashboard.filterProject": "Proyecto",
  "dashboard.projectThis": "Este proyecto · {label}",
  "dashboard.projectThisBare": "Este proyecto",
  "dashboard.projectAll": "Todos",
  "dashboard.projectUnknown": "Sin proyecto",
  "dashboard.projectEmpty": "No hay corridas guardadas de este proyecto.",
  "dashboard.projectEmptyHint": "Todos y Sin proyecto siguen mostrando el resto.",
  "dashboard.totalsScopeThis": "Este proyecto · {label}",
  "dashboard.totalsScopeThisBare": "Este proyecto",
  "dashboard.totalsScopeAll": "Todos los proyectos",
  "dashboard.totalsScopeUnknown": "Sin proyecto",
  "dashboard.flakyScope": "Las cuentas usan todas las corridas guardadas, no el filtro de proyecto.",
  "dashboard.tabRuns": "Corridas",
  "dashboard.tabDetail": "Detalle",
  "dashboard.chartLabel": "Últimas {count} corridas",
  "dashboard.chartBar": "{passed} correctos, {failed} fallidos, {skipped} omitidos",
  "evidence.currentTrx": "TRX aceptado",
  "evidence.currentCucumber": "Cucumber aceptado",
  "evidence.cucumberClock": "Aceptado según la fecha de modificación del reporte.",
  "evidence.canceledTrx": "Cancelada · TRX aceptado",
  "evidence.canceledCucumber": "Cancelada · Cucumber aceptado",
  "evidence.partialLive": "Parcial · Salida en vivo",
  "evidence.partialLiveDetail": "Los conteos salen de la salida capturada, sin un reporte aceptado.",
  "evidence.restoredTrx": "Restaurado desde TRX",
  "evidence.noEvidence": "Sin evidencia aceptada",
  "evidence.noEvidenceDetail": "Esta ejecución no dejó un reporte aceptado.",
  "timing.hero.listTests": "Más largo observado: espera de list-tests, {duration}.",
  "timing.hero.listTestsUnfinished":
    "Más largo observado: espera de list-tests, {duration}. Observaciones sin terminar excluidas.",
  "timing.hero.process": "Más largo observado: proceso de test, {duration}.",
  "timing.hero.processUnfinished":
    "Más largo observado: proceso de test, {duration}. Observaciones sin terminar excluidas.",
  "timing.hero.resultRead": "Más largo observado: lectura de resultados, {duration}.",
  "timing.hero.resultReadUnfinished":
    "Más largo observado: lectura de resultados, {duration}. Observaciones sin terminar excluidas.",
  "timing.hero.tie": "Más largo observado: {kinds}, {duration}.",
  "timing.hero.tieUnfinished":
    "Más largo observado: {kinds}, {duration}. Observaciones sin terminar excluidas.",
  "timing.hero.debug": "Sesión de debug, pausas incluidas.",
  "timing.hero.title.listTests": "Terminó antes de la duración registrada.",
  "timing.hero.title.process": "El proceso hijo que Pilot lanzó, no el tiempo exclusivo de los escenarios.",
  "timing.hero.title.resultRead": "La lectura de Pilot, no el tiempo de los escenarios.",
  "timing.hero.title.debug": "La duración registrada incluye el tiempo detenido.",
  "timing.recorded": "Duración registrada: {duration}.",
  "timing.recordedAbsent": "La duración registrada no se observó.",
  "timing.beforeClock": "Antes de la duración registrada, las esperas de list-tests suman {duration}.",
  "timing.beforeClockNone": "Esta corrida no esperó list-tests.",
  "timing.beforeClockIncomplete": "Hay una espera de list-tests sin terminar. No hay un total combinado.",
  "timing.listTests.measured":
    "Espera de list-tests: {duration}. Es el tiempo que Pilot aguardó. No demuestra que el proceso hijo hubiera terminado.",
  "timing.listTests.notApplicable": "list-tests no corresponde a esta corrida.",
  "timing.listTests.incomplete": "Una espera de list-tests no terminó. No hay duración.",
  "timing.listTests.notObserved": "La espera de list-tests no se observó.",
  "timing.process.measured":
    "Proceso de test, del spawn observado al close observado: {duration}. No es el tiempo exclusivo de ejecución de los escenarios.",
  "timing.process.notApplicable": "Pilot no lanzó un proceso hijo de test.",
  "timing.process.incomplete": "No se observó el close del proceso de test. No hay duración de proceso.",
  "timing.process.notObserved": "El proceso de test no se observó.",
  "timing.process.canceled":
    "El intervalo del proceso terminó después de la cancelación. La cifra es el tiempo hasta el close.",
  "timing.resultRead.measured": "Lectura de resultados: {duration}.",
  "timing.resultRead.incomplete": "La lectura de resultados no terminó. No hay duración.",
  "timing.resultRead.notObserved": "La lectura de resultados no se observó.",
  "timing.unattributed":
    "Tiempo no atribuido dentro del corchete monotónico, no una resta de la duración registrada: {duration}.",
  "timing.scenarios.absent": "No hay duraciones de escenario aceptadas.",
  "timing.scenarios.complete":
    "Las duraciones de escenario aceptadas suman {duration} en {count} filas. Es tiempo que el reporte atribuye a los escenarios. No se resta del proceso.",
  "timing.scenarios.partial":
    "Las duraciones de escenario aceptadas que existen suman {duration} en {count} filas. {missing} filas no tienen duración y no cuentan como cero. Es tiempo que el reporte atribuye a los escenarios. No se resta del proceso.",
  "timing.scenarios.exceedsProcess":
    "La suma de escenarios es mayor que el intervalo del proceso. Pilot no trata la diferencia como overhead.",
  "timing.kind.listTests": "espera de list-tests",
  "timing.kind.process": "proceso de test",
  "timing.kind.resultRead": "lectura de resultados",
  "timing.row.recorded": "Registrada",
  "timing.row.unattributed": "No atribuido",
  "timing.row.scenarios": "Escenarios",
  "timing.row.listTestsTotal": "list-tests, total",
  "timing.value.notApplicable": "No corresponde",
  "timing.value.incomplete": "Sin terminar",
  "timing.value.notObserved": "No observado",
  "timing.value.afterCancel": "{duration} · tras cancelar",
  "timing.value.scenariosNone": "Ninguna",
  "timing.value.scenarios": "{duration} · {count}",
  "timing.value.scenariosPartial": "{duration} · {count}, {missing} sin duración",
  "timing.notes.summary": "Sobre estos tiempos",
  "timing.notes.clocks":
    "Las esperas de list-tests terminan antes de la duración registrada, que empieza al designar el TRX. Una espera es el tiempo que Pilot aguardó, no la prueba de que el hijo hubiera terminado.",
  "timing.notes.noTotal": "Una espera de list-tests no terminó, así que no hay un total combinado.",
  "timing.notes.process":
    "El proceso de test es el hijo que Pilot lanzó, del spawn observado al close observado. No es el tiempo exclusivo de los escenarios.",
  "timing.notes.scenarios":
    "Las cifras de escenario vienen del reporte. No se restan del proceso, y una fila sin duración no es cero.",
  "timing.notes.exceeds":
    "La suma de escenarios es mayor que el intervalo del proceso. Esa diferencia no es overhead.",
  "timing.notes.unattributed":
    "El tiempo no atribuido está dentro del corchete monotónico. No es una resta de la duración registrada.",
  "timing.notes.debug":
    "Esta duración registrada es la sesión de debug, incluidas las pausas. Pilot no midió un proceso hijo de test.",
  "evidence.staleCucumber": "El reporte Cucumber es anterior a esta ejecución.",
  "evidence.trxUnusable": "No se pudo usar el TRX de esta ejecución.",
  "evidence.cucumberUntied": "No se pudo asociar el reporte Cucumber a esta ejecución.",
  "evidence.detailStatusCompleted": "Completada",
  "evidence.detailStatusCanceled": "Cancelada",
  "evidence.detailProject": "Proyecto · {label}",
  "evidence.detailExternal": "Target fuera del workspace",
  "evidence.detailRoot": "Raíz del workspace",
  "evidence.originTree": "Árbol",
  "evidence.originCodeLens": "CodeLens",
  "evidence.originCommand": "Comando",
  "evidence.originTestExplorer": "Test Explorer",
  "evidence.originDashboard": "Dashboard",
  "evidence.detailLive": "Salida en vivo",
  "evidence.chartCanceled": "Cancelada · {passed} correctos, {failed} fallidos, {skipped} omitidos",
  "dashboard.flakyOpen": "Abrir",
  "dashboard.flakyOpenLabel": "Abrir {name}",
  "scenarioHistory.title": "Historial del escenario — {name}",
  "scenarioHistory.empty": "Aún no hay historial para este escenario.",
  "scenarioHistory.parentNote": "Mostrando historial del escenario padre (la fila outline no se registró aparte).",
  "scenarioHistory.openFeature": "Abrir feature",
  "scenarioHistory.placeholder": "Elige una ejecución anterior",
  "toast.scenarioHistoryNeedLeaf": "Selecciona un escenario o fila outline en el árbol BDD Pilot.",

  "tree.summaryEmpty": "Ejecuta escenarios Gherkin desde el árbol Pilot para ver resultados.",
  "tree.emptyNoProject": "Selecciona un proyecto BDD para empezar.",
  "tree.emptyNoFeatures": "No se encontraron archivos .feature en este proyecto.",
  "tree.emptySearchNoMatch": "Ningún escenario coincide con el filtro actual.",
  "tree.guideNoProject.title": "Sin proyecto de tests seleccionado",
  "tree.guideNoProject.subtitle": "Clic para elegir un .csproj o solución",
  "tree.guideNoFeatures.title": "No se encontraron features BDD",
  "tree.guideNoFeatures.subtitle": "Añade archivos .feature Reqnroll/SpecFlow para ejecutar tests aquí",
  "tree.guideNoFeatures.tooltip":
    "BDD Pilot ejecuta escenarios **Reqnroll/SpecFlow** desde archivos `.feature` — no tests xUnit unitarios simples.\n\nAñade una carpeta `Features/` con escenarios Gherkin, o abre un repo que ya los tenga.\n\n[Más información](https://github.com/AngHelll/bdd-pilot#quick-start)",
  "tree.guideSearch.title": "Ningún escenario coincide",
  "tree.guideSearch.subtitle": "Borra o cambia el filtro de búsqueda",
  "tree.guideSearch.tooltip":
    "El filtro activo ocultó todos los escenarios. Usa **Buscar tests** para cambiar o borrar el filtro.\n\n**Pilot Search** filtra qué escenarios puedes ejecutar. **Ctrl+F** (Cmd+F en Mac) solo resalta filas — no cambia el scope del run.",
  "tree.summaryRunning": "Ejecutando Gherkin…",
  "tree.notStartedDetail": "El detalle está en la terminal BDD Pilot.",
  "tree.outputsRemoved": "Salidas eliminadas · el próximo run recompila",
  "tree.outputsMissingNoBuild": "Sin salidas · no-build activo",
  "tree.buildFilesInUse": "Archivos de build en uso",
  "tree.summaryRehydrate": "Restaurado (no es una nueva ejecución)",
  "tree.pilotSummaryHint": "Clic para historial Gherkin y dashboard",
  "tree.pilotSummaryEditFilter": "Clic para editar el filtro del árbol",
  "tree.pilotSummaryCancelHint": "Clic para cancelar la ejecución Gherkin actual",
  "tree.summaryStageChip": "STAGE: {stage}",
  "tree.identity": "Pilot · {by}",
  "tree.identityWithStage": "Pilot · STAGE {stage} · {by}",
  "tree.identityByDomain": "por dominio",
  "tree.identityByTag": "por @tag",
  "tree.labelScenario": "Escenario: {name}",
  "tree.labelOutline": "Esquema: {name}",
  "tree.labelExample": "Ejemplo: {name}",
  "tree.summaryFilterChip": "Filtro: {query}",
  "tree.summaryFilterTooltip":
    "Filtro activo: **{query}**\n\nPilot Search filtra qué escenarios puedes ejecutar. **Ctrl+F** solo resalta en la lista.\n\nUsa **Borrar filtro de búsqueda** o deja vacío el cuadro para ver todos los tests.",
  "tree.summaryDiagnosticChip": "⚠ {title}",
  "tree.summaryStoreFailureChip": "⚠ {title}",
  "tree.summaryDiagnosticTooltip": "**{code}** — {title}\n\n{hint}",
  "tree.outlineRowCountOne": "1 fila",
  "tree.outlineRowCount": "{count} filas",
  "tree.leafPending": "sin ejecutar",
  "tree.a11y.levelSummary": "Resumen",
  "tree.a11y.levelDomain": "Dominio",
  "tree.a11y.levelTag": "Etiqueta",
  "tree.a11y.levelFeature": "Feature",
  "tree.a11y.levelScenario": "Escenario",
  "tree.a11y.levelOutline": "Esquema",
  "tree.a11y.levelExample": "Ejemplo",
  "tree.a11y.levelGuide": "Aviso",
  "tree.a11y.running": "En ejecución",

  "codeLens.run": "$(play) Ejecutar",
  "codeLens.debug": "$(debug) Depurar",
  "codeLens.runFeature": "$(play) Ejecutar feature",
  "codeLens.debugFeature": "$(debug) Depurar feature",
  "codeLens.runRow": "$(play) Ejecutar fila",
  "codeLens.debugRow": "$(debug) Depurar fila",
  "codeLens.runAllRows": "$(play) Ejecutar todas las filas",
  "codeLens.debugAllRows": "$(debug) Depurar todas las filas",

  "toast.dashboardEmpty":
    "Panel abierto. Ejecuta tests desde el árbol BDD Pilot para registrar historial aquí.",
  "toast.noActiveRun": "No hay ninguna ejecución de tests activa.",
  "toast.noFailedRerun": "No hay tests fallidos en la última ejecución para reintentar.",
  "toast.rerunUnavailable":
    "La última ejecución tuvo fallos, pero no se puede recuperar su selección.",
  "toast.profileSaved": 'Perfil "{name}" guardado.',
  "toast.profileRemoved": 'Perfil "{name}" eliminado.',
  "toast.noProfilesRun":
    "No hay perfiles de ejecución guardados. Paleta de comandos → 'BDD Pilot: Save Execution Profile'. Para historial e inestabilidad, usa el icono de gráfica (Show Dashboard).",
  "toast.noProfilesManage": "No hay perfiles guardados.",
  "toast.treeGroupByTag": "Árbol BDD Pilot: agrupado por @tag.",
  "toast.treeGroupByDomain": "Árbol BDD Pilot: agrupado por dominio.",
  "toast.runInProgress":
    "Ya hay una ejecución de tests en curso. Cancela desde la barra del árbol o la fila de resumen.",
  "toast.forceUnlock":
    "Bloqueo liberado. Ya puedes ejecutar. Si un build en terminal sigue activo, espera a que termine.",
  "toast.debugWhileRunning":
    "Detén la ejecución actual antes de depurar. Cancela desde la barra del árbol o la fila de resumen.",
  "toast.debugAlreadyActive": "Ya hay una sesión de depuración BDD Pilot activa.",
  "toast.debugNoTrx":
    "Sesión de depuración finalizada. No se generó archivo de resultados — revisa la terminal.",
  "toast.debugNoDebugger":
    "No hay depurador de C# disponible para adjuntar. Instala una extensión de C# con soporte de depuración.",
  "toast.debugMtpNoAttach":
    "BDD Pilot no puede adjuntar el depurador: esta corrida de Microsoft Testing Platform no imprime un id de proceso. El árbol queda libre.",
  "toast.runCanceled": "Ejecución cancelada.",
  "toast.runCanceledPartial": "Ejecución cancelada — {completed}/{expected} tests completados.",
  "toast.projectNotFound":
    "BDD Pilot: no se encontró el proyecto .NET de tests. Usa 'Select Test Project' o configura 'bddPilot.projectPath'.",
  "toast.discoverEmptyScope":
    "No hay hojas Gherkin en este alcance. La ejecución no se iniciará.",
  "toast.runTargetUnresolved":
    "Este feature no está en el árbol descubierto. Guarda el archivo, actualiza BDD Pilot y selecciona el proyecto de tests. La ejecución no se iniciará.",
  "toast.outlineRowIdentical":
    "Dos filas de este escenario tienen los mismos valores. La ejecución incluye cada fila idéntica, no el escenario completo.",
  "toast.selectionApproximate":
    "Esta selección puede incluir tests adicionales u omitir tests solicitados.",
  "toast.discoverListedZero":
    "El filtro no listó tests (el alcance Gherkin no está vacío). La ejecución continúa.",
  "toast.noProjectsFound":
    "No se encontraron proyectos .NET de tests. Añade archivos .feature y un .csproj, o configura bddPilot.projectPath.",
  "toast.multiProjectPrompt": "BDD Pilot encontró varios proyectos de tests. Elige cuál usar.",
  "toast.noFailureContext":
    "No hay ejecución fallida para copiar. Ejecuta tests y espera a que fallen.",
  "toast.failureContextCopied": "Contexto de fallo copiado al portapapeles.",
  "toast.noEffectiveCommand":
    "No hay una ejecución reciente para copiar. Ejecuta o depura tests con BDD Pilot primero.",
  "toast.noMatchingReport":
    "No hay informe de mapeo en esta sesión. Ejecuta tests con BDD Pilot primero.",
  "toast.matchingDebugNoGaps":
    "El último informe de mapeo no tiene huecos (sin mapear / sin usar / ambiguo / compartido).",
  "toast.matchingDebugCopied": "Paquete de debug de matching copiado al portapapeles.",
  "log.matchingHealth": "Salud de matching: {buckets}",
  "log.failConcentrationTip":
    "Consejo: {fails}/{total} fallos están en {container}. Vuelve a ejecutar ese dominio o tag en lugar de Run All para limitar cascadas de fixture.",
  "scopedRunNudge.message":
    "Esta suite parece grande (varios dominios o tags). Un run con scope suele aislar cascadas de fixture o entorno mejor que Run All.",
  "scopedRunNudge.detail": "{containers} grupos · ~{leaves} tests (estimados)",
  "scopedRunNudge.pickDomainPlaceholder": "Selecciona un dominio para ejecutar",
  "scopedRunNudge.pickTagPlaceholder": "Selecciona un tag para ejecutar",
  "scopedRunNudge.pickCount": "~{count} tests",
  "action.pickDomainScope": "Elegir dominio…",
  "action.pickTagScope": "Elegir tag…",
  "action.continueRunAll": "Continuar Run All",
  "action.dontAskThisSession": "No preguntar en esta sesión",
  "toast.effectiveCommandCopied": "Comando dotnet efectivo copiado al portapapeles.",
  "ai.rehydratedFromTrxNote":
    "Origen: rehidratado desde TRX `{file}` (puede no coincidir con el código actual).",
  "toast.failureContextProdWarning":
    "Este contexto puede incluir detalles de entorno staging o producción. Revísalo antes de compartirlo con IA externa.",
  "toast.runSummary": "{failed} fallidos, {passed} correctos, {skipped} omitidos ({total} total)",
  "toast.runSummaryFailures": "{failed} fallidos, {passed} correctos ({total} total)",
  "toast.runFailedShort": "{failed} fallidos",
  "toast.runInfraFallback":
    "La ejecución no terminó correctamente. Revisa la salida de BDD Pilot para más detalles.",
  "toast.searchNoMatches": "Ningún escenario coincide con el filtro actual.",
  "toast.runFilteredConfirm": "¿Ejecutar {count} tests filtrados?",
  "action.runFiltered": "Ejecutar filtrados",
  "action.clearSearch": "Borrar filtro",

  "prompt.searchFilter": "Filtrar por nombre, tag (@Smoke) o ruta…",
  "prompt.searchClear": "Deja vacío para quitar el filtro",
  "prompt.selectStage": "Actual: {current}. Selecciona entorno (STAGE)",
  "prompt.selectMode": "Actual: {current}. Selecciona modo de paralelismo",
  "prompt.profileName": "Nombre del perfil",
  "prompt.profileFilter": "Expresión de filtro",
  "prompt.profileFilterExample": "Category=Smoke o FullyQualifiedName~LoginFeature",
  "prompt.selectProfileRun": "Selecciona un perfil de ejecución",
  "prompt.selectProfileDelete": "Selecciona un perfil para eliminar",
  "prompt.selectProject": "Selecciona proyecto o solución de tests para BDD Pilot",

  "progress.running": "Ejecutando tests ({stage}/{mode})",
  "progress.discovering": "Descubriendo filas de outline…",
  "progress.debugging": "Depurando tests ({stage})",
  "progress.starting": "Iniciando…",
  "progress.failurePrefix": "! {count} fallidos — ",
  "progress.quietPrefix": "en espera — ",
  "progress.doneCount": "{count} listos",

  "envGuard.prodConfirm":
    "Vas a ejecutar tests contra PRODUCCIÓN. Puede afectar datos reales y reportes externos. ¿Continuar?",
  "envGuard.stageConfirm":
    "Vas a ejecutar tests contra el entorno '{stage}'. Puede usar datos de staging o servicios externos. ¿Continuar?",
  "envGuard.prodBlocked":
    "Los runs en producción están bloqueados. Activa el setting «BDD Pilot › Security: Allow Production Runs» (bddPilot.security.allowProductionRuns) y luego confirma el aviso de producción.",
  "envGuard.dryCount": "{count} tests (estimados)",

  "action.run": "Ejecutar",
  "action.debug": "Depurar",
  "action.selectProject": "Seleccionar proyecto",
  "action.showOutput": "Ver terminal",
  "action.runAndBuild": "Ejecutar y compilar",
  "action.copyForAi": "Copiar para IA",
  "action.copyAnyway": "Copiar de todos modos",
  "action.rerunFailed": "Reejecutar fallidos",
  "action.jumpToFailure": "Ir al fallo",
  "toast.noFailedScenarios": "No hay escenarios fallidos en los resultados actuales del árbol.",
  "toast.noFailedScenariosFocus": "No hay escenarios fallidos en los que centrar el árbol.",

  "bindingGate.skipped": "Compuerta de bindings omitida: {reason}",
  "bindingGate.skipReason.notInstalled":
    "BDD Guardian no está instalado (instala anghelll.bdd-guardian v0.8.3+ para comprobaciones pre-run)",
  "bindingGate.skipReason.disabled": "BDD Guardian está deshabilitado en este workspace",
  "bindingGate.skipReason.notReady": "El índice de BDD Guardian aún no está listo",
  "bindingGate.skipReason.unsupported":
    "BDD Guardian no expone resolveStep (actualiza a v0.8.3+)",
  "bindingGate.skipReason.error": "No se pudo activar BDD Guardian",
  "bindingGate.modalSummary":
    "{total} problema(s) de binding en el scope ({unbound} unbound, {ambiguous} ambiguous).",
  "bindingGate.outputHeader": "[bdd-pilot] Comprobación de bindings:",
  "bindingGate.outputAmbiguousSummary": "{count} binding(s) ambiguo(s) en el scope.",
  "bindingGate.ambiguousContinue":
    "Los bindings ambiguos no bloquean esta ejecución — los tests se ejecutarán.",
  "bindingGate.preflightTitle": "Antes de ejecutar tests",
  "bindingGate.promptUnboundSummary": "{count} step(s) sin binding en el scope.",
  "bindingGate.promptWarn":
    "{count} steps sin binding. No inicia si no eliges Ejecutar igual.",
  "bindingGate.promptBlock": "{count} steps sin binding. No inicia.",
  "runNotStarted.gate": "No inició · {count} steps sin binding",
  "runNotStarted.gateNoCount": "No inició · steps sin binding",
  "runNotStarted.stage": "No inició · stage sin confirmar",
  "runNotStarted.prod": "No inició · producción bloqueada",
  "runNotStarted.emptyScope": "No inició · sin escenarios en este alcance",
  "runNotStarted.unresolved": "No inició · el feature no está en el árbol",
  "runNotStarted.outputsMissing": "No inició · sin salidas de build",
  "bindingGate.modalMore": "+{count} más",
  "bindingGate.issueUnbound": "[sin binding]",
  "bindingGate.issueAmbiguous": "[ambiguo]",
  "bindingGate.runAnyway": "Ejecutar igual",
  "bindingGate.cancel": "Cancelar",
  "bindingGate.ok": "Aceptar",

  "tooltip.errorLine": "Error: {snippet}",
  "tooltip.skipReasonLine": "Omitido: {reason}",
  "log.rehydrateRestored":
    "Resultados restaurados desde TestResults/{file} ({passed} correctos, {failed} fallidos, {skipped} omitidos, {total} total).",
  "log.rehydrateSkippedHistoryMismatch":
    "Rehidratación omitida: el TRX en disco no coincide con el último historial de ejecución.",
  "log.treeMapping":
    "Mapeo árbol: {mapped}/{inScope} escenarios coincidieron con TRX ({unmapped} sin mapear en el scope).",
  "log.treeMappingUnmappedItem": "  sin mapear: {label}",
  "log.treeMappingUnmappedMore": "  … y {count} sin mapear más",
  "log.treeMappingUnused":
    "TRX sin usar: {unused}/{trxTotal} filas no mapearon a una hoja Gherkin.",
  "log.treeMappingUnusedGherkin": "  TRX sin usar (gherkin-like): {count}",
  "log.treeMappingUnusedGherkinMore": "  … y {count} gherkin-like sin usar más",
  "log.treeMappingUnusedOther": "  TRX sin usar (other): {count}",
  "log.treeMappingUnusedOtherMore": "  … y {count} other sin usar más",
  "log.treeMappingUnusedItem": "  sin usar: {testName}",
  "log.treeMappingUnusedMore": "  … y {count} sin usar más",
  "log.treeMappingAmbiguous":
    "TRX ambiguo: {count} hojas Gherkin coincidieron con más de una fila TRX (se aplicó la primera).",
  "log.treeMappingAmbiguousItem": "  ambiguo: {label} ({count} filas)",
  "log.treeMappingAmbiguousMore": "  … y {count} ambiguos más",
  "log.treeMappingShared":
    "TRX compartido: {count} filas TRX se aplicaron a más de una hoja Gherkin.",
  "toast.noUnmappedScenarios": "No hay escenarios sin mapear del último run con scope.",
  "toast.unmappedOpenFailed": "No se pudo abrir el .feature de ese escenario.",
  "quickPick.unmappedPlaceholder": "Escenarios sin mapear (último run con scope)",
  "tree.summaryUnmappedChip": "{count} sin mapear — Ver sin mapear",
  "tree.summaryTrxCounts": "TRX {passed} correctos, {failed} fallidos, {skipped} omitidos",
  "tree.summaryTrxTooltip":
    "Los conteos TRX incluyen tests no mapeados a Gherkin (solución mixta u outlines).",
  "log.envLoaded":
    "[bdd-pilot] Entorno cargado desde {files} ({count} variables, valores ocultos).",
  "log.envMissing":
    "[bdd-pilot] No se encontró config/.env.{stage}. Los tests usarán el entorno del proceso actual.",
  "log.runNotStarted": "[bdd-pilot] Ejecución no iniciada.",
  "log.runNotStartedStage": "[bdd-pilot] Confirmación de stage rechazada.",
  "log.runNotStartedGate": "[bdd-pilot] Compuerta de bindings rechazada.",
  "log.runNotStartedProd":
    "[bdd-pilot] Run en producción bloqueado (activa bddPilot.security.allowProductionRuns).",
  "log.sectionRun": "[bdd-pilot] ── Ejecución ──",
  "log.sectionResults": "[bdd-pilot] ── Resultados ──",
  "log.sectionDiagnostics": "[bdd-pilot] ── Diagnósticos ──",
  "log.reviewFirst": "[bdd-pilot] Revisar primero: {buckets}",
  "log.reviewFirstThen": "luego",
  "log.hotspot": "[bdd-pilot] Hotspot: {domain} ({count} fallos)",
  "toast.reviewFirstHint": "Revisar primero: {bucket} ({count})",
  "toast.noFailureClasses": "No hay clases de fallo para filtrar en los resultados actuales.",
  "prompt.filterFailuresByClass": "Filtrar árbol por clase de fallo",
  "log.runContext": "[bdd-pilot] {stage} · {mode} · {scope} · {time}",
  "log.runContextAll": "todo",
  "log.preRunDry": "[bdd-pilot] {summary}",

  "diagnostic.output.header": "\n[bdd-pilot] Diagnósticos:",
  "diagnostic.output.summaryLine":
    "[bdd-pilot] Diagnósticos: {code} — {title} (+{more} más). Abre Output para el log completo.",
  "diagnostic.output.summaryLineSingle":
    "[bdd-pilot] Diagnósticos: {code} — {title}. Abre Output para el log completo.",
  "diagnostic.output.hintPrefix": "→",

  "diagnostic.byDomain.header": "[bdd-pilot] Diagnósticos por dominio:",
  "diagnostic.byDomain.line": "  {domain}: {buckets} ({total})",
  "diagnostic.byDomain.more": "  … y {count} dominios más",
  "diagnostic.byDomain.unmapped": "_(sin mapear)_",

  "diagnostic.breakdown.pending": "{n} step(s) pendiente(s) o sin definición",
  "diagnostic.breakdown.testData": "{n} fallo(s) de datos de prueba / fixture",
  "diagnostic.breakdown.nullRef": "{n} NullReferenceException (a menudo setup/Given fallido)",
  "diagnostic.breakdown.apiHttp": "{n} error(es) API/HTTP",
  "diagnostic.breakdown.cloudCreds": "{n} fallo(s) de credenciales cloud",
  "diagnostic.breakdown.ambiguous": "{n} definición(es) de step ambigua(s)",
  "diagnostic.breakdown.assert": "{n} fallo(s) de aserción",
  "diagnostic.breakdown.code": "{n} excepción(es) de código",
  "diagnostic.breakdown.other": "{n} otro(s) fallo(s)",

  "diagnostic.DOTNET_NOT_FOUND.title": "El SDK de .NET no está instalado o no está en PATH.",
  "diagnostic.DOTNET_NOT_FOUND.hint":
    "Instala el SDK de .NET y asegúrate de que `dotnet` esté disponible en el PATH del shell.",
  "diagnostic.SDK_NOT_FOUND.title": "El SDK de .NET {version} requerido no está instalado.",
  "diagnostic.SDK_NOT_FOUND.titleFallback": "La versión requerida del SDK de .NET no está instalada.",
  "diagnostic.SDK_NOT_FOUND.hint":
    "Instala la versión de global.json o actualiza global.json para coincidir con un SDK instalado.",
  "diagnostic.FEED_AUTH.title": "Un feed NuGet rechazó la solicitud (no autorizado).",
  "diagnostic.FEED_AUTH.hint":
    "Proporciona credenciales válidas para el feed privado (PAT o credential provider). No subas secretos.",
  "diagnostic.PACKAGE_NOT_FOUND.title": "Paquete no encontrado: {pkg}",
  "diagnostic.PACKAGE_NOT_FOUND.titleFallback": "No se encontró un paquete NuGet requerido.",
  "diagnostic.PACKAGE_NOT_FOUND.hint":
    "Revisa la versión en el .csproj y que tus credenciales puedan acceder al feed privado.",
  "diagnostic.VULNERABILITY_AS_ERROR.title": "Política de vulnerabilidades bloqueó el paquete: {pkg}",
  "diagnostic.VULNERABILITY_AS_ERROR.titleFallback": "Una vulnerabilidad de paquete se trata como error.",
  "diagnostic.VULNERABILITY_AS_ERROR.hint":
    "Actualiza el paquete afectado o ajusta la auditoría NuGet para desarrollo local.",
  "diagnostic.NO_TESTS_MATCHED.title": "Ningún test coincidió con el filtro actual.",
  "diagnostic.NO_TESTS_MATCHED.hint":
    "Limpia filtros o elige un escenario/feature que exista en el ensamblado de tests.",
  "diagnostic.PENDING_STEPS.title": "Hay steps pendientes o sin definición.",
  "diagnostic.PENDING_STEPS.titleMany": "{n} tests con steps pendientes o sin definición.",
  "diagnostic.PENDING_STEPS.hint":
    "Implementa los bindings faltantes en Steps/ o marca escenarios @ignore hasta que existan.",
  "diagnostic.AMBIGUOUS_STEPS.title": "Reqnroll encontró definiciones duplicadas para el mismo step.",
  "diagnostic.AMBIGUOUS_STEPS.hint":
    "Elimina o renombra bindings [Given]/[When]/[Then] duplicados para que cada step tenga un solo método.",
  "diagnostic.TEST_DATA_SETUP.title": "Falló la configuración de datos de prueba o fixture.",
  "diagnostic.TEST_DATA_SETUP.titleMany": "{n} fallos por datos de prueba o fixture.",
  "diagnostic.TEST_DATA_SETUP.hint":
    "Revisa archivos de datos, seeds de base de datos o steps Given/setup requeridos por tu proyecto.",
  "diagnostic.AWS_CREDENTIALS.title": "Las credenciales cloud son inválidas o expiraron.",
  "diagnostic.AWS_CREDENTIALS.hint":
    "Renueva credenciales cloud en tu archivo de entorno y verifica cuenta/región.",
  "diagnostic.XRAY_CONFIG.title": "La integración X-Ray no está configurada.",
  "diagnostic.XRAY_CONFIG.hint":
    "Configura credenciales X-Ray en tu archivo de entorno, u omite escenarios @XRay en local.",
  "diagnostic.API_HTTP_ERRORS.title": "Una llamada API falló durante los tests{statuses}.",
  "diagnostic.API_HTTP_ERRORS.titleMany": "{n} llamadas API fallaron durante los tests{statuses}.",
  "diagnostic.API_HTTP_ERRORS.detailNoContracts":
    "Algunos fallos: el usuario autenticado no tiene contratos en el entorno de prueba.",
  "diagnostic.API_HTTP_ERRORS.hint":
    "Verifica usuarios de prueba, endpoints en tu archivo de entorno y datos esperados en el entorno.",
  "diagnostic.MTP_TRX_REPORT_MISSING.title":
    "La extensión de informe TRX no está disponible en esta corrida de Microsoft Testing Platform.",
  "diagnostic.MTP_TRX_REPORT_MISSING.hint":
    "Microsoft Testing Platform rechazó la corrida (salida 5) antes de escribir el TRX. Agrega el paquete Microsoft.Testing.Extensions.TrxReport al proyecto de tests.",
  "diagnostic.PLAYWRIGHT_DRIVER_INCOMPLETE.title":
    "El bundle del driver de Playwright está incompleto en la carpeta de salida.",
  "diagnostic.PLAYWRIGHT_DRIVER_INCOMPLETE.hint":
    "Ejecuta `dotnet build` y luego `pwsh bin/Debug/<TargetFramework>/playwright.ps1 install` (o recompila para copiar assets).",
  "diagnostic.PLAYWRIGHT_RUNTIME.title": "Playwright no pudo lanzar o conectar con el navegador.",
  "diagnostic.PLAYWRIGHT_RUNTIME.hint":
    "Ejecuta `playwright install` para los navegadores necesarios y reintenta. Revisa restricciones sandbox/CI.",
  "diagnostic.TEST_HOST_CRASH.title": "El proceso host de tests de .NET falló o abortó.",
  "diagnostic.TEST_HOST_CRASH.hint":
    "Revisa el stack trace por OOM, crashes nativos o excepciones no controladas. Prueba `dotnet test --blame-crash` o un solo escenario.",
  "diagnostic.PORT_IN_USE.title": "El puerto {port} ya está en uso.",
  "diagnostic.PORT_IN_USE.titleFallback": "Un puerto de red requerido ya está en uso.",
  "diagnostic.PORT_IN_USE.hint":
    "Detén el proceso que usa el puerto (`lsof -i :PORT` en macOS) o cambia la URL en .env / launchSettings.",
  "diagnostic.TEST_TIMEOUT.title": "La ejecución de tests expiró tras {duration}.",
  "diagnostic.TEST_TIMEOUT.titleFallback": "La ejecución de tests expiró.",
  "diagnostic.TEST_TIMEOUT.hint":
    "Aumenta timeouts de xUnit/Reqnroll o depura el step bloqueado (API, navegador, deadlock). Ejecuta un escenario aislado.",
  "diagnostic.TEST_RUN_FAILED.title":
    "Ejecución terminada con {failed} fallo(s) ({passed} correctos, {skipped} omitidos).",
  "diagnostic.TEST_RUN_FAILED.hint":
    "Revisa las categorías de fallo arriba; corrige bindings, datos de prueba, variables de entorno o API/entorno primero.",

  "quickPick.solution": "Solución",

  "outcome.passed": "correcto",
  "outcome.failed": "fallido",
  "outcome.skipped": "omitido",
  "skip.runner": "omitido por el runner",
  "skip.notInTrx": "sin resultado",
  "skip.canceled": "cancelado antes de terminar",
  "skip.unknown": "resultado desconocido",
  "rollup.failed": "{count} fallidos",
  "rollup.passed": "{count} correctos",
  "rollup.skipped": "{count} omitidos",
  "rollup.separator": " · ",
};

export type MessageKey = keyof typeof EN;

const MESSAGES: Record<PilotLocale, Record<MessageKey, string>> = { en: EN, es: ES };

export function t(
  locale: PilotLocale,
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  let text = MESSAGES[locale][key] ?? MESSAGES.en[key] ?? key;
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{${name}\\}`, "g"), String(value));
    }
  }
  return text;
}

export function envGuardMessageKey(stage: string): "envGuard.prodConfirm" | "envGuard.stageConfirm" {
  return stage === "prod" ? "envGuard.prodConfirm" : "envGuard.stageConfirm";
}
