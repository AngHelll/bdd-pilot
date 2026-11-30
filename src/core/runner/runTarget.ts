import { DomainGroup, FeatureInfo, OutlineExample, ScenarioInfo } from "../gherkin/model";

/** Origin of a run. Gherkin only: no filter clause and no process. */
export type RunTarget =
  | { kind: "all" }
  | { kind: "domain"; group: DomainGroup }
  | { kind: "feature"; feature: FeatureInfo; ambiguousSource?: boolean }
  | { kind: "scenario"; feature: FeatureInfo; scenario: ScenarioInfo; ambiguousSource?: boolean }
  | {
      kind: "outlineRow";
      feature: FeatureInfo;
      scenario: ScenarioInfo;
      example: OutlineExample;
    }
  | { kind: "tag"; tag: string };
