import * as crypto from "crypto";
import * as path from "path";

export interface ProjectIdentity {
  projectKey: string;
  projectLabel: string;
}

const DISCRIMINATOR = /^[0-9a-f]{16}$/;

/**
 * Identity of the executed test target.
 * The same function feeds RunRequest and the active-project reading.
 * A move or a different path spelling can change the key. Old entries stay as they were.
 */
export function projectIdentity(testTarget: string, workspaceRoots: string[]): ProjectIdentity {
  const target = path.resolve(testTarget);
  const projectLabel = path.basename(target);
  const containers = workspaceRoots
    .map((root) => path.resolve(root))
    .filter((root) => contains(root, target))
    .sort((a, b) => b.length - a.length || a.localeCompare(b));

  for (const root of containers) {
    const relative = portableRelative(root, target);
    if (!relative) {
      continue;
    }
    const projectKey = `${discriminator(root)}/${relative}`;
    if (isEmitableProjectKey(projectKey)) {
      return { projectKey, projectLabel };
    }
  }

  return { projectKey: `external:${discriminator(target)}`, projectLabel };
}

/** True when the value is a key this module can emit. Absolute paths fail. */
export function isEmitableProjectKey(value: string): boolean {
  if (/^external:[0-9a-f]{16}$/.test(value)) {
    return true;
  }
  const slash = value.indexOf("/");
  if (slash !== 16) {
    return false;
  }
  const root = value.slice(0, slash);
  const relative = value.slice(slash + 1);
  return DISCRIMINATOR.test(root) && isPortableRelative(relative);
}

/** Basename only. A path separator means this is not a label. */
export function isEmitableProjectLabel(value: string): boolean {
  return value.length > 0 && !value.includes("/") && !value.includes("\\");
}

export function isExternalProjectKey(value: string): boolean {
  return value.startsWith("external:");
}

/** Portable relative path, without the root discriminator. `.` is the workspace root. */
export function portableRelativeFromKey(value: string): string | undefined {
  if (!isEmitableProjectKey(value) || isExternalProjectKey(value)) {
    return undefined;
  }
  return value.slice(17);
}

function discriminator(resolvedPath: string): string {
  return crypto.createHash("sha256").update(resolvedPath).digest("hex").slice(0, 16);
}

function contains(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  if (relative === "") {
    return true;
  }
  if (path.isAbsolute(relative)) {
    return false;
  }
  return relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

function portableRelative(root: string, target: string): string | undefined {
  const relative = path.relative(root, target);
  if (relative === "") {
    return ".";
  }
  const portable = relative.split(path.sep).join("/");
  return isPortableRelative(portable) ? portable : undefined;
}

function isPortableRelative(value: string): boolean {
  if (value === ".") {
    return true;
  }
  if (value.includes("\\") || value.startsWith("/") || value.includes("//")) {
    return false;
  }
  const parts = value.split("/");
  return parts.length > 0 && parts.every((part) => part.length > 0 && part !== "." && part !== "..");
}
