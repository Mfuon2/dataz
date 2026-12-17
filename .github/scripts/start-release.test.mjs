import assert from "node:assert/strict";
import test from "node:test";
import { plan, start } from "./start-release.mjs";

const sha = "a".repeat(40);
const env = { GITHUB_SHA: sha, GITHUB_REPOSITORY: "Mfuon2/dataz", GITHUB_REF: "refs/heads/stable", GITHUB_RUN_ATTEMPT: "1", GITHUB_EVENT_NAME: "push" };
const ref = (name, hash = "b".repeat(40)) => ({ ref: "refs/tags/" + name, object: { sha: hash } });
const now = new Date("2026-12-15T01:00:00Z");

test("first release uses the source version and increments numerically after stable", () => {
  assert.equal(plan("stable", "0.6.79", [], sha).tag, "v0.6.79");
  const refs = [ref("v0.6.99"), ref("v0.6.100"), ref("v1.0.0-beta.20261215.1"), ref("v0.5.1")];
  assert.equal(plan("stable", "0.6.79", refs, sha).tag, "v0.6.101");
  assert.equal(plan("stable", "0.7.0", refs, sha).tag, "v0.7.0");
});

test("betas increment within a UTC day and can be followed by stable on the same commit", () => {
  const refs = [ref("v1.0.0"), ref("v1.0.1-beta.20261215.3"), ref("v1.0.1-beta.20261214.7")];
  assert.equal(plan("beta", "1.0.0", refs, sha, now).tag, "v1.0.1-beta.20261215.4");
  assert.equal(plan("stable", "1.0.0", [...refs, ref("v1.0.1-beta.20261215.4", sha)], sha).tag, "v1.0.1");
});

function mock(refs = [], head = sha) {
  const writes = [];
  const gh = (...args) => {
    if (args[1]?.endsWith("/tags/v")) return JSON.stringify(refs);
    if (args[1]?.endsWith("/commits/stable") || args[1]?.endsWith("/commits/beta")) return head;
    writes.push(args);
  };
  return { writes, run: overrides => start({ ...env, ...overrides }, gh, "0.6.79", () => {}) };
}

test("tags the exact commit and explicitly dispatches the tag workflow", () => {
  const m = mock();
  m.run();
  assert.deepEqual(m.writes, [
    ["api", "-X", "POST", "repos/Mfuon2/dataz/git/refs", "-f", "ref=refs/tags/v0.6.79", "-f", "sha=" + sha],
    ["workflow", "run", "release.yml", "--repo", "Mfuon2/dataz", "--ref", "v0.6.79", "-f", "release_tag=v0.6.79"],
  ]);
});

test("duplicate requests skip, failed dispatch retries reuse the existing tag", () => {
  const m = mock([ref("v0.6.79", sha)]);
  m.run();
  assert.deepEqual(m.writes, []);
  m.run({ GITHUB_RUN_ATTEMPT: "2" });
  assert.equal(m.writes.length, 1);
  assert.equal(m.writes[0][0], "workflow");
});

test("rejects stale builds, other owners, branches and invalid channels before writes", () => {
  const m = mock();
  for (const override of [{ GITHUB_REF: "refs/heads/dev" }, { GITHUB_REPOSITORY: "other/dataz" }, { GITHUB_REF: "refs/heads/main" }, { GITHUB_REF: "refs/tags/v1.0.0" }, { GITHUB_EVENT_NAME: "workflow_dispatch" }]) {
    assert.throws(() => m.run(override));
  }
  const stale = mock([], "c".repeat(40));
  assert.throws(() => stale.run());
  assert.deepEqual([...m.writes, ...stale.writes], []);
});

test("only the branch selects the channel, even with a conflicting environment variable", () => {
  const m = mock();
  m.run({ GITHUB_REF: "refs/heads/beta", CHANNEL: "stable", DATAZ_AUTO_RELEASE: "stable" });
  assert.match(m.writes[0][5], /^ref=refs\/tags\/v0\.6\.79-beta\.\d{8}\.1$/);
  assert.equal(m.writes[1][6], m.writes[0][5].slice("ref=refs/tags/".length));
});

test("promotion rules allow only same-repository dev to beta and beta to stable", async () => {
  const { readFileSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const policy = readFileSync(new URL("../workflows/promotion.yml", import.meta.url), "utf8");
  const script = policy.split("run: |")[1].split("\n      - uses:")[0];
  for (const [source, target, allowed] of [
    ["dev", "beta", true], ["beta", "stable", true], ["dev", "stable", false],
    ["feature", "beta", false], ["stable", "beta", false], ["main", "stable", false],
  ]) {
    for (const repo of ["Mfuon2/dataz", "fork/dataz"]) {
      const result = spawnSync("bash", ["-c", script], {
        env: { GITHUB_REPOSITORY: "Mfuon2/dataz", SOURCE_REPO: repo, GITHUB_HEAD_REF: source, GITHUB_BASE_REF: target },
      });
      assert.equal(result.status, allowed && repo === "Mfuon2/dataz" ? 0 : 1, repo + " " + source + " to " + target);
    }
  }
});
