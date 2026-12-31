import type { DatabaseType } from "@/types/database";

/**
 * Dialects supported by the batch path of "Find in database" (batch column loading + multi-table probes),
 * mirroring the family checks in Rust `database_search_columns_sql` / `database_search_probe_sql`;
 * both sets must change together (a unit test locks the shape).
 */
const BULK_DATABASE_SEARCH_TYPES = new Set<DatabaseType>(["oracle", "oceanbase-oracle", "dameng", "mysql", "doris", "starrocks", "manticoresearch", "goldendb", "postgres", "kingbase", "highgo", "uxdb", "vastbase", "opengauss", "gaussdb", "kwdb", "yashandb", "oscar", "redshift", "sqlserver"]);

export function supportsBulkDatabaseSearch(dbType?: DatabaseType): boolean {
  return !!dbType && BULK_DATABASE_SEARCH_TYPES.has(dbType);
}

export { BULK_DATABASE_SEARCH_TYPES };
