import * as fs from "fs";
import * as path from "path";

/**
 * Canonical path comparison for assembly ownership.
 * It does not change projectKey or history.
 * Measured on darwin. This module does not claim a Windows result.
 *
 * A known TargetPath that is not the codeBase is contradictory.
 * It is never downgraded to a directory check.
 * realpath failure does not prove that a file sits inside the project.
 */

export type OwnershipVerdict =
  | { kind: "equal"; how: "canonical" | "normalized" }
  | { kind: "contained" }
  | { kind: "contradictory" }
  | { kind: "outside" }
  | { kind: "unknown" };

export interface OwnershipInput {
  codeBase: string | undefined;
  projectDir: string | undefined;
  /** Evaluated TargetPath. Omit when the evaluation did not produce one. */
  targetPath?: string;
}

export function classifyCodeBaseOwnership(input: OwnershipInput): OwnershipVerdict {
  if (!input.codeBase?.trim()) {
    return { kind: "unknown" };
  }
  const codeBase = path.resolve(input.codeBase);
  const target = input.targetPath?.trim() ? path.resolve(input.targetPath) : undefined;
  const codeCanonical = canonicalize(codeBase);
  const targetCanonical = target ? canonicalize(target) : undefined;

  if (target) {
    if (codeCanonical && targetCanonical && codeCanonical === targetCanonical) {
      return { kind: "equal", how: "canonical" };
    }
    if (codeBase === target) {
      return { kind: "equal", how: "normalized" };
    }
    return { kind: "contradictory" };
  }

  if (!input.projectDir?.trim()) {
    return { kind: "unknown" };
  }
  const projectCanonical = canonicalize(path.resolve(input.projectDir));
  if (!codeCanonical || !projectCanonical) {
    return { kind: "unknown" };
  }
  return isStrictlyInside(projectCanonical, codeCanonical) ? { kind: "contained" } : { kind: "outside" };
}

/**
 * realpath of the path, or of its nearest existing ancestor that is not the
 * filesystem root, plus the missing tail. Root-only resolution is a failure:
 * it would turn every absolute path into a lexical path.
 */
export function canonicalize(absolutePath: string): string | undefined {
  const direct = tryRealpath(absolutePath);
  if (direct) {
    return direct;
  }
  const tail: string[] = [];
  let cursor = absolutePath;
  while (!isFilesystemRoot(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    tail.push(path.basename(cursor));
    cursor = parent;
    if (isFilesystemRoot(cursor)) {
      return undefined;
    }
    const realParent = tryRealpath(cursor);
    if (realParent) {
      return path.join(realParent, ...tail.reverse());
    }
  }
  return undefined;
}

function tryRealpath(candidate: string): string | undefined {
  try {
    return fs.realpathSync(candidate);
  } catch {
    return undefined;
  }
}

function isFilesystemRoot(candidate: string): boolean {
  return path.parse(candidate).root === candidate;
}

function isStrictlyInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  if (!relative || relative === ".") {
    return false;
  }
  return !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
}
