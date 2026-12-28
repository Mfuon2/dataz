import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./open-sync-pull-request.sh", import.meta.url));

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

/** A clone of a bare remote, plus a gh stub that records its calls and reports `existing` as an open PR. */
function fixture({ existing = "" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "sync-pr-"));
  const remote = join(root, "remote.git");
  const work = join(root, "work");
  const bin = join(root, "bin");
  const calls = join(root, "gh-calls.log");
  git(root, "init", "--quiet", "--bare", remote);
  git(root, "clone", "--quiet", remote, work);
  for (const [key, value] of [["user.name", "test"], ["user.email", "test@example.com"], ["commit.gpgsign", "false"]]) git(work, "config", key, value);
  writeFileSync(join(work, "version.txt"), "1.0.0\n");
  git(work, "add", ".");
  git(work, "commit", "--quiet", "-m", "release 1.0.0");
  execFileSync("mkdir", [bin]);
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "${calls}"\ncase "$2" in\n  list) printf '%s' "${existing}" ;;\n  create) echo "https://github.com/o/r/pull/7" ;;\nesac\n`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  const run = (args, env = {}) =>
    spawnSync("bash", [script, ...args], {
      cwd: work,
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_TOKEN: "token", GITHUB_REPOSITORY: "o/r", ...env },
    });
  const ghCalls = () => {
    try {
      return readFileSync(calls, "utf8").trim().split("\n");
    } catch {
      return [];
    }
  };
  return { root, remote, work, run, ghCalls, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("pushes HEAD to the bot branch and opens a pull request into dev", (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const result = f.run(["release-sync/version-1.0.0", "chore: sync 1.0.0", "Body"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(f.remote, "rev-parse", "refs/heads/release-sync/version-1.0.0"), git(f.work, "rev-parse", "HEAD"));
  const [list, create] = f.ghCalls();
  assert.match(list, /^pr list --repo o\/r --head release-sync\/version-1\.0\.0 --base dev --state open/);
  assert.equal(create, "pr create --repo o/r --base dev --head release-sync/version-1.0.0 --title chore: sync 1.0.0 --body Body");
  assert.match(result.stdout, /Opened sync pull request: https:\/\/github\.com\/o\/r\/pull\/7/);
});

test("reuses an open pull request and replaces the bot branch on reruns", (t) => {
  const f = fixture({ existing: "https://github.com/o/r/pull/3" });
  t.after(f.cleanup);
  git(f.work, "push", "--quiet", "origin", "HEAD:refs/heads/release-sync/contributors");
  writeFileSync(join(f.work, "version.txt"), "1.0.1\n");
  git(f.work, "commit", "--quiet", "-am", "newer snapshot");
  const result = f.run(["release-sync/contributors", "title", "body"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(f.remote, "rev-parse", "refs/heads/release-sync/contributors"), git(f.work, "rev-parse", "HEAD"));
  assert.equal(f.ghCalls().some((call) => call.startsWith("pr create")), false);
  assert.match(result.stdout, /already open: https:\/\/github\.com\/o\/r\/pull\/3/);
});

test("honours SYNC_BASE_BRANCH", (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const result = f.run(["release-sync/x", "t", "b"], { SYNC_BASE_BRANCH: "beta" });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(f.ghCalls().every((call) => call.includes("--base beta")));
});

test("refuses branches outside release-sync/ so a protected branch can never be overwritten", (t) => {
  const f = fixture();
  t.after(f.cleanup);
  for (const branch of ["dev", "stable", "beta", "refs/heads/dev", "release-syncx/a"]) {
    const result = f.run([branch, "t", "b"]);
    assert.equal(result.status, 2, branch);
    assert.match(result.stderr, /must live under release-sync\//);
  }
  assert.equal(git(f.remote, "for-each-ref", "--format=%(refname)"), "");
  assert.deepEqual(f.ghCalls(), []);
});

test("requires a token and all three arguments", (t) => {
  const f = fixture();
  t.after(f.cleanup);
  assert.equal(f.run(["release-sync/x", "t"]).status, 2);
  const missingToken = f.run(["release-sync/x", "t", "b"], { GH_TOKEN: "" });
  assert.notEqual(missingToken.status, 0);
  assert.match(missingToken.stderr, /GH_TOKEN is required/);
});

test("release workflows deliver to protected branches only through this script", () => {
  for (const file of ["mcp-release", "plugin-cli-release", "publish-packages", "contributors"]) {
    const workflow = readFileSync(new URL(`../workflows/${file}.yml`, import.meta.url), "utf8");
    assert.match(workflow, /bash \.github\/scripts\/open-sync-pull-request\.sh "/, file);
    assert.match(workflow, /"release-sync\/[a-z-]+/, file);
    assert.match(workflow, /pull-requests: write/, file);
    assert.doesNotMatch(workflow, /HEAD:main|HEAD:dev|HEAD:beta|HEAD:stable|ref: main\b|origin main\b|\[skip ci\]/, file);
  }
});
