import { DomainGroup, FeatureInfo, OutlineExample, ScenarioInfo } from "../gherkin/model";
import { featureClassName, sanitizeIdentifier } from "../runner/filterBuilder";
import { DEFAULT_FILTER_MAPPING, FilterMappingConfig } from "../runner/filterMapping";
import { outlineRowKey, scenarioKey } from "../runner/runScope";
import { featureNamespace } from "../runner/selectionResolver";
import { ProjectSelectionFacts } from "../runner/selectionFacts";
import { fingerprintRow } from "./rowIdentity";

/** One discovery leaf frozen at admission. This is not a compiled-test inventory. */
export interface FrozenLeaf {
  key: string;
  featurePath: string;
  featureName: string;
  scenarioName: string;
  scenarioLine: number;
  rowIndex?: number;
  exampleLine?: number;
  headers?: readonly string[];
  values?: readonly string[];
  rowFingerprint?: string;
  expectedClass: string;
  expectedMethod: string;
  /** Present only when the feature namespace could be derived. Absence is not a class name. */
  expectedFullClass?: string;
}

export function freezeCatalog(
  domains: readonly DomainGroup[],
  facts: ProjectSelectionFacts,
  projectDir: string,
  mapping: FilterMappingConfig = DEFAULT_FILTER_MAPPING,
): FrozenLeaf[] {
  const leaves: FrozenLeaf[] = [];
  for (const domain of domains) {
    for (const feature of domain.features) {
      const namespace = featureNamespace(feature, { facts, projectDir });
      const expectedClass = featureClassName(feature.name, mapping);
      const expectedFullClass = namespace ? `${namespace}.${expectedClass}` : undefined;
      for (const scenario of feature.scenarios) {
        const expectedMethod = sanitizeIdentifier(scenario.name);
        if (scenario.isOutline && scenario.examples && scenario.examples.length > 0) {
          for (const example of scenario.examples) {
            leaves.push(leafFromExample(feature, scenario, example, expectedClass, expectedMethod, expectedFullClass));
          }
          continue;
        }
        leaves.push(leafFromScenario(feature, scenario, expectedClass, expectedMethod, expectedFullClass));
      }
    }
  }
  return leaves;
}

export function catalogFeaturePaths(domains: readonly DomainGroup[]): string[] {
  const paths: string[] = [];
  for (const domain of domains) {
    for (const feature of domain.features) {
      paths.push(feature.filePath);
    }
  }
  return paths;
}

function leafFromScenario(
  feature: FeatureInfo,
  scenario: ScenarioInfo,
  expectedClass: string,
  expectedMethod: string,
  expectedFullClass: string | undefined,
): FrozenLeaf {
  return {
    key: scenarioKey(feature, scenario),
    featurePath: feature.filePath,
    featureName: feature.name,
    scenarioName: scenario.name,
    scenarioLine: scenario.line,
    expectedClass,
    expectedMethod,
    ...(expectedFullClass ? { expectedFullClass } : {}),
  };
}

function leafFromExample(
  feature: FeatureInfo,
  scenario: ScenarioInfo,
  example: OutlineExample,
  expectedClass: string,
  expectedMethod: string,
  expectedFullClass: string | undefined,
): FrozenLeaf {
  return {
    key: outlineRowKey(feature, scenario, example.rowIndex),
    featurePath: feature.filePath,
    featureName: feature.name,
    scenarioName: scenario.name,
    scenarioLine: scenario.line,
    rowIndex: example.rowIndex,
    exampleLine: example.line,
    headers: example.headers,
    values: example.values,
    rowFingerprint: fingerprintRow(example.headers, example.values),
    expectedClass,
    expectedMethod,
    ...(expectedFullClass ? { expectedFullClass } : {}),
  };
}
