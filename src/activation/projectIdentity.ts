import * as vscode from "vscode";
import { ProjectIdentity, projectIdentity } from "../core/config/projectKey";

/** Same roots and executed target for a RunRequest and for the active-project reading. */
export function identityForExecutedTarget(testTarget: string | undefined): ProjectIdentity | undefined {
  if (!testTarget) {
    return undefined;
  }
  const roots = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
  return projectIdentity(testTarget, roots);
}
