import type { ConnectionConfig, ObjectSourceKind, TreeNode } from "@/types/database";
import { quotePostgresIdentifier } from "@/lib/database/databaseUserAdmin";
import type { JdbcDialectConnection } from "@/lib/database/jdbcDialect";
import { connectionIsEffectivelyReadOnly } from "@/lib/database/readOnlyWriteAccess";
import { isSqlServerLinkedNode, quoteSqlServerIdentifier } from "@/lib/database/sqlServerLinkedServers";
import { mysqlObjectTemplateForGroup, type MysqlObjectTemplate } from "@/lib/sidebar/mysqlObjectTemplates";
import { firebirdObjectTemplateForGroup, type FirebirdObjectTemplate } from "@/lib/sidebar/firebirdObjectTemplates";

/**
 * Identity of an object created from a template: an "object draft". With it, the tab is no longer plain SQL;
 * saving creates the object directly in the database (like "New view") instead of storing a .sql file in the SQL library.
 *
 * `draft` separates drafts from existing objects: `name` is only the template's placeholder name, which may not exist
 * in the database and was never selected by the user. Drafts only create, never replace; no replace or delete keyed
 * on object identity may land on this placeholder name (see `saveObjectSourceTab`).
 */
export interface TemplateObjectSource {
  schema?: string;
  name: string;
  objectType: ObjectSourceKind;
  draft: true;
}

export type SidebarObjectTemplate = MysqlObjectTemplate | FirebirdObjectTemplate | { titleKey: "contextMenu.createSequence" | "contextMenu.createProcedure"; sql: string };

export function sidebarObjectTemplateForGroup(connection: (JdbcDialectConnection & Partial<Pick<ConnectionConfig, "id" | "read_only">>) | undefined, node: Pick<TreeNode, "type" | "database" | "tableName" | "schema" | "linkedServer" | "linkedCatalog" | "linkedSchema">): SidebarObjectTemplate | null {
  if (connection?.db_type === "postgres" && (node.type === "schema" || node.type === "group-sequences") && node.database && node.schema) {
    return {
      titleKey: "contextMenu.createSequence",
      sql: `CREATE SEQUENCE ${quotePostgresIdentifier(node.schema)}.new_sequence
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    START WITH 1
    CACHE 1
    NO CYCLE;`,
    };
  }
  if (connection?.db_type === "sqlserver" && node.type === "group-procedures" && node.database && !isSqlServerLinkedNode(node) && !connectionIsEffectivelyReadOnly(connection)) {
    const name = node.schema ? `${quoteSqlServerIdentifier(node.schema)}.[new_procedure]` : "[new_procedure]";
    return {
      titleKey: "contextMenu.createProcedure",
      sql: `CREATE PROCEDURE ${name}
AS
BEGIN
  SET NOCOUNT ON;
  SELECT 1;
END;`,
    };
  }
  return mysqlObjectTemplateForGroup(connection, node) || firebirdObjectTemplateForGroup(connection, node);
}

const templateObjectNameByKind = { procedure: "new_procedure", function: "new_function", trigger: "new_trigger" } as const;

/**
 * Whether a tab created from a "New" template is an object draft. Only MySQL routine and trigger templates opt in:
 * their execution path has a create-only, never-replace mode (`build_new_object_source_statements`),
 * so saving a draft never replaces or deletes an existing object.
 *
 * Other templates **deliberately stay plain query tabs**, with unchanged save behaviour:
 * - SQL Server: all non-view objects are rewritten to ALTER, so the first save of a new object always fails;
 * - PostgreSQL sequences: no create semantics, the second save reports the object already exists;
 * - Firebird: templates use `CREATE OR ALTER`, so saving as a draft would replace a same-named object in the database.
 */
export function sidebarObjectTemplateSource(connection: Partial<Pick<ConnectionConfig, "db_type" | "driver_profile">> | undefined, node: Pick<TreeNode, "type" | "database" | "tableName">, schema?: string): TemplateObjectSource | null {
  const template = mysqlObjectTemplateForGroup(connection, node);
  if (!template) return null;
  return { schema, name: templateObjectNameByKind[template.kind], objectType: template.kind.toUpperCase() as ObjectSourceKind, draft: true };
}
