# BDD Pilot — Extension API

BDD Pilot exposes a **read-only Run API v1** via `extension.exports` for companion extensions (e.g. BDD Jarvis).

**Frozen contract:** [CONTRACT-pilot-run-api-v1.md](https://github.com/AngHelll/bdd-jarvis/blob/main/docs-internal/specs/CONTRACT-pilot-run-api-v1.md) (maintained in the BDD Jarvis repo).  
**Canonical TypeScript:** `src/api/types.ts` in this repository.

## Activation

```typescript
const ext = vscode.extensions.getExtension('anghelll.bdd-pilot');
await ext?.activate();
const api = ext?.exports;
```

## PilotRunApiV1

| Member | Description |
|--------|-------------|
| `apiVersion` | Always `1` |
| `isReady` | `true` when a test project is resolved (settings, stored selection, or single auto-detected candidate) |
| `isRunInProgress()` | `true` during a normal run or active debug session |
| `getRunHistory()` | Up to 50 persisted run entries (newest last). No stdout/stderr. |
| `getLastRun()` | Last **completed or canceled** run in the current session (includes all-green runs). `null` before any run. |
| `getCurrentRollup()` | Tree outcome rollup with `pending` count, or `null` if empty |
| `onDidCompleteRun(listener)` | Fires when a run finishes (completed or canceled). No payload — re-query getters. |
| `onDidChangeHistory(listener)` | Fires when persisted history changes. No payload. |

## Type guard

```typescript
function isPilotRunApiV1(v: unknown): v is PilotRunApiV1 {
  return (
    typeof v === 'object' && v !== null &&
    (v as PilotRunApiV1).apiVersion === 1 &&
    typeof (v as PilotRunApiV1).isReady === 'boolean' &&
    typeof (v as PilotRunApiV1).isRunInProgress === 'function' &&
    typeof (v as PilotRunApiV1).getRunHistory === 'function' &&
    typeof (v as PilotRunApiV1).getLastRun === 'function' &&
    typeof (v as PilotRunApiV1).getCurrentRollup === 'function' &&
    typeof (v as PilotRunApiV1).onDidCompleteRun === 'function' &&
    typeof (v as PilotRunApiV1).onDidChangeHistory === 'function'
  );
}
```

## Security

- In-process only (`extension.exports`) — no network surface
- Read-only — no `run()`, `cancel()`, or `debug()` on the API
- No raw stdout/stderr, `.env` values, or connection strings
- DTOs are deep-copied; error text passes through `sanitize()`
- Event callbacks carry no payload (avoids races and accidental leakage)

## DTO overview

### Run history (`PilotRunHistoryEntryDto`)

Per-run metadata: `stage`, `mode` (xUnit parallelism), optional `runKind` (`run` | `debug` | `profile` — session launch kind; omitted on legacy entries ≡ `run`), `scopeLabel`, `filter`, counts, `status`, per-scenario outcomes (`featurePath`, `scenarioLine`, `scenarioName`), optional `trxPath` (absolute).

Optional `publication` (`accepted` | `partial-live`) and, only when `publication` is `accepted`, optional `source` (`trx` | `merged` | `cucumber`). Omitted on legacy entries and when the stored fields are incomplete or contradictory. `partial-live` means counts came from output captured before an accepted report; it does not carry `source`. `trxPath` stays the designated results path and may differ from the accepted artifact.

Optional `projectKey`, `projectLabel`, and `origin` (`tree` | `codeLens` | `command` | `testExplorer` | `dashboard`). `projectKey` is a portable identity of the executed target (`16` hex, `/`, and a relative path, or `external:` plus `16` hex). It is not an absolute path. `projectLabel` is the target basename. Absence means the producer did not store a context. Do not infer the open project from a missing key, from `trxPath`, or from the id prefix. `origin` is the entry point that still knew the caller. It is not a run kind. An unknown origin is omitted.

`id` stays an opaque string. New entries use `e` plus 16 lowercase hex (`e0123456789abcdef`). Entries already saved keep `run-<digits>` and `run-cancel-<digits>`. Neither form is parsed. `status` is still what marks a canceled run. The id names the invocation that designated the TRX. It does not sign the file bytes, and a collision is possible though unlikely. A new id has no `/`, so a consumer that builds `pilot-api://` plus the id when `trxPath` is missing keeps a valid URI. Old ids are unchanged, so a synthetic path already stored is not reinterpreted. The field remaining a `string` does not by itself mean the new shape and the old shape describe the same kind of value.

Primary source for flaky/runtime trends across passes and failures. Those trends stay global: they are not filtered by `projectKey`.

`runKind`, `publication`, and `source` are **additive** (optional on the wire) since extension 1.79.0. `projectKey`, `projectLabel`, and `origin` are additive since extension 1.80.0, on the same `apiVersion` `1`. Consumers may ignore unknown fields. Older history entries omit `publication`, `source`, `projectKey`, `projectLabel`, and `origin`. Pilot does not assign an entry that lacks `projectKey` to the project that is open, and it does not restore a TRX that has no project association. Observed times added in extension 1.81.0 are not on this API. The execution record added in extension 1.85.0 stays inside Pilot. `getLastRun()`, `getRunHistory()`, and the completion events do not include those times, and they do not gain fields from that record. The reconciliation verdict added in extension 1.86.0 also stays inside Pilot. Declared Examples, row selection, and historical tooltips added in extension 1.87.0 stay inside Pilot as well. Project evaluation, attribution limits, and the reorganized tooltips added in extension 1.88.0 stay inside Pilot. Generated identity and generator-configuration admission added in extension 1.89.0 stay inside Pilot. Historical projections and the execution-intelligence disclosure added in extension 1.90.0 stay inside Pilot. Debug cancellation, and the separation between the run that holds the lock and a finish that is only stored in history, added in extension 1.91.0, stay inside Pilot. The public run API does not gain fields. CLI and MCP `discover` still accept `enrich` and `testTarget`, and they no longer return `enriched` or `executableTestCount`.

### Last run (`PilotLastRunDto`)

Session snapshot after each run: summary, `failedScenarios`, cached `diagnostics` (from analyzer, not raw log), `evidence` paths, `exitCode`, `status`. Optional `publication` (`accepted` | `partial-live`). The accepted artifact's `source` stays on `summary.source` and is omitted for `partial-live`. Optional `projectKey` and `projectLabel` use the same rules as history. There is no public `executionId` and no `origin` on this DTO. `getLastRun()` remains the last session finish in the workspace, which can be a project other than the one open in the dashboard. When the finish captured a key, `projectKey` is how a consumer tells them apart. A missing key is unknown context.

All-green runs return empty `failedScenarios` and `diagnostics` — metadata and summary still present.

**Order after a force-unlock.** When the user cancels twice (*Busy lock force-cleared*), the canceled run can still be settling (up to ~4 s while its process is killed) after a newer run started. That older run is reported when it finishes: it becomes `getLastRun()` (status `canceled`), appends its history entry, and fires `onDidCompleteRun` — even if a newer run finished first. `timestamp` is the completion time, so history order is completion order.

### Rollup (`PilotOutcomeRollupDto`)

`passed`, `failed`, `skipped`, `withResults`, `pending` (scenarios without outcome yet).

## Ecosystem (ForgeOne)

| Extension | Role |
|-----------|------|
| **BDD Pilot** (this) | Test execution — **Run API producer** since v1.4.0 |
| **BDD Jarvis** | Workspace analysis, execution insights — **primary consumer** (v0.8.x+) |
| **BDD Guardian** | Structural index & bindings — Index API producer |

Jarvis activates Pilot by exact id `anghelll.bdd-pilot`, validates `isPilotRunApiV1`, and falls back to TRX-on-disk when the API is absent or not ready.

## Consumer checklist

1. Activate Pilot by exact id `anghelll.bdd-pilot`
2. Type-guard with `isPilotRunApiV1`
3. Treat `isReady === false` as “use TRX fallback”
4. Enhanced mode: `isReady && getRunHistory().length > 0`
5. Debounce listeners ≥500ms on `onDidCompleteRun` / `onDidChangeHistory`
6. Do not assume `scenarios[]` is complete on canceled partial runs
7. After a force-unlock, a canceled run may complete after a newer run — see *Order after a force-unlock*

Internal implementation notes: `docs-internal/specs/pilot-run-api-v1.md`.
