import assert from "node:assert/strict";
import { test } from "vitest";
import { buildDatabaseTreeNodes, sortSidebarNames } from "../../apps/desktop/src/lib/database/databaseTree.ts";

test("database nodes sort by natural name order", () => {
  const nodes = buildDatabaseTreeNodes("conn-1", [{ name: "db10" }, { name: "db2" }, { name: "campaign_data" }, { name: "cms" }, { name: "mk_campaign" }]);

  assert.deepEqual(
    nodes.map((node) => node.database),
    ["campaign_data", "cms", "db2", "db10", "mk_campaign"],
  );
  assert.equal(nodes.find((node) => node.database === "mk_campaign")?.id, "conn-1:mk_campaign");
});

test("sidebar name sorting uses numeric-aware ordering", () => {
  assert.deepEqual(sortSidebarNames(["db10", "db2", "db1"]), ["db1", "db2", "db10"]);
});

test("database nodes keep leading/trailing spaces in names and ignore whitespace-only names", () => {
  const nodes = buildDatabaseTreeNodes("conn-1", [{ name: " analytics" }, { name: "analytics" }, { name: "archive " }, { name: "   " }]);

  assert.deepEqual(
    nodes.map((node) => ({ id: node.id, label: node.label, database: node.database })),
    [
      { id: "conn-1: analytics", label: " analytics", database: " analytics" },
      { id: "conn-1:analytics", label: "analytics", database: "analytics" },
      { id: "conn-1:archive ", label: "archive ", database: "archive " },
    ],
  );
});
