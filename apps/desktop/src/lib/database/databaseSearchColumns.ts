import type { DatabaseType } from "@/types/database.ts";
import * as api from "@/lib/backend/api.ts";
import { supportsBulkDatabaseSearch } from "@/lib/database/databaseSearchCapabilities.ts";

/** Minimal column shape for batch column loading: the data search path only uses name / data_type / is_primary_key. */
export interface DatabaseSearchColumnLite {
  name: string;
  data_type: string;
  is_primary_key: boolean;
}

export interface DatabaseSearchColumnsSqlOptions {
  databaseType?: DatabaseType;
  database: string;
  schema?: string;
}

/** (schema, table name) → columns. Keys are lowercased as a fallback: listTables and catalog rows sometimes differ in case. */
export type SearchColumnsByTable = Map<string, DatabaseSearchColumnLite[]>;

export function searchColumnsTableKey(schema: string | undefined, database: string, tableName: string): string {
  const owner = (schema && schema.trim()) || database;
  return `${owner.toLowerCase()}\n${tableName.toLowerCase()}`;
}

export function findSearchColumns(map: SearchColumnsByTable, schema: string | undefined, database: string, tableName: string): DatabaseSearchColumnLite[] | undefined {
  return map.get(searchColumnsTableKey(schema, database, tableName));
}

function isTruthyPrimaryKey(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value.trim().toLowerCase() === "1" || value.trim().toLowerCase() === "true";
  return false;
}

/**
 * Fetch the whole schema's column info with one catalog query and group it by table.
 * Any failure (unsupported dialect, catalog view not visible, execution error) returns an empty Map;
 * callers fall back to getColumns per table for missing tables, and the search is never aborted.
 */
export async function fetchDatabaseSearchColumns(options: {
  databaseType?: DatabaseType;
  database: string;
  schema?: string;
  buildSql?: typeof api.buildDatabaseSearchColumnsSql;
  executeQuery: (sql: string, executionId: string) => Promise<{ columns: string[]; rows: unknown[][]; truncated?: boolean }>;
  executionId: string;
}): Promise<SearchColumnsByTable> {
  const map: SearchColumnsByTable = new Map();
  if (!supportsBulkDatabaseSearch(options.databaseType)) return map;

  try {
    const buildSql = options.buildSql ?? api.buildDatabaseSearchColumnsSql;
    const built = await buildSql({
      databaseType: options.databaseType,
      database: options.database,
      schema: options.schema,
    });
    if (!built?.sql) return map;

    const result = await options.executeQuery(built.sql, options.executionId);
    // The catalog query rides the backend's default row cap (10k). A truncation
    // can land mid-table, and a table seen with only part of its columns would
    // make the probe miss keywords in the dropped columns — silently skipping
    // that table. Drop the whole catalog instead: an empty map sends every
    // table down the per-table getColumns fallback, which is always complete.
    if (result.truncated) return map;
    const headerIndex = new Map<string, number>();
    result.columns.forEach((name, index) => headerIndex.set(name.toLowerCase(), index));
    const tableIndex = headerIndex.get("table_name");
    const columnIndex = headerIndex.get("column_name");
    const typeIndex = headerIndex.get("data_type");
    const primaryKeyIndex = headerIndex.get("is_primary_key");
    if (tableIndex === undefined || columnIndex === undefined || typeIndex === undefined) return map;

    for (const row of result.rows) {
      const tableName = String(row[tableIndex] ?? "").trim();
      const columnName = String(row[columnIndex] ?? "").trim();
      if (!tableName || !columnName) continue;
      const key = searchColumnsTableKey(options.schema, options.database, tableName);
      let columns = map.get(key);
      if (!columns) {
        columns = [];
        map.set(key, columns);
      }
      columns.push({
        name: columnName,
        data_type: String(row[typeIndex] ?? ""),
        is_primary_key: primaryKeyIndex !== undefined && isTruthyPrimaryKey(row[primaryKeyIndex]),
      });
    }
  } catch {
    // Catalog query failed: return what was collected; callers fall back per table for the rest
  }
  return map;
}
