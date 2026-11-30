import * as path from "path";
import { DomainGroup, FeatureInfo } from "../gherkin/model";
import { DEFAULT_FILTER_MAPPING, FilterMappingConfig } from "../runner/filterMapping";
import { featureClassName } from "../runner/filterBuilder";
import { outlineRowKey, scenarioKey } from "../runner/runScope";
import {
  matchesOutlineExampleRow,
  matchesScenarioInFeature,
} from "./scenarioMatch";

/**
 * A leaf the existing matcher already accepted.
 * This module does not decide whether a row matches. It only decides whether
 * that match is enough identity to publish an outcome.
 */
export interface MatchedLeaf {
  key: string;
  feature: FeatureInfo;
  label: string;
}

export interface Attribution {
  /** One source identity was supported by the row text. */
  writeKeys: string[];
  /**
   * The row matched more than one source and the row text did not separate them.
   * Callers leave these keys undecorated. They do not mark them absent.
   */
  withheldKeys: string[];
}

/**
 * One matcher hit is one identity. Several hits stay unresolved unless the
 * row text names the folder that sits immediately before one feature class.
 * Dropping leaves that are outside the requested run is not identity.
 */
export function attributeMatchedLeaves(
  testName: string,
  leaves: readonly MatchedLeaf[],
  mapping: FilterMappingConfig = DEFAULT_FILTER_MAPPING,
): Attribution {
  const unique = dedupe(leaves);
  if (unique.length <= 1) {
    return { writeKeys: unique.map((leaf) => leaf.key), withheldKeys: [] };
  }
  const narrowed = narrowByClassPredecessor(testName, unique, mapping);
  if (narrowed.length === 1) {
    return { writeKeys: [narrowed[0].key], withheldKeys: [] };
  }
  return { writeKeys: [], withheldKeys: unique.map((leaf) => leaf.key) };
}

function dedupe(leaves: readonly MatchedLeaf[]): MatchedLeaf[] {
  const seen = new Set<string>();
  const unique: MatchedLeaf[] = [];
  for (const leaf of leaves) {
    if (seen.has(leaf.key)) {
      continue;
    }
    seen.add(leaf.key);
    unique.push(leaf);
  }
  return unique;
}

function narrowByClassPredecessor(
  testName: string,
  leaves: readonly MatchedLeaf[],
  mapping: FilterMappingConfig,
): MatchedLeaf[] {
  const kept: MatchedLeaf[] = [];
  for (const leaf of leaves) {
    const folder = path.basename(path.dirname(leaf.feature.filePath));
    const className = featureClassName(leaf.feature.name, mapping);
    const predecessor = className ? precedingIdentifier(testName, className) : undefined;
    if (predecessor && predecessor === folder) {
      kept.push(leaf);
    }
  }
  const paths = new Set(kept.map((leaf) => leaf.feature.filePath));
  if (paths.size !== 1 || kept.length !== 1) {
    return [];
  }
  return kept;
}

/** Identifier immediately before `.ClassName` when the class token is bounded. */
export function precedingIdentifier(testName: string, className: string): string | undefined {
  if (!className) {
    return undefined;
  }
  const pattern = new RegExp(
    `(?:^|\\.)([A-Za-z_][A-Za-z0-9_]*)\\.${escapeRegExp(className)}(?:\\.|\\(|$)`,
  );
  return pattern.exec(testName)?.[1];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Every leaf the current matcher accepts for this row, before attribution. */
export function leavesMatchedByName(
  domains: readonly DomainGroup[],
  testName: string,
  mapping: FilterMappingConfig = DEFAULT_FILTER_MAPPING,
): MatchedLeaf[] {
  const leaves: MatchedLeaf[] = [];
  for (const domain of domains) {
    for (const feature of domain.features) {
      for (const scenario of feature.scenarios) {
        if (scenario.examples && scenario.examples.length > 0) {
          if (!matchesScenarioInFeature(testName, feature, scenario, mapping)) {
            continue;
          }
          for (const example of scenario.examples) {
            if (!matchesOutlineExampleRow(testName, example)) {
              continue;
            }
            leaves.push({
              key: outlineRowKey(feature, scenario, example.rowIndex),
              feature,
              label: `${feature.name} · ${scenario.name} · ${example.label}`,
            });
          }
          continue;
        }
        if (!matchesScenarioInFeature(testName, feature, scenario, mapping)) {
          continue;
        }
        leaves.push({
          key: scenarioKey(feature, scenario),
          feature,
          label: `${feature.name} · ${scenario.name}`,
        });
      }
    }
  }
  return leaves;
}

/**
 * First row that identifies a key, plus keys that stayed unresolved.
 * A later identifying row removes a key from the withheld set.
 */
export function projectAttributedResults<T extends { testName: string }>(
  results: readonly T[],
  domains: readonly DomainGroup[],
  mapping: FilterMappingConfig = DEFAULT_FILTER_MAPPING,
): { byKey: Map<string, T>; withheld: Set<string> } {
  const byKey = new Map<string, T>();
  const withheld = new Set<string>();
  for (const result of results) {
    const leaves = leavesMatchedByName(domains, result.testName, mapping);
    const decision = attributeMatchedLeaves(result.testName, leaves, mapping);
    for (const key of decision.withheldKeys) {
      if (!byKey.has(key)) {
        withheld.add(key);
      }
    }
    for (const key of decision.writeKeys) {
      withheld.delete(key);
      if (!byKey.has(key)) {
        byKey.set(key, result);
      }
    }
  }
  return { byKey, withheld };
}
