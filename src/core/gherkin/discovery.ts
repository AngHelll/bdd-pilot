import * as fs from "fs";
import { findFiles } from "../config/projectLocator";
import { DomainGroup, FeatureInfo } from "./model";
import { groupByDomain } from "./grouping";
import { parseFeature } from "./parser";

/**
 * Walks the project directory, parses every .feature file and groups the
 * resulting features by domain. Files that fail to read/parse are skipped so a
 * single malformed file never breaks discovery.
 */
/** The bytes discovery parses. Source revision must hash this same string. */
export function readFeatureContent(filePath: string): string {
  return fs.readFileSync(filePath, "utf8");
}

export function discoverFeatures(projectDir: string): FeatureInfo[] {
  const featurePaths = findFiles(projectDir, ".feature", 2000);
  const features: FeatureInfo[] = [];
  for (const filePath of featurePaths) {
    try {
      features.push(parseFeature(filePath, readFeatureContent(filePath)));
    } catch {
      // Skip unreadable/invalid feature files.
    }
  }
  return features;
}

export function discoverDomains(projectDir: string): DomainGroup[] {
  return groupByDomain(discoverFeatures(projectDir));
}
