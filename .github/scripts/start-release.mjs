import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const repo = "Mfuon2/dataz";
const stable = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const beta = /^v\d+\.\d+\.\d+-beta\.\d{8}\.\d+$/;
const numeric = (tag) => tag.slice(1).split(".").map(Number);

export function plan(channel, version, refs, sha, now = new Date()) {
  if (!["beta", "stable"].includes(channel)) throw Error("Expected beta or stable");
  const base = "v" + version.split("-")[0];
  if (!stable.test(base)) throw Error("Invalid desktop version");
  const tags = refs.map(({ ref, object }) => ({ name: ref.slice("refs/tags/".length), sha: object.sha }));
  const existing = tags.find(t => t.sha === sha && (channel === "beta" ? beta : stable).test(t.name));
  if (existing) return { tag: existing.name, create: false };
  let next = base;
  for (const { name } of tags) {
    if (!stable.test(name)) continue;
    const [a, b, c] = numeric(name);
    const [x, y, z] = numeric(next);
    if (a > x || (a === x && (b > y || (b === y && c >= z)))) next = `v${a}.${b}.${c + 1}`;
  }
  if (channel === "beta") {
    const prefix = next + "-beta." + now.toISOString().slice(0, 10).replaceAll("-", "") + ".";
    const numbers = tags.filter(t => beta.test(t.name) && t.name.startsWith(prefix)).map(t => Number(t.name.slice(prefix.length)));
    next = prefix + (Math.max(0, ...numbers) + 1);
  }
  return { tag: next, create: true };
}

export function start(env, gh, version, log) {
  const { GITHUB_SHA: sha } = env;
  const channel = /^refs\/heads\/(beta|stable)$/.exec(env.GITHUB_REF)?.[1];
  if (env.GITHUB_REPOSITORY !== repo || env.GITHUB_EVENT_NAME !== "push" || !channel || !/^[a-f0-9]{40}$/.test(sha)) throw Error("Expected a Dataz beta or stable push");
  const api = "repos/" + repo;
  const refs = JSON.parse(gh("api", api + "/git/matching-refs/tags/v"));
  const { tag, create } = plan(channel, version, refs, sha);
  if (gh("api", api + "/commits/" + channel, "--jq", ".sha") !== sha) throw Error("Release branch advanced. Skipping the old commit.");
  if (create) {
    gh("api", "-X", "POST", api + "/git/refs", "-f", "ref=refs/tags/" + tag, "-f", "sha=" + sha);
  } else if (env.GITHUB_RUN_ATTEMPT === "1") {
    log(`Already tagged ${tag}. Check [Release](https://github.com/${repo}/actions/workflows/release.yml) before retrying.`);
    return;
  }
  log(`Tag **${tag}** at ${sha}. Follow [Release](https://github.com/${repo}/actions/workflows/release.yml) for signing and publication.`);
  // A tag created with GITHUB_TOKEN does not trigger a push workflow.
  gh("workflow", "run", "release.yml", "--repo", repo, "--ref", tag, "-f", "release_tag=" + tag);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const gh = (...args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
  const { version } = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
  start(process.env, gh, version, line => appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + "\n"));
}
