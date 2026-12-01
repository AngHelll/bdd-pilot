import * as fs from "fs";
import * as path from "path";
import { groupByDomain } from "./grouping";
import { DomainGroup, ExampleBlock, FeatureInfo, OutlineExample, ScenarioInfo } from "./model";
import { parseFeature } from "./parser";
import { isTraceEnabled, trace } from "../observability/lifecycleTrace";

/** Coalesce auto-save of the same feature before touching the tree. */
export const FEATURE_SAVE_REFRESH_DEBOUNCE_MS = 300;

export function normalizeFeaturePath(filePath: string): string {
  return path.normalize(filePath).replace(/\\/g, "/");
}

/** True when `filePath` is a `.feature` inside `projectDir` (not a sibling or parent). */
export function isFeatureFileInProject(projectDir: string, filePath: string): boolean {
  if (!filePath.toLowerCase().endsWith(".feature")) {
    return false;
  }
  const relative = path.relative(projectDir, filePath);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/** Structural identity of the parsed file, including declared Examples blocks and cells. */
export function featureFileKey(feature: FeatureInfo): string {
  const lines = [feature.name, feature.tags.join(","), feature.ruleTagsUnsupported ? "rule-tags" : ""];
  for (const scenario of feature.scenarios) {
    lines.push(scenarioFileKey(scenario));
  }
  return lines.join("\n");
}

export function indexFeatureFileKeys(domains: DomainGroup[]): Map<string, string> {
  const keys = new Map<string, string>();
  for (const domain of domains) {
    for (const feature of domain.features) {
      keys.set(normalizeFeaturePath(feature.filePath), featureFileKey(feature));
    }
  }
  return keys;
}

export interface SavedFeatureModel {
  domains: DomainGroup[];
  fileKeys: Map<string, string>;
  changed: boolean;
}

export function applySavedFeature(
  domains: DomainGroup[],
  fileKeys: ReadonlyMap<string, string>,
  feature: FeatureInfo,
): SavedFeatureModel {
  const pathKey = normalizeFeaturePath(feature.filePath);
  const nextKey = featureFileKey(feature);
  if (fileKeys.get(pathKey) === nextKey) {
    return { domains, fileKeys: asMutable(fileKeys), changed: false };
  }
  const features = flatten(domains).filter(
    (item) => normalizeFeaturePath(item.filePath) !== pathKey,
  );
  features.push(feature);
  const nextKeys = new Map(fileKeys);
  nextKeys.set(pathKey, nextKey);
  return { domains: groupByDomain(features), fileKeys: nextKeys, changed: true };
}

export function removeSavedFeature(
  domains: DomainGroup[],
  fileKeys: ReadonlyMap<string, string>,
  filePath: string,
): SavedFeatureModel {
  const pathKey = normalizeFeaturePath(filePath);
  const present = flatten(domains).some(
    (item) => normalizeFeaturePath(item.filePath) === pathKey,
  );
  if (!present && !fileKeys.has(pathKey)) {
    return { domains, fileKeys: asMutable(fileKeys), changed: false };
  }
  const features = flatten(domains).filter(
    (item) => normalizeFeaturePath(item.filePath) !== pathKey,
  );
  const nextKeys = new Map(fileKeys);
  nextKeys.delete(pathKey);
  return { domains: groupByDomain(features), fileKeys: nextKeys, changed: true };
}

export function renameSavedFeature(
  domains: DomainGroup[],
  fileKeys: ReadonlyMap<string, string>,
  oldPath: string,
  newPath: string,
): SavedFeatureModel {
  const from = normalizeFeaturePath(oldPath);
  const to = normalizeFeaturePath(newPath);
  if (from === to) {
    return { domains, fileKeys: asMutable(fileKeys), changed: false };
  }
  const existing = flatten(domains).find(
    (item) => normalizeFeaturePath(item.filePath) === from,
  );
  if (!existing) {
    return { domains, fileKeys: asMutable(fileKeys), changed: false };
  }
  const moved: FeatureInfo = { ...existing, filePath: newPath };
  const features = flatten(domains).filter((item) => {
    const key = normalizeFeaturePath(item.filePath);
    return key !== from && key !== to;
  });
  features.push(moved);
  const nextKeys = new Map(fileKeys);
  nextKeys.delete(from);
  nextKeys.set(to, featureFileKey(moved));
  return { domains: groupByDomain(features), fileKeys: nextKeys, changed: true };
}

export interface FeatureFileSyncDeps {
  getProjectDir: () => string | undefined;
  isRunActive: () => boolean;
  applySavedFeature: (feature: FeatureInfo) => boolean;
  removeFeature: (filePath: string) => boolean;
  renameFeature: (oldPath: string, newPath: string) => boolean;
  refreshManaged: () => void;
  readFeatureText?: (filePath: string) => string | undefined;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface FeatureFileSync {
  onSaved(filePath: string, text: string): void;
  onDeleted(paths: string[]): void;
  onRenamed(moves: Array<{ oldPath: string; newPath: string }>): void;
  /** Drops a coalesced save that has not been applied yet. */
  invalidateTheoryCache(): void;
  dispose(): void;
}

export function createFeatureFileSync(deps: FeatureFileSyncDeps): FeatureFileSync {
  const pending = new Map<string, { filePath: string; text: string }>();
  let timer: unknown;

  const setTimer =
    deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer =
    deps.clearTimer ??
    ((handle: unknown) => {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    });
  const readFeatureText = deps.readFeatureText ?? readFeatureFile;

  const arm = (): void => {
    if (timer !== undefined) {
      clearTimer(timer);
      timer = undefined;
    }
    timer = setTimer(() => {
      timer = undefined;
      flushPending();
    }, FEATURE_SAVE_REFRESH_DEBOUNCE_MS);
  };

  const applyText = (filePath: string, text: string): boolean => {
    const projectDir = deps.getProjectDir();
    if (!projectDir || !isFeatureFileInProject(projectDir, filePath)) {
      return false;
    }
    return deps.applySavedFeature(parseFeature(filePath, text));
  };

  const flushPending = (): void => {
    const batch = [...pending.values()];
    pending.clear();
    let changedAny = false;
    for (const { filePath, text } of batch) {
      if (applyText(filePath, text)) {
        changedAny = true;
      }
    }
    if (isTraceEnabled()) {
      trace("discovery.sync.finished", {
        cause: "save",
        kind: "incremental",
        files: batch.length,
        changed: changedAny,
        runActive: deps.isRunActive(),
      });
    }
    if (changedAny) {
      deps.refreshManaged();
    }
  };

  return {
    onSaved(filePath: string, text: string): void {
      const key = normalizeFeaturePath(filePath);
      if (isTraceEnabled()) {
        trace("discovery.sync.requested", {
          cause: "save",
          kind: "incremental",
          file: path.basename(filePath),
          coalesced: pending.has(key),
          runActive: deps.isRunActive(),
        });
      }
      pending.set(key, { filePath, text });
      arm();
    },

    onDeleted(paths: string[]): void {
      if (isTraceEnabled()) {
        trace("discovery.sync.requested", {
          cause: "delete",
          kind: "incremental",
          files: paths.length,
          runActive: deps.isRunActive(),
        });
      }
      let changed = false;
      for (const filePath of paths) {
        const pathKey = normalizeFeaturePath(filePath);
        pending.delete(pathKey);
        if (deps.removeFeature(filePath)) {
          changed = true;
        }
      }
      if (changed) {
        deps.refreshManaged();
      }
    },

    onRenamed(moves: Array<{ oldPath: string; newPath: string }>): void {
      const projectDir = deps.getProjectDir();
      if (isTraceEnabled()) {
        trace("discovery.sync.requested", {
          cause: "rename",
          kind: "incremental",
          files: moves.length,
          runActive: deps.isRunActive(),
        });
      }
      if (!projectDir) {
        return;
      }
      let changed = false;
      for (const move of moves) {
        const featureMove =
          move.oldPath.toLowerCase().endsWith(".feature") ||
          move.newPath.toLowerCase().endsWith(".feature");
        if (!featureMove) {
          continue;
        }
        const oldKey = normalizeFeaturePath(move.oldPath);
        const newKey = normalizeFeaturePath(move.newPath);
        const queued = pending.get(oldKey);
        pending.delete(oldKey);

        const newInside = isFeatureFileInProject(projectDir, move.newPath);
        if (!newInside) {
          if (deps.removeFeature(move.oldPath)) {
            changed = true;
          }
          continue;
        }
        if (deps.renameFeature(move.oldPath, move.newPath)) {
          if (queued !== undefined) {
            pending.set(newKey, { filePath: move.newPath, text: queued.text });
            arm();
          }
          changed = true;
          continue;
        }
        const text = queued?.text ?? readFeatureText(move.newPath);
        if (text === undefined) {
          continue;
        }
        if (applyText(move.newPath, text)) {
          changed = true;
        }
      }
      if (changed) {
        deps.refreshManaged();
      }
    },

    invalidateTheoryCache(): void {
      if (isTraceEnabled() && pending.size > 0) {
        trace("discovery.sync.dropped", {
          cause: "invalidate",
          files: pending.size,
        });
      }
      pending.clear();
      if (timer !== undefined) {
        clearTimer(timer);
        timer = undefined;
      }
    },

    dispose(): void {
      if (timer !== undefined) {
        clearTimer(timer);
        timer = undefined;
      }
      pending.clear();
    },
  };
}

function scenarioFileKey(scenario: ScenarioInfo): string {
  const examples = (scenario.examples ?? []).map(exampleFileKey).join(";");
  const blocks = (scenario.exampleBlocks ?? []).map(blockFileKey).join(";");
  const params = (scenario.stepParams ?? []).join(",");
  return [
    scenario.line,
    scenario.name,
    scenario.isOutline ? "1" : "0",
    scenario.tags.join(","),
    params,
    blocks,
    examples,
  ].join("|");
}

function blockFileKey(block: ExampleBlock): string {
  return [block.index, block.title ?? "", block.tags.join(","), block.headers.join(",")].join("~");
}

function exampleFileKey(example: OutlineExample): string {
  return [
    example.rowIndex,
    example.blockIndex ?? "",
    example.declaredCellCount ?? "",
    example.line,
    example.label,
    example.headers.join(","),
    example.values.join(","),
  ].join("~");
}

function flatten(domains: DomainGroup[]): FeatureInfo[] {
  const features: FeatureInfo[] = [];
  for (const domain of domains) {
    for (const feature of domain.features) {
      features.push(feature);
    }
  }
  return features;
}

function asMutable(fileKeys: ReadonlyMap<string, string>): Map<string, string> {
  return fileKeys instanceof Map ? fileKeys : new Map(fileKeys);
}

function readFeatureFile(filePath: string): string | undefined {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
}
