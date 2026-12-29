import type { DatabaseType, QueryResult } from "@/types/database.ts";
import * as api from "@/lib/backend/api.ts";
import { buildTableSelectSql } from "@/lib/table/tableSelectSql.ts";
import { uuid } from "@/lib/common/utils.ts";
import { SINGLE_DATABASE_TYPES } from "@/lib/database/databaseCapabilitySets";
import { isXuguSyntheticScope } from "@/lib/sidebar/xuguPublicSynonyms";
import type { SqlInsertDialect } from "@/lib/export/sqlInsertMode";
import { SnapshotCompletionError } from "@/lib/export/snapshotCompletion";
import { isManualTransactionSessionExpired } from "@/lib/backend/errorUtils.ts";

export const DATABASE_EXPORT_ROW_LIMIT = 10_000;
export const DATABASE_EXPORT_PAGE_SIZE = 500;
export const DATABASE_EXPORT_INSERT_BATCH_SIZE = 100;

export interface ExportedTableSql {
  displayName: string;
  databaseType?: DatabaseType;
  schema?: string;
  tableName?: string;
  qualifiedTableName?: string;
  ddl?: string;
  columns: string[];
  columnTypes?: Array<string | null | undefined>;
  columnExtras?: Array<string | null | undefined>;
  spatialColumns?: QueryResult["spatial_columns"];
  spatialValues?: QueryResult["spatial_values"];
  rows: QueryResult["rows"];
  truncated?: boolean;
}

export interface BuildDatabaseSqlExportOptions {
  databaseName: string;
  exportedAt?: Date | string;
  tables: ExportedTableSql[];
  rowLimitPerTable?: number;
  insertBatchSize?: number;
  insertDialect?: SqlInsertDialect;
  connectionId?: string;
  database?: string;
  schema?: string;
}

export interface BuildExportInsertStatementsOptions {
  databaseType?: DatabaseType;
  schema?: string;
  tableName?: string;
  qualifiedTableName?: string;
  columns: string[];
  columnTypes?: Array<string | null | undefined>;
  columnExtras?: Array<string | null | undefined>;
  spatialColumns?: QueryResult["spatial_columns"];
  spatialValues?: QueryResult["spatial_values"];
  rows: QueryResult["rows"];
  /** Column names to exclude when generating INSERTs (e.g. exporting without the primary key), matched case-insensitively. */
  excludeColumns?: string[];
  batchSize?: number;
}

export interface BuildExportSqlInsertOptions extends BuildExportInsertStatementsOptions {
  insertDialect?: SqlInsertDialect;
}

export interface BuildExportPageSqlOptions {
  databaseType?: DatabaseType;
  driverProfile?: string;
  identifierQuote?: string;
  schema?: string;
  tableName: string;
  limit?: number;
  offset?: number;
}

export interface AllDatabaseExportPlanInput {
  databases: string[];
  schemaAware: boolean;
  schemasByDatabase?: Record<string, string[]>;
  /** Database type, used to detect single-database architectures (e.g. Dameng, Oracle).
   * For these, a selected "database" is really the schema itself, so each "database"
   * must not be expanded into all schemas as a Cartesian product. */
  dbType?: DatabaseType;
}

export interface AllDatabaseExportPlanItem {
  database: string;
  schema: string;
  fileStem: string;
  displayName: string;
}

/**
 * Return schemas that can be exported as ordinary schema-owned objects.
 *
 * Xugu exposes database-global namespaces (public synonyms and scheduler jobs)
 * through reserved synthetic schema names so the sidebar can reuse its normal
 * tree loading path. They are not real schemas and must not be offered by the
 * schema export selector.
 */
export function filterExportableSchemas(schemas: readonly string[], databaseType?: DatabaseType): string[] {
  if (databaseType !== "xugu") return [...schemas];
  return schemas.filter((schema) => !isXuguSyntheticScope(schema));
}

export interface DatabaseBackupSnapshotOptions {
  connectionId: string;
  database: string;
  enabled: boolean;
  reportCompletion?: boolean;
}

export function buildInsertStatements(options: BuildExportInsertStatementsOptions): Promise<string[]> {
  return api.buildExportInsertStatements(options);
}

export async function buildExportPageSql(options: BuildExportPageSqlOptions): Promise<string> {
  return buildTableSelectSql({
    databaseType: options.databaseType,
    driverProfile: options.driverProfile,
    identifierQuote: options.identifierQuote,
    schema: options.schema,
    tableName: options.tableName,
    limit: options.limit ?? DATABASE_EXPORT_PAGE_SIZE,
    offset: options.offset,
  });
}

export function generateDatabaseExportId(): string {
  return uuid();
}

export function shouldUseDatabaseBackupSnapshot(databaseType: DatabaseType | undefined, includeData: boolean, desktopRuntime: boolean): boolean {
  return desktopRuntime && includeData && (databaseType === "mysql" || databaseType === "postgres");
}

export async function runDatabaseExportUntilTerminal(request: api.DatabaseExportRequest, onProgress: (progress: api.ExportProgress) => void, reportCompletion = false): Promise<api.ExportProgress> {
  if (reportCompletion) {
    const outcome: { terminal?: api.ExportProgress } = {};
    let complete!: (progress: api.ExportProgress) => void;
    const terminalProgress = new Promise<api.ExportProgress>((resolve) => {
      complete = resolve;
    });
    try {
      await api.exportDatabaseSql(
        request,
        (progress) => {
          if (progress.status === "Done" || progress.status === "Cancelled" || progress.status === "Error" || progress.status === "Unknown") {
            outcome.terminal = progress;
            complete(progress);
          }
          onProgress(progress);
        },
        reportCompletion,
      );
    } catch (error) {
      if (!outcome.terminal) {
        // A failed SnapshotCompletionError proves the native invoke never
        // started; a generic rejection may still have an export in flight.
        if (error instanceof SnapshotCompletionError) throw error;
        throw new SnapshotCompletionError("unknown", error instanceof Error ? error.message : String(error));
      }
    }
    const terminal = await terminalProgress;
    if (terminal.status === "Unknown") throw new SnapshotCompletionError("unknown", terminal.error || "Export cleanup completion was not confirmed");
    if (terminal.status === "Error") throw new SnapshotCompletionError("failed", terminal.error || "Export failed");
    return terminal;
  }
  return new Promise<api.ExportProgress>((resolve, reject) => {
    api
      .exportDatabaseSql(request, (progress) => {
        onProgress(progress);
        if (progress.status === "Done" || progress.status === "Cancelled") {
          resolve(progress);
        } else if (progress.status === "Error") {
          reject(new Error(progress.error || "Export failed"));
        }
      })
      .catch(reject);
  });
}

export async function runWithDatabaseBackupSnapshot<T>(options: DatabaseBackupSnapshotOptions, operation: (snapshotSessionId: string | undefined) => Promise<T>, shouldPropagateCleanupError: (result: T) => boolean = () => true): Promise<T> {
  if (!options.enabled) return operation(undefined);

  if (options.reportCompletion) {
    let sessionId: string;
    try {
      sessionId = (await api.beginDatabaseBackupSnapshot(options.connectionId, options.database)).sessionId;
    } catch (error) {
      throw new SnapshotCompletionError("unknown", error instanceof Error ? error.message : String(error));
    }
    let result: T | undefined;
    let operationError: unknown;
    let failed = false;
    try {
      result = await operation(sessionId);
    } catch (error) {
      failed = true;
      operationError = error;
    }
    try {
      await api.rollbackManualTransaction(sessionId);
    } catch (error) {
      // A failed export stream already rolled the snapshot back on the
      // backend, so "session not found" confirms cleanup instead of leaving
      // it unknown. Keep the export's own outcome rather than masking its
      // real error (timeout, dropped connection) behind the cleanup reply.
      const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
      if (message === "Transaction session not found" || isManualTransactionSessionExpired(error)) {
        if (failed) throw operationError;
        return result as T;
      }
      if (operationError instanceof SnapshotCompletionError && operationError.status === "unknown") throw operationError;
      throw new SnapshotCompletionError("unknown", error instanceof Error ? error.message : String(error));
    }
    if (failed) throw operationError;
    return result as T;
  }

  const snapshot = await api.beginDatabaseBackupSnapshot(options.connectionId, options.database);
  let result: T | undefined;
  let operationCompleted = false;
  try {
    result = await operation(snapshot.sessionId);
    operationCompleted = true;
    return result;
  } finally {
    await api.rollbackManualTransaction(snapshot.sessionId).catch((error) => {
      if (operationCompleted && shouldPropagateCleanupError(result as T)) throw error;
    });
  }
}

export function buildAllDatabaseExportPlan(options: AllDatabaseExportPlanInput): AllDatabaseExportPlanItem[] {
  // For schema-aware single-database types (Dameng, Oracle, OceanBase-Oracle, etc.) a selected "database"
  // is really the schema itself; don't expand all schemas as a Cartesian product, export the selection as the schema.
  // Single-database types that aren't schema-aware (firebird/questdb/access, etc.) must go through flatMap to keep
  // the real database, otherwise database:"" overrides the backend db_config.database and breaks the connection.
  const singleDatabase = options.dbType ? SINGLE_DATABASE_TYPES.has(options.dbType) : false;
  if (singleDatabase && options.schemaAware) {
    return options.databases.map((schema) => ({
      database: "",
      schema,
      fileStem: schema,
      displayName: schema,
    }));
  }
  // PostgreSQL supports multiple schemas in one database. Keep the database
  // as the export unit so the backend can produce one restore script for all
  // schemas instead of one file per schema.
  if (options.dbType === "postgres" && options.schemaAware) {
    return options.databases.map((database) => ({
      database,
      schema: "",
      fileStem: database,
      displayName: database,
    }));
  }
  return options.databases.flatMap((database) => {
    const schemas = options.schemaAware ? filterExportableSchemas(options.schemasByDatabase?.[database] ?? [], options.dbType).filter((schema) => schema.trim()) : [database];
    const exportSchemas = schemas.length > 0 ? schemas : [database];
    const includeSchemaInFileName = options.schemaAware && exportSchemas.length > 1;

    return exportSchemas.map((schema) => ({
      database,
      schema,
      fileStem: includeSchemaInFileName ? `${database}.${schema}` : database,
      displayName: includeSchemaInFileName ? `${database}.${schema}` : database,
    }));
  });
}

export function buildDatabaseSqlExport(options: BuildDatabaseSqlExportOptions): Promise<string> {
  return api.buildDatabaseSqlExport({
    ...options,
    exportedAt: options.exportedAt instanceof Date ? options.exportedAt.toISOString() : options.exportedAt,
  });
}
