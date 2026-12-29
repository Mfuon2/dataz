import { describe, expect, it } from "vitest";
import { sidebarObjectTemplateForGroup, sidebarObjectTemplateSource } from "@/lib/sidebar/databaseObjectTemplates";

// #16030: tabs opened from "New procedure / function / trigger" must carry the object identity,
// so saving writes back to the database instead of storing a saved SQL file. The name must match the template SQL,
// otherwise saving creates the object under the wrong name.
//
// The identity is marked `draft`: it is the template's placeholder name, not an existing object. Save and run must treat it as "create",
// never replace or drop by the placeholder name. Review reproduced an existing `new_procedure` being dropped by the draft.
const node = (type: string, extra: Record<string, unknown> = {}) => ({ type, database: "app", schema: "app", tableName: "orders", ...extra }) as never;
const connection = (db_type?: string, extra: Record<string, unknown> = {}) => ({ db_type, ...extra }) as never;

describe("template object source", () => {
  it("marks MySQL templates as drafts named after the object inside the SQL", () => {
    const cases = [
      ["group-procedures", "CREATE PROCEDURE `app`.`new_procedure`()", "new_procedure", "PROCEDURE"],
      ["group-functions", "CREATE FUNCTION `app`.`new_function`()", "new_function", "FUNCTION"],
      ["group-triggers", "CREATE TRIGGER `app`.`new_trigger`", "new_trigger", "TRIGGER"],
    ] as const;
    for (const [group, sql, name, objectType] of cases) {
      expect(sidebarObjectTemplateForGroup(connection("mysql"), node(group))?.sql).toContain(sql);
      expect(sidebarObjectTemplateSource(connection("mysql"), node(group), "app")).toEqual({ schema: "app", name, objectType, draft: true });
    }
  });

  // In the execution path only MySQL routines and triggers have a create-only (no replace) mode. Saving the templates below
  // as drafts would hit objects the user never selected, so they stay plain query tabs with unchanged save behaviour:
  // the Firebird template is CREATE OR ALTER and replaces a same-named object; SQL Server rewrites CREATE to ALTER;
  // PostgreSQL sequences have no create-only semantics. The templates remain, just without an object identity.
  it.each([
    ["firebird", "group-procedures", 'CREATE OR ALTER PROCEDURE "new_procedure"'],
    ["firebird", "group-functions", 'CREATE OR ALTER FUNCTION "new_function"'],
    ["firebird", "group-triggers", 'CREATE OR ALTER TRIGGER "new_trigger"'],
    ["sqlserver", "group-procedures", "CREATE PROCEDURE [app].[new_procedure]"],
    ["postgres", "schema", 'CREATE SEQUENCE "app".new_sequence'],
  ])("leaves the %s %s template on the old save path", (dbType, group, sql) => {
    expect(sidebarObjectTemplateForGroup(connection(dbType), node(group))?.sql).toContain(sql);
    expect(sidebarObjectTemplateSource(connection(dbType), node(group), "app")).toBeNull();
  });

  // Classify every source, not just the cell that yields a draft: node types without a template, other MySQL
  // driver configurations, and no connection at all must all produce no draft.
  it("classifies every template source", () => {
    const groups = ["group-procedures", "group-functions", "group-triggers", "group-sequences", "group-tables", "schema"];
    const sources: [string | undefined, Record<string, unknown>, string[]][] = [
      ["mysql", {}, ["group-procedures", "group-functions", "group-triggers"]],
      ["mysql", { driver_profile: "custom_mysql" }, ["group-procedures", "group-functions", "group-triggers"]],
      ["mysql", { driver_profile: "mariadb" }, []],
      ["firebird", {}, []],
      ["sqlserver", {}, []],
      ["postgres", {}, []],
      ["oracle", {}, []],
      [undefined, {}, []],
    ];
    for (const [dbType, extra, drafting] of sources) {
      for (const group of groups) {
        const source = sidebarObjectTemplateSource(connection(dbType, extra), node(group));
        expect(source?.draft, `${dbType} ${group}`).toBe(drafting.includes(group) ? true : undefined);
        if (!drafting.includes(group)) expect(source).toBeNull();
      }
    }
  });
});
