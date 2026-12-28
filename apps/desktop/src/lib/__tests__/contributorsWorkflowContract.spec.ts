import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const UPSTREAM_REPOSITORY = "Mfuon2/dataz";
// Normalize CRLF so line-based matching is checkout-independent.
const workflow = readFileSync(resolve(process.cwd(), ".github/workflows/contributors.yml"), "utf8").replace(/\r\n/g, "\n");

/** The raw lines of the `update` job block: from its key line until the next job key. */
function updateJobLines(source: string): string[] {
  const jobsStart = source.indexOf("\njobs:");
  expect(jobsStart).toBeGreaterThanOrEqual(0);
  const key = "  update:";
  const start = source.indexOf(`\n${key}\n`, jobsStart);
  expect(start, "job update exists under jobs:").toBeGreaterThanOrEqual(0);
  const lines = source.slice(start + 1).split(/\r?\n/);
  const block = [lines[0]];
  for (const line of lines.slice(1)) {
    // The next job key (same 2-space indent) ends this block; anything less
    // indented than a job key ends the jobs section entirely.
    if (/^  [A-Za-z0-9_-]+:$/.test(line)) break;
    if (line.trim() !== "" && !line.startsWith("    ")) break;
    block.push(line);
  }
  return block;
}

/** Index of the step declared with the given name or action, or -1 when absent. */
function stepIndex(block: string[], step: string): number {
  return block.findIndex((line) => line.trim() === `- name: ${step}` || line.trim() === `- uses: ${step}`);
}

describe("contributors workflow contract", () => {
  it("guards the update job to the upstream repository", () => {
    const block = updateJobLines(workflow);
    const guardLine = block.find((line) => line.trim().startsWith("if:"));
    expect(guardLine, "job update has a repository guard").toBeDefined();
    expect(guardLine?.trim()).toBe(`if: github.repository == '${UPSTREAM_REPOSITORY}'`);
    // Job-level condition: the `if:` sits directly on the job, not inside a step.
    expect(guardLine, "job update guard is job-level").toMatch(/^ {4}if:/);
  });

  it("delivers the snapshot to dev through a sync pull request", () => {
    const block = updateJobLines(workflow).join("\n");
    // dev requires a green ci check, so the job never pushes to a protected branch.
    expect(block).toContain("ref: dev");
    expect(block).toContain("secrets.MCP_RELEASE_TOKEN || secrets.PROJECT_AUTOMATION_TOKEN || github.token");
    expect(block).toContain('open-sync-pull-request.sh "release-sync/contributors"');
    expect(block).not.toMatch(/git push|git pull --rebase/);
  });

  it("preserves the triggers, permissions, and serialization", () => {
    // Triggers: the weekly schedule and a manual dispatch.
    expect(workflow).toContain('cron: "0 18 * * 0"');
    expect(workflow).toContain("workflow_dispatch:");
    // The snapshot job pushes a bot branch and opens a pull request.
    expect(workflow).toContain("contents: write");
    expect(workflow).toContain("pull-requests: write");
    // Serialization so overlapping runs cannot race the same upstream ref.
    expect(workflow).toContain("group: contributors");
    expect(workflow).toContain("cancel-in-progress: true");
  });
});
