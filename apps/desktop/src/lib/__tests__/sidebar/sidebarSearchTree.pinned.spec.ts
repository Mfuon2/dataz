import { describe, expect, it } from "vitest";
import { filterSidebarTree } from "@/lib/sidebar/sidebarSearchTree";
import type { TreeNode } from "@/types/database";

// Reproduces issue #11386: when a "job" search matched several tables, the pinned table (sys_job_log) was pushed
// by score reordering below a better-matching sibling (job_queue, prefix match).
// The store already puts pinned nodes first among siblings; the search projection must keep that priority.

/** Builds a table node in the search results; pinned = true means the user pinned it. */
function table(id: string, label: string, pinned?: boolean): TreeNode {
  return { id, label, type: "table", connectionId: "conn", database: "app", schema: "public", ...(pinned ? { pinned: true } : {}) };
}

/** Builds the schema node that holds the table nodes (its label does not match "job"; it is kept only as an ancestor). */
function schema(children: TreeNode[]): TreeNode {
  return { id: "conn:app:public", label: "public", type: "schema", connectionId: "conn", database: "app", isExpanded: true, children };
}

function childLabels(nodes: TreeNode[]): string[] {
  return (nodes[0]?.children ?? []).map((node) => node.label);
}

describe("sidebar search pinned ordering", () => {
  it("keeps a pinned table above a better-scoring unpinned sibling", () => {
    // job_queue is a prefix match (score 90); sys_job_log is only a word-start match (80) but is pinned.
    const tree = [schema([table("t1", "job_queue"), table("t2", "sys_job_log", true), table("t3", "qrtz_job_details")])];

    expect(childLabels(filterSidebarTree(tree, "job", new Set()))).toEqual(["sys_job_log", "job_queue", "qrtz_job_details"]);
  });

  it("preserves the custom order of pinned siblings instead of re-ranking them by score", () => {
    // Two pinned tables keep the user's drag order from the store even when their scores differ.
    const tree = [schema([table("t2", "sys_job_log", true), table("t1", "job_queue", true), table("t3", "qrtz_job_details")])];

    expect(childLabels(filterSidebarTree(tree, "job", new Set()))).toEqual(["sys_job_log", "job_queue", "qrtz_job_details"]);
  });

  it("still ranks unpinned matches by match score", () => {
    const tree = [schema([table("t3", "qrtz_job_details"), table("t1", "job_queue")])];

    expect(childLabels(filterSidebarTree(tree, "job", new Set()))).toEqual(["job_queue", "qrtz_job_details"]);
  });
});
