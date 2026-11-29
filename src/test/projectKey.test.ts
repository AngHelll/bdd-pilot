import * as assert from "assert";
import * as path from "path";
import { describe, it } from "node:test";
import {
  isEmitableProjectKey,
  projectIdentity,
} from "../core/config/projectKey";

describe("projectKey", () => {
  it("keeps two projects in one directory distinct and portable", () => {
    const dir = path.resolve("/tmp/bdd-pilot-same-dir");
    const a = projectIdentity(path.join(dir, "A.csproj"), [dir]);
    const b = projectIdentity(path.join(dir, "B.csproj"), [dir]);
    assert.notStrictEqual(a.projectKey, b.projectKey);
    assert.ok(a.projectKey.endsWith("/A.csproj"));
    assert.ok(b.projectKey.endsWith("/B.csproj"));
    assert.strictEqual(a.projectKey.includes("\\"), false);
    assert.strictEqual(isEmitableProjectKey(a.projectKey), true);
    assert.strictEqual(a.projectLabel, "A.csproj");
  });

  it("distinguishes the same relative path under two roots that share a folder name", () => {
    const rootA = path.resolve("/tmp/bdd-pilot-roots/one/App");
    const rootB = path.resolve("/tmp/bdd-pilot-roots/two/App");
    const a = projectIdentity(path.join(rootA, "Tests", "T.csproj"), [rootA, rootB]);
    const b = projectIdentity(path.join(rootB, "Tests", "T.csproj"), [rootA, rootB]);
    assert.notStrictEqual(a.projectKey.slice(0, 16), b.projectKey.slice(0, 16));
    assert.ok(a.projectKey.endsWith("/Tests/T.csproj"));
    assert.ok(b.projectKey.endsWith("/Tests/T.csproj"));
  });

  it("uses the nested workspace root", () => {
    const parent = path.resolve("/tmp/bdd-pilot-nested");
    const child = path.join(parent, "child");
    const target = path.join(child, "T.csproj");
    const nested = projectIdentity(target, [parent, child]);
    const parentOnly = projectIdentity(target, [parent]);
    assert.ok(nested.projectKey.endsWith("/T.csproj"));
    assert.ok(parentOnly.projectKey.endsWith("/child/T.csproj"));
  });

  it("hashes a target outside every root without storing the absolute path", () => {
    const id = projectIdentity(path.resolve("/outside/T.csproj"), [path.resolve("/workspace")]);
    assert.match(id.projectKey, /^external:[0-9a-f]{16}$/);
    assert.strictEqual(id.projectKey.includes("outside"), false);
    assert.strictEqual(isEmitableProjectKey(id.projectKey), true);
  });

  it("accepts the key it emits when the target is the workspace root", () => {
    const root = path.resolve("/tmp/bdd-pilot-root");
    const id = projectIdentity(root, [root]);
    assert.ok(id.projectKey.endsWith("/."));
    assert.strictEqual(isEmitableProjectKey(id.projectKey), true);
  });

  it("keys the executed csproj rather than a solution path that was not the target", () => {
    const root = path.resolve("/tmp/bdd-pilot-sln");
    const csproj = projectIdentity(path.join(root, "Tests", "App.Tests.csproj"), [root]);
    const sln = projectIdentity(path.join(root, "App.sln"), [root]);
    assert.ok(csproj.projectKey.endsWith("/Tests/App.Tests.csproj"));
    assert.notStrictEqual(csproj.projectKey, sln.projectKey);
  });
});
