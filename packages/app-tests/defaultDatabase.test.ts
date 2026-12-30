import assert from "node:assert/strict";
import { test } from "vitest";
import { TREE_SCHEMA_DEFAULT_DATABASE_SELECT_VALUE, decodeSelectableDatabaseValue, encodeSelectableDatabaseValue, formatDatabaseLabel, isDefaultDatabase, resolveDefaultDatabase } from "../../apps/desktop/src/lib/database/defaultDatabase.ts";

test("prefers the default database saved on the connection", () => {
  assert.equal(resolveDefaultDatabase({ database: "analytics" }, ["app", "analytics"]), "analytics");
});

test("falls back to the first selectable database when the default is empty", () => {
  assert.equal(resolveDefaultDatabase({ database: undefined }, ["app", "analytics"]), "app");
});

test("returns an empty string when there is no default database and no candidates", () => {
  assert.equal(resolveDefaultDatabase({ database: undefined }, []), "");
});

test("Cloudflare D1 uses the SQLite main namespace instead of the Database ID from the credentials", () => {
  assert.equal(resolveDefaultDatabase({ db_type: "cloudflare-d1", database: "d1-database-uuid" }, []), "main");
  assert.equal(isDefaultDatabase({ db_type: "cloudflare-d1", database: "d1-database-uuid" }, "main"), true);
  assert.equal(isDefaultDatabase({ db_type: "cloudflare-d1", database: "d1-database-uuid" }, "d1-database-uuid"), false);
});

test("SQLite file paths are not treated as logical database names", () => {
  assert.equal(resolveDefaultDatabase({ db_type: "sqlite", database: "/tmp/stale.sqlite" }, []), "main");
  assert.equal(resolveDefaultDatabase({ db_type: "sqlite", database: "C:\\data\\stale.db" }, []), "main");
  assert.equal(resolveDefaultDatabase({ db_type: "sqlite", database: "file:/tmp/stale.sqlite" }, []), "main");
  assert.equal(isDefaultDatabase({ db_type: "sqlite", database: "/tmp/stale.sqlite" }, "main"), true);
});

test("SQLite attached database aliases stay unchanged", () => {
  assert.equal(resolveDefaultDatabase({ db_type: "sqlite", database: "analytics" }, ["main"]), "analytics");
  assert.equal(isDefaultDatabase({ db_type: "sqlite", database: "analytics" }, "analytics"), true);
});

test("detects whether the current database is the default database", () => {
  assert.equal(isDefaultDatabase({ database: "analytics" }, "analytics"), true);
  assert.equal(isDefaultDatabase({ database: "analytics" }, "app"), false);
  assert.equal(isDefaultDatabase(undefined, "analytics"), false);
  assert.equal(isDefaultDatabase({ database: "analytics" }, ""), false);
});

test("tree-schema default database encodes to a stable selectable value and decodes back to an empty string", () => {
  assert.equal(encodeSelectableDatabaseValue("saphana", ""), TREE_SCHEMA_DEFAULT_DATABASE_SELECT_VALUE);
  assert.equal(decodeSelectableDatabaseValue("saphana", TREE_SCHEMA_DEFAULT_DATABASE_SELECT_VALUE), "");
});

test("named databases keep their original value", () => {
  assert.equal(encodeSelectableDatabaseValue("saphana", "SALES"), "SALES");
  assert.equal(decodeSelectableDatabaseValue("saphana", "SALES"), "SALES");
});

test("database labels reuse the default-database display semantics", () => {
  assert.equal(formatDatabaseLabel({ db_type: "saphana" }, "", { defaultDatabase: "Default", noDatabase: "No database selected" }), "Default");
  assert.equal(
    formatDatabaseLabel({ db_type: "postgres" }, "analytics", {
      defaultDatabase: "Default",
      noDatabase: "No database selected",
    }),
    "analytics",
  );
  assert.equal(formatDatabaseLabel({ db_type: "redis" }, "3", { defaultDatabase: "Default", noDatabase: "No database selected" }), "db3");
});
