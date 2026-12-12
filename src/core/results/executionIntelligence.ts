import { PilotLocale, t } from "../i18n";
import { isExternalProjectKey, portableRelativeFromKey } from "../config/projectKey";
import { isExecutionId } from "../runner/executionIdentity";
import { isExecutionOrigin, RunHistoryEntry, RunHistoryStatus } from "./runHistory";
import { reliableRunDurationMs } from "./dashboardLatestRun";
import { formatDuration } from "./durationFormat";
import { EvidenceCode, projectResultEvidence, publicationFromFields } from "./resultEvidence";
import { ResidueCounts, residueReasonCounts } from "./reconciliationPersist";
import { TargetKey } from "./executionRecord";

/**
 * Facts one history entry already stores.
 * Absence stays unknown. Nothing here is read from the open session or from another run,
 * except a prior id that is labeled as a different record.
 */
export interface ExecutionIntelligence {
  subjectId: string;
  intent:
    | { state: "unknown" }
    | {
        state: "recorded";
        kind: "all" | "domain" | "feature" | "scenario" | "outline-row" | "tag" | "composite";
        items: TargetKey[];
      };
  selection: {
    precision: "specific" | "approximate" | "unknown" | "unfiltered" | "not-stored";
    reason?: string;
    runner?: "vstest" | "mtp";
    mtpMode?: "legacy" | "resolved";
    filter?: string;
    requestedFilter?: string;
    scopeLabel?: string;
  };
  results: {
    passed?: number;
    failed?: number;
    skipped?: number;
    total?: number;
    status: "completed" | "canceled" | "not-stored";
    durationMs?: number;
  };
  evidence: {
    code: EvidenceCode;
    publication: "accepted" | "partial-live" | "not-stored";
    authority?: "trx" | "cucumber";
    source?: "trx" | "merged" | "cucumber";
    acceptanceReason?: "trx-usable" | "cucumber-during-run";
    origin?: "tree" | "codeLens" | "command" | "testExplorer" | "dashboard";
    projectLabel?: string;
    projectRelative?: string;
    projectExternal?: boolean;
    projectRoot?: boolean;
  };
  reconciliation: {
    state: "not-stored" | "matcher-v1" | "none" | "reconciliation-v1";
    demonstratedScenarios?: number;
    integrity?: "complete" | "incomplete" | "not-verifiable";
    scope?: "known" | "unknown";
    sourceReview?: "unchanged" | "modified" | "unverified";
    /** Set only when both the entry status and the reconciliation mark are stored. */
    cancellationAgrees?: boolean;
    residue?: ResidueCounts;
    residueTruncated?: boolean;
    visibleReasons: ReadonlyArray<{ reason: string; count: number }>;
  };
  timing: { state: "not-stored" | "stored" };
  lineage?: {
    state: "invalid" | "missing" | "retained";
    otherProject?: boolean;
    priorProjectRecorded?: boolean;
    passed?: number;
    failed?: number;
    skipped?: number;
  };
}

export interface IntelligenceSection {
  id: "intent" | "selection" | "results" | "evidence" | "reconciliation" | "timing" | "lineage";
  title: string;
  facts: Array<{ label: string; value: string }>;
  notes: string[];
}

export interface ExecutionIntelligenceView {
  subjectId: string;
  sections: IntelligenceSection[];
}

const PRECISIONS = new Set(["specific", "approximate", "unknown", "unfiltered"]);
const SELECTION_REASON: Record<string, "intelligence.reason.unsafeText" | "intelligence.reason.namespaceUnknown" | "intelligence.reason.classRule" | "intelligence.reason.ambiguousSource" | "intelligence.reason.mtpUnobserved" | "intelligence.reason.composite" | "intelligence.reason.generatorUnverified" | "intelligence.reason.configIdentity" | "intelligence.reason.configUnknown" | "intelligence.reason.configInvalid" | "intelligence.reason.configCase" | "intelligence.reason.identityCollision" | "intelligence.reason.rowUnmodified"> = {
  "unsafe-text": "intelligence.reason.unsafeText",
  "namespace-unknown": "intelligence.reason.namespaceUnknown",
  "class-rule-insufficient": "intelligence.reason.classRule",
  "ambiguous-source": "intelligence.reason.ambiguousSource",
  "mtp-unobserved": "intelligence.reason.mtpUnobserved",
  composite: "intelligence.reason.composite",
  "generator-unverified": "intelligence.reason.generatorUnverified",
  "config-identity": "intelligence.reason.configIdentity",
  "config-unknown": "intelligence.reason.configUnknown",
  "config-invalid": "intelligence.reason.configInvalid",
  "config-case-collision": "intelligence.reason.configCase",
  "identity-collision": "intelligence.reason.identityCollision",
  "row-unmodified": "intelligence.reason.rowUnmodified",
};

const RECON_REASON: Record<string, "intelligence.recon.assemblyContradictory" | "intelligence.recon.joinContradictory" | "intelligence.recon.configIdentity" | "intelligence.recon.configUnknown" | "intelligence.recon.configInvalid" | "intelligence.recon.configCase"> = {
  "assembly-contradictory": "intelligence.recon.assemblyContradictory",
  "join-contradictory": "intelligence.recon.joinContradictory",
  "config-identity": "intelligence.recon.configIdentity",
  "config-unknown": "intelligence.recon.configUnknown",
  "config-invalid": "intelligence.recon.configInvalid",
  "config-case-collision": "intelligence.recon.configCase",
};

const FILTER_LIMIT = 80;

export function describeExecutionIntelligence(
  entry: RunHistoryEntry,
  history: readonly RunHistoryEntry[] = [],
): ExecutionIntelligence {
  const publication = publicationFromFields(entry);
  const relative = entry.projectKey ? portableRelativeFromKey(entry.projectKey) : undefined;
  const reconciliation = readReconciliation(entry);
  return {
    subjectId: entry.id,
    intent: readIntent(entry.targetKeys),
    selection: readSelection(entry),
    results: {
      passed: count(entry.passed),
      failed: count(entry.failed),
      skipped: count(entry.skipped),
      total: count(entry.total),
      status: readStatus(entry.status),
      ...(reliableRunDurationMs(entry.durationMs) !== undefined ? { durationMs: reliableRunDurationMs(entry.durationMs) } : {}),
    },
    evidence: {
      code: projectResultEvidence(entry),
      publication: publication?.publication ?? "not-stored",
      ...(publication && publication.publication === "accepted"
        ? { authority: publication.authority, source: publication.source, acceptanceReason: publication.reason }
        : {}),
      ...(isExecutionOrigin(entry.origin) ? { origin: entry.origin } : {}),
      ...(entry.projectLabel?.trim() ? { projectLabel: entry.projectLabel.trim() } : {}),
      ...(relative ? { projectRelative: relative } : {}),
      ...(entry.projectKey && isExternalProjectKey(entry.projectKey) ? { projectExternal: true } : {}),
      ...(relative === "." ? { projectRoot: true } : {}),
    },
    reconciliation,
    timing: entry.intervals?.length || reliableRunDurationMs(entry.unattributedMs) !== undefined
      ? { state: "stored" }
      : { state: "not-stored" },
    ...lineageOf(entry, history),
  };
}

export function presentExecutionIntelligence(
  model: ExecutionIntelligence,
  locale: PilotLocale,
): ExecutionIntelligenceView {
  const sections: IntelligenceSection[] = [
    presentIntent(model, locale),
    presentSelection(model, locale),
    presentResults(model, locale),
    presentEvidence(model, locale),
    presentReconciliation(model, locale),
  ];
  if (model.timing.state === "not-stored") {
    sections.push({
      id: "timing",
      title: t(locale, "intelligence.timing.title"),
      facts: [],
      notes: [t(locale, "intelligence.timing.absent")],
    });
  }
  const lineage = presentLineage(model, locale);
  if (lineage) {
    sections.push(lineage);
  }
  return { subjectId: model.subjectId, sections };
}

function readIntent(keys: RunHistoryEntry["targetKeys"]): ExecutionIntelligence["intent"] {
  if (!keys || keys.length === 0) {
    return { state: "unknown" };
  }
  const items = keys.filter(isTargetKey);
  if (items.length === 0) {
    return { state: "unknown" };
  }
  if (items.length > 1) {
    return { state: "recorded", kind: "composite", items };
  }
  const only = items[0]!;
  const kind = only.kind === "outlineRow" ? "outline-row" : only.kind;
  return { state: "recorded", kind, items };
}

function isTargetKey(value: TargetKey): boolean {
  if (!value || typeof value !== "object") {
    return false;
  }
  switch (value.kind) {
    case "all":
      return true;
    case "tag":
      return typeof value.tag === "string" && value.tag.trim().length > 0;
    case "domain":
      return typeof value.name === "string" && value.name.trim().length > 0;
    case "feature":
    case "scenario":
      return typeof value.name === "string" && value.name.trim().length > 0;
    case "outlineRow":
      return typeof value.name === "string" && Number.isInteger(value.rowIndex) && value.rowIndex >= 0;
    default:
      return false;
  }
}

function readSelection(entry: RunHistoryEntry): ExecutionIntelligence["selection"] {
  const precision = PRECISIONS.has(entry.precision ?? "")
    ? (entry.precision as ExecutionIntelligence["selection"]["precision"])
    : "not-stored";
  const reason = precision === "approximate" && typeof entry.reason === "string" ? entry.reason : undefined;
  const filter = clip(entry.filter);
  const requested = clip(entry.requestedFilter);
  const scopeLabel = clip(entry.scopeLabel);
  return {
    precision,
    ...(reason ? { reason } : {}),
    ...(entry.runner === "vstest" || entry.runner === "mtp" ? { runner: entry.runner } : {}),
    ...(entry.runner === "mtp" && (entry.mtpMode === "legacy" || entry.mtpMode === "resolved")
      ? { mtpMode: entry.mtpMode }
      : {}),
    ...(filter ? { filter } : {}),
    ...(requested && requested !== filter ? { requestedFilter: requested } : {}),
    ...(scopeLabel && scopeLabel !== filter ? { scopeLabel } : {}),
  };
}

function readStatus(status: RunHistoryStatus | undefined): ExecutionIntelligence["results"]["status"] {
  if (status === "completed" || status === "canceled") {
    return status;
  }
  return "not-stored";
}

function readReconciliation(entry: RunHistoryEntry): ExecutionIntelligence["reconciliation"] {
  const state = entry.attribution === "reconciliation-v1" || entry.attribution === "matcher-v1" || entry.attribution === "none"
    ? entry.attribution
    : "not-stored";
  const report = entry.reconciliation;
  const agrees = statusAgrees(entry);
  const reasons = report
    ? Object.entries(residueReasonCounts(report.residue))
        .filter(([, count]) => count > 0)
        .map(([reason, count]) => ({ reason, count }))
        .sort((left, right) => (left.reason < right.reason ? -1 : left.reason > right.reason ? 1 : 0))
    : [];
  return {
    state,
    ...(state === "reconciliation-v1" ? { demonstratedScenarios: entry.scenarios.length } : {}),
    ...(report?.integrity === "complete" || report?.integrity === "incomplete" || report?.integrity === "not-verifiable"
      ? { integrity: report.integrity }
      : {}),
    ...(report?.scope === "known" || report?.scope === "unknown" ? { scope: report.scope } : {}),
    ...(report?.sourceReview === "unchanged" || report?.sourceReview === "modified" || report?.sourceReview === "unverified"
      ? { sourceReview: report.sourceReview }
      : {}),
    ...(agrees !== undefined ? { cancellationAgrees: agrees } : {}),
    ...(report ? { residue: report.residueCounts, residueTruncated: report.residueTruncated === true } : {}),
    visibleReasons: reasons,
  };
}

function statusAgrees(entry: RunHistoryEntry): boolean | undefined {
  const mark = entry.reconciliation?.canceled;
  if (typeof mark !== "boolean") {
    return undefined;
  }
  if (entry.status !== "completed" && entry.status !== "canceled") {
    return undefined;
  }
  return (entry.status === "canceled") === mark;
}

function lineageOf(entry: RunHistoryEntry, history: readonly RunHistoryEntry[]): { lineage: ExecutionIntelligence["lineage"] } | undefined {
  if (!entry.priorExecutionId) {
    return undefined;
  }
  if (!isExecutionId(entry.priorExecutionId)) {
    return { lineage: { state: "invalid" } };
  }
  const prior = history.find((item) => item.id === entry.priorExecutionId && item.id !== entry.id);
  if (!prior) {
    return { lineage: { state: "missing" } };
  }
  const otherProject = Boolean(entry.projectKey && prior.projectKey && entry.projectKey !== prior.projectKey);
  return {
    lineage: {
      state: "retained",
      otherProject,
      priorProjectRecorded: Boolean(prior.projectKey),
      ...(count(prior.passed) !== undefined ? { passed: count(prior.passed) } : {}),
      ...(count(prior.failed) !== undefined ? { failed: count(prior.failed) } : {}),
      ...(count(prior.skipped) !== undefined ? { skipped: count(prior.skipped) } : {}),
    },
  };
}

function presentIntent(model: ExecutionIntelligence, locale: PilotLocale): IntelligenceSection {
  const notes: string[] = [];
  const facts: IntelligenceSection["facts"] = [];
  if (model.intent.state === "unknown") {
    notes.push(t(locale, "intelligence.intent.unknown"));
  } else if (model.intent.kind === "composite") {
    const shown = model.intent.items.slice(0, 6).map((item) => intentLabel(item, locale));
    const rest = model.intent.items.length - shown.length;
    const list = rest > 0 ? `${shown.join(", ")}, ${t(locale, "intelligence.intent.more", { count: rest })}` : shown.join(", ");
    facts.push({
      label: t(locale, "intelligence.intent.targets"),
      value: `${t(locale, "intelligence.intent.composite", { count: model.intent.items.length })}: ${list}`,
    });
  } else {
    facts.push({ label: t(locale, "intelligence.intent.targets"), value: intentLabel(model.intent.items[0]!, locale) });
  }
  return { id: "intent", title: t(locale, "intelligence.intent.title"), facts, notes };
}

function intentLabel(item: TargetKey, locale: PilotLocale): string {
  switch (item.kind) {
    case "all":
      return t(locale, "intelligence.intent.all");
    case "domain":
      return t(locale, "intelligence.intent.domain", { name: item.name });
    case "feature":
      return t(locale, "intelligence.intent.feature", { name: item.name });
    case "scenario":
      return t(locale, "intelligence.intent.scenario", { name: item.name });
    case "outlineRow":
      return t(locale, "intelligence.intent.row", { name: item.name, index: item.rowIndex });
    case "tag":
      return t(locale, "intelligence.intent.tag", { tag: item.tag });
    default:
      return t(locale, "intelligence.intent.unknown");
  }
}

function presentSelection(model: ExecutionIntelligence, locale: PilotLocale): IntelligenceSection {
  const notes: string[] = [t(locale, "intelligence.selection.notRecalculated")];
  const facts: IntelligenceSection["facts"] = [];
  const precision = model.selection.precision;
  if (precision === "not-stored") {
    notes.unshift(t(locale, "intelligence.selection.unknown"));
  } else if (precision === "specific") {
    notes.unshift(t(locale, "intelligence.selection.specific"));
  } else if (precision === "approximate") {
    notes.unshift(t(locale, "intelligence.selection.approximate"));
    const reasonKey = model.selection.reason ? SELECTION_REASON[model.selection.reason] : undefined;
    facts.push({
      label: t(locale, "intelligence.selection.reason"),
      value: reasonKey ? t(locale, reasonKey) : model.selection.reason ?? t(locale, "intelligence.selection.precisionUnknown"),
    });
  } else if (precision === "unknown") {
    notes.unshift(t(locale, "intelligence.selection.precisionUnknown"));
  } else {
    notes.unshift(t(locale, "intelligence.selection.unfiltered"));
  }
  if (model.selection.runner) {
    const mode = model.selection.mtpMode === "legacy"
      ? t(locale, "intelligence.selection.mtpLegacy")
      : model.selection.mtpMode === "resolved"
        ? t(locale, "intelligence.selection.mtpResolved")
        : undefined;
    const runner = model.selection.runner === "mtp"
      ? t(locale, "intelligence.selection.mtp")
      : t(locale, "intelligence.selection.vstest");
    facts.push({ label: t(locale, "intelligence.selection.runner"), value: mode ? `${runner} · ${mode}` : runner });
  }
  if (model.selection.filter) {
    facts.push({ label: t(locale, "intelligence.selection.filter"), value: model.selection.filter });
  }
  if (model.selection.requestedFilter) {
    facts.push({ label: t(locale, "intelligence.selection.requestedFilter"), value: model.selection.requestedFilter });
  }
  if (model.selection.scopeLabel) {
    facts.push({ label: t(locale, "intelligence.selection.scope"), value: model.selection.scopeLabel });
  }
  return { id: "selection", title: t(locale, "intelligence.selection.title"), facts, notes };
}

function presentResults(model: ExecutionIntelligence, locale: PilotLocale): IntelligenceSection {
  const notes: string[] = [];
  const facts: IntelligenceSection["facts"] = [];
  if (model.results.status === "not-stored") {
    notes.push(t(locale, "intelligence.results.statusMissing"));
  } else {
    facts.push({
      label: t(locale, "intelligence.results.status"),
      value: model.results.status === "canceled"
        ? t(locale, "intelligence.results.canceled")
        : t(locale, "intelligence.results.completed"),
    });
  }
  if (model.results.passed !== undefined && model.results.failed !== undefined && model.results.skipped !== undefined) {
    facts.push({
      label: t(locale, "intelligence.results.countsLabel"),
      value: t(locale, "intelligence.results.counts", {
        passed: model.results.passed,
        failed: model.results.failed,
        skipped: model.results.skipped,
      }),
    });
  }
  if (model.results.total !== undefined) {
    facts.push({ label: t(locale, "intelligence.results.totalLabel"), value: String(model.results.total) });
  } else {
    notes.push(t(locale, "intelligence.results.totalMissing"));
  }
  if (model.results.durationMs !== undefined) {
    facts.push({ label: t(locale, "intelligence.results.durationLabel"), value: formatDuration(model.results.durationMs, "auto") });
  } else {
    notes.push(t(locale, "intelligence.results.durationMissing"));
  }
  if (model.results.status === "canceled" && model.evidence.publication === "partial-live") {
    notes.push(t(locale, "intelligence.results.canceledPartial"));
  } else if (model.results.status === "canceled" && model.evidence.publication === "not-stored") {
    notes.push(t(locale, "intelligence.results.canceledNoEvidence"));
  }
  return { id: "results", title: t(locale, "intelligence.results.title"), facts, notes };
}

function presentEvidence(model: ExecutionIntelligence, locale: PilotLocale): IntelligenceSection {
  const notes: string[] = [];
  const facts: IntelligenceSection["facts"] = [];
  if (model.evidence.publication === "not-stored") {
    notes.push(t(locale, "intelligence.evidence.notRecorded"));
    notes.push(t(locale, "intelligence.evidence.notZero"));
  } else if (model.evidence.publication === "partial-live") {
    notes.push(t(locale, "evidence.partialLiveDetail"));
  } else {
    if (model.evidence.source) {
      facts.push({ label: t(locale, "intelligence.evidence.source"), value: model.evidence.source });
    }
    if (model.evidence.authority) {
      facts.push({ label: t(locale, "intelligence.evidence.authority"), value: model.evidence.authority });
    }
  }
  if (
    model.evidence.authority === "trx" &&
    model.reconciliation.state === "reconciliation-v1" &&
    model.reconciliation.demonstratedScenarios === 0 &&
    (model.results.total ?? 0) > 0
  ) {
    notes.push(t(locale, "intelligence.evidence.trxNotIdentity"));
  }
  if (model.evidence.authority === "cucumber") {
    notes.push(t(locale, "evidence.cucumberClock"));
    if ((model.reconciliation.demonstratedScenarios ?? 0) === 0) {
      notes.push(t(locale, "intelligence.evidence.cucumberNotIdentity"));
    }
  }
  const relative = model.evidence.projectRelative;
  const label = model.evidence.projectLabel;
  const pathCarriesLabel = !!label && !!relative && relative !== "." && (relative === label || relative.endsWith(`/${label}`));
  if (label && !pathCarriesLabel) {
    facts.push({ label: t(locale, "intelligence.evidence.project"), value: label });
  }
  if (model.evidence.projectExternal) {
    notes.push(t(locale, "evidence.detailExternal"));
  } else if (model.evidence.projectRoot) {
    notes.push(t(locale, "evidence.detailRoot"));
  } else if (relative) {
    facts.push({ label: t(locale, "intelligence.evidence.project"), value: relative });
  }
  if (model.evidence.origin) {
    facts.push({ label: t(locale, "intelligence.evidence.origin"), value: t(locale, originKey(model.evidence.origin)) });
  }
  return { id: "evidence", title: t(locale, "intelligence.evidence.title"), facts, notes };
}

function presentReconciliation(model: ExecutionIntelligence, locale: PilotLocale): IntelligenceSection {
  const notes: string[] = [];
  const facts: IntelligenceSection["facts"] = [];
  const report = model.reconciliation;
  if (report.state === "not-stored") {
    notes.push(t(locale, "intelligence.reconciliation.absent"));
  } else if (report.state === "matcher-v1") {
    notes.push(t(locale, "intelligence.reconciliation.matcher"));
  } else if (report.state === "none") {
    notes.push(t(locale, "intelligence.reconciliation.none"));
  } else if (report.demonstratedScenarios !== undefined) {
    facts.push({
      label: t(locale, "intelligence.reconciliation.demonstratedLabel"),
      value: String(report.demonstratedScenarios),
    });
    notes.push(t(locale, "intelligence.reconciliation.notAShare"));
  }
  if (report.integrity) {
    facts.push({ label: t(locale, "intelligence.reconciliation.integrity"), value: integrityLabel(report.integrity, locale) });
  }
  if (report.scope) {
    facts.push({
      label: t(locale, "intelligence.reconciliation.scope"),
      value: report.scope === "known" ? t(locale, "intelligence.scope.known") : t(locale, "intelligence.scope.unknown"),
    });
  }
  if (report.sourceReview === "modified") {
    notes.push(t(locale, "intelligence.reconciliation.sourceModified"));
  } else if (report.sourceReview === "unverified") {
    notes.push(t(locale, "intelligence.reconciliation.sourceUnverified"));
  }
  if (report.cancellationAgrees === false) {
    notes.push(t(locale, "intelligence.reconciliation.cancelDisagree"));
  }
  const residue = report.residue;
  if (residue) {
    const lines = residueLines(residue, locale);
    if (lines.length === 0) {
      notes.push(t(locale, "intelligence.reconciliation.noResidue"));
    } else {
      for (const line of lines) {
        facts.push(line);
      }
    }
  }
  if (report.residueTruncated) {
    notes.push(t(locale, "intelligence.reconciliation.truncated"));
  }
  for (const item of report.visibleReasons) {
    const key = RECON_REASON[item.reason];
    facts.push({
      label: t(locale, "intelligence.reconciliation.reason"),
      value: key
        ? t(locale, key, { count: item.count })
        : t(locale, "intelligence.recon.stored", { reason: item.reason, count: item.count }),
    });
  }
  return { id: "reconciliation", title: t(locale, "intelligence.reconciliation.title"), facts, notes };
}

function residueLines(counts: ResidueCounts, locale: PilotLocale): IntelligenceSection["facts"] {
  const rows: Array<[number, "intelligence.residue.notObserved" | "intelligence.residue.ambiguous" | "intelligence.residue.probable" | "intelligence.residue.located" | "intelligence.residue.insufficient" | "intelligence.residue.unattributed" | "intelligence.residue.unexpected" | "intelligence.residue.outsideCatalog"]> = [
    [counts.notObserved, "intelligence.residue.notObserved"],
    [counts.ambiguous, "intelligence.residue.ambiguous"],
    [counts.probable, "intelligence.residue.probable"],
    [counts.located, "intelligence.residue.located"],
    [counts.insufficient, "intelligence.residue.insufficient"],
    [counts.unattributed, "intelligence.residue.unattributed"],
    [counts.unexpected, "intelligence.residue.unexpected"],
    [counts.outsideCatalog, "intelligence.residue.outsideCatalog"],
  ];
  return rows
    .filter(([count]) => count > 0)
    .map(([, key]) => ({ label: t(locale, "intelligence.reconciliation.residue"), value: t(locale, key, { count: counts[countKey(key)] }) }));
}

function countKey(key: string): keyof ResidueCounts {
  switch (key) {
    case "intelligence.residue.notObserved":
      return "notObserved";
    case "intelligence.residue.ambiguous":
      return "ambiguous";
    case "intelligence.residue.probable":
      return "probable";
    case "intelligence.residue.located":
      return "located";
    case "intelligence.residue.insufficient":
      return "insufficient";
    case "intelligence.residue.unattributed":
      return "unattributed";
    case "intelligence.residue.unexpected":
      return "unexpected";
    default:
      return "outsideCatalog";
  }
}

function presentLineage(model: ExecutionIntelligence, locale: PilotLocale): IntelligenceSection | undefined {
  if (!model.lineage) {
    return undefined;
  }
  const notes = [t(locale, "intelligence.lineage.reference")];
  const facts: IntelligenceSection["facts"] = [];
  if (model.lineage.state === "invalid") {
    notes.push(t(locale, "intelligence.lineage.invalid"));
  } else if (model.lineage.state === "missing") {
    notes.push(t(locale, "intelligence.lineage.missing"));
  } else {
    notes.push(t(locale, "intelligence.lineage.retained"));
    if (model.lineage.passed !== undefined && model.lineage.failed !== undefined && model.lineage.skipped !== undefined) {
      facts.push({
        label: t(locale, "intelligence.lineage.otherResults"),
        value: t(locale, "intelligence.lineage.counts", {
          passed: model.lineage.passed,
          failed: model.lineage.failed,
          skipped: model.lineage.skipped,
        }),
      });
    }
    if (model.lineage.otherProject) {
      notes.push(t(locale, "intelligence.lineage.otherProject"));
    } else if (!model.lineage.priorProjectRecorded) {
      notes.push(t(locale, "intelligence.lineage.unrecordedProject"));
    }
  }
  return { id: "lineage", title: t(locale, "intelligence.lineage.title"), facts, notes };
}

function integrityLabel(value: "complete" | "incomplete" | "not-verifiable", locale: PilotLocale): string {
  if (value === "complete") {
    return t(locale, "intelligence.integrity.complete");
  }
  if (value === "incomplete") {
    return t(locale, "intelligence.integrity.incomplete");
  }
  return t(locale, "intelligence.integrity.notVerifiable");
}

function originKey(origin: NonNullable<ExecutionIntelligence["evidence"]["origin"]>): "evidence.originTree" | "evidence.originCodeLens" | "evidence.originCommand" | "evidence.originTestExplorer" | "evidence.originDashboard" {
  switch (origin) {
    case "tree":
      return "evidence.originTree";
    case "codeLens":
      return "evidence.originCodeLens";
    case "command":
      return "evidence.originCommand";
    case "testExplorer":
      return "evidence.originTestExplorer";
    case "dashboard":
      return "evidence.originDashboard";
  }
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function clip(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) {
    return undefined;
  }
  return trimmed.length <= FILTER_LIMIT ? trimmed : `${trimmed.slice(0, FILTER_LIMIT - 1)}…`;
}
