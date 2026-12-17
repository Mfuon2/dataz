import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

function latestRun(pages, sha, source) {
  const matchesSource = (run) => {
    if (source === "dev") return run.event === "push" && run.head_branch === "dev";
    if (source === "beta") return run.event === "workflow_dispatch" && /^v\d+\.\d+\.\d+-beta\.\d{8}\.\d+$/.test(run.head_branch);
    return ["push", "pull_request"].includes(run.event);
  };
  const runs = pages.flatMap((page) => page.workflow_runs ?? [])
    .filter((run) => run.head_sha === sha && matchesSource(run))
    .sort((a, b) => b.run_number - a.run_number || b.run_attempt - a.run_attempt);
  return runs[0];
}

export function validateReleaseCi(pages, sha, source) {
  const latest = latestRun(pages, sha, source);
  if (!latest || latest.status !== "completed" || latest.conclusion !== "success") {
    throw new Error(`Latest CI run for ${sha} must complete successfully before promotion (${latest ? `${latest.status}/${latest.conclusion}` : "no CI run"}).`);
  }
  return latest;
}

export async function waitForPromotion(read, sha, source, pause = () => new Promise(resolve => setTimeout(resolve, 60000))) {
  const start = Date.now();
  for (;;) {
    const pages = read();
    const run = latestRun(pages, sha, source);
    const elapsed = Date.now() - start;
    if (run?.status === "completed" || (!run && elapsed >= 10 * 60000)) {
      return validateReleaseCi(pages, sha, source);
    }
    if (elapsed >= 340 * 60000) throw Error("Promotion timed out. Check the source workflow and rerun this check.");
    console.log(`Waiting for ${source} validation of ${sha}: ${run ? run.id + " " + run.status : "awaiting workflow registration"}`);
    await pause();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [repository, sha, source] = process.argv.slice(2);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? "") || !/^[a-f0-9]{40}$/i.test(sha ?? "")) {
    throw new Error("Usage: validate-release-ci.mjs <owner/repo> <commit-sha>");
  }
  if (source && !["dev", "beta"].includes(source)) throw Error("Invalid promotion source");
  const workflow = source === "beta" ? "release.yml" : "ci.yml";
  const read = () => JSON.parse(execFileSync("gh", [
    "api", "--paginate", "--slurp",
    `repos/${repository}/actions/workflows/${workflow}/runs?head_sha=${sha}&per_page=100`,
  ], { encoding: "utf8", timeout: 45000, maxBuffer: 16777216 }));
  const run = source ? await waitForPromotion(read, sha, source) : validateReleaseCi(read(), sha);
  console.log(`Validated CI run ${run.id} for ${sha}.`);
}
