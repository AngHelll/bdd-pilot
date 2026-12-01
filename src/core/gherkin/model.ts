/** A parser loss that the declared-theory contract must surface. */
export type ExampleParseLoss =
  | { kind: "extra-cells-dropped"; rowIndex: number; count: number }
  | { kind: "cells-padded"; rowIndex: number; count: number }
  /** `rowIndex` is -1 when the escaped pipe is on the header line. */
  | { kind: "escape-not-decoded"; rowIndex: number }
  | { kind: "duplicate-header"; blockIndex: number; header: string };

/** One Examples keyword, kept even when it declares no data rows. */
export interface ExampleBlock {
  /** 0-based index among Examples blocks of this scenario. */
  index: number;
  /** Text after the Examples keyword when it is not itself a table row. */
  title?: string;
  /** Tags on this block, without the leading '@'. */
  tags: string[];
  /** Header cells. Empty until the header row is read. */
  headers: string[];
}

export interface OutlineExample {
  /** 0-based index among data rows (excluding the header). */
  rowIndex: number;
  /** 1-based line number of this Examples row in the .feature file. */
  line: number;
  /** Column headers from the Examples table. */
  headers: string[];
  /** Cell values aligned with headers. Missing cells are padded with "". */
  values: string[];
  /** Short label for tree rows, e.g. `contract_id=invalid-guid`. */
  label: string;
  /** Tags on the Examples block that produced this row, without the leading '@'. */
  tags?: string[];
  /** Examples block that produced this row. Set by the parser. */
  blockIndex?: number;
  /**
   * Cells present on the source row before padding or dropping.
   * Absent only on rows that were not produced by the parser.
   */
  declaredCellCount?: number;
}

export interface ScenarioInfo {
  /** Scenario or Scenario Outline name. */
  name: string;
  /** Tags directly on the scenario (without the leading '@'). */
  tags: string[];
  /** 1-based line number where the scenario keyword appears. */
  line: number;
  isOutline: boolean;
  /** Angle-bracket parameter names from the scenario title and steps. */
  stepParams?: string[];
  /** Data rows. Absent when every declared Examples block has zero rows. */
  examples?: OutlineExample[];
  /** One entry per Examples keyword, including blocks that declare no rows. */
  exampleBlocks?: ExampleBlock[];
  /** Losses recorded while reading Examples tables. */
  parseLosses?: ExampleParseLoss[];
}

export interface FeatureInfo {
  /** Feature name from the `Feature:` line. */
  name: string;
  /** Absolute path to the .feature file. */
  filePath: string;
  /** Tags declared at feature level (without the leading '@'). */
  tags: string[];
  /**
   * A Rule or Regla line was seen. Tags on that rule are not stored.
   * The rule text itself is not stored.
   */
  ruleTagsUnsupported?: true;
  scenarios: ScenarioInfo[];
}

/**
 * Logical domain grouping derived from the feature file path, e.g.
 * Features/Trading/BuyingPower/BuyingPower.feature -> "Trading".
 */
export interface DomainGroup {
  name: string;
  features: FeatureInfo[];
}
