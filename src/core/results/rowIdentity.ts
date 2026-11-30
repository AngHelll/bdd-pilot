import { createHash, Hash } from "crypto";
import { readFeatureContent } from "../gherkin/discovery";

export type SourceReview = "unchanged" | "modified" | "unverified";

function updateFramed(hash: Hash, value: string): void {
  const bytes = Buffer.from(value, "utf8");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  hash.update(length);
  hash.update(bytes);
}

/**
 * Identity of an Examples row. Path, line, name and rowIndex are not this value:
 * two tables can share them and still differ in cells.
 */
export function fingerprintRow(headers: readonly string[], values: readonly string[]): string {
  const hash = createHash("sha256");
  updateFramed(hash, "bdd-pilot-row-v1");
  updateFramed(hash, String(headers.length));
  for (const header of headers) {
    updateFramed(hash, header);
  }
  updateFramed(hash, String(values.length));
  for (const value of values) {
    updateFramed(hash, value);
  }
  return hash.digest("hex");
}

export interface SourceFileBytes {
  path: string;
  content: string;
}

/**
 * File identity plus the exact discovery string, length-prefixed and ordered by path.
 * A concatenation of path and content would be ambiguous.
 */
export function sourceRevisionFromContents(files: readonly SourceFileBytes[]): string {
  const sorted = [...files].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  const hash = createHash("sha256");
  updateFramed(hash, "bdd-pilot-source-v1");
  updateFramed(hash, String(sorted.length));
  for (const file of sorted) {
    updateFramed(hash, file.path);
    updateFramed(hash, file.content);
  }
  return hash.digest("hex");
}

export interface SourceRead {
  revision?: string;
  readable: boolean;
}

/** Re-reads feature files with the same function discovery uses. A failed read is unverified. */
export function readSourceRevision(paths: readonly string[]): SourceRead {
  const files: SourceFileBytes[] = [];
  for (const filePath of paths) {
    try {
      files.push({ path: filePath, content: readFeatureContent(filePath) });
    } catch {
      return { readable: false };
    }
  }
  return { revision: sourceRevisionFromContents(files), readable: true };
}

export function reviewSource(before: string | undefined, after: SourceRead): SourceReview {
  if (!before || !after.readable || !after.revision) {
    return "unverified";
  }
  return before === after.revision ? "unchanged" : "modified";
}
