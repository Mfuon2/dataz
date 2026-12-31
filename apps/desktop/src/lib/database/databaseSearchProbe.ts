import type { DatabaseType } from "@/types/database.ts";
import * as api from "@/lib/backend/api.ts";
import { isNumericSearchColumn, isTextSearchColumn, parseNumericTerm } from "@/lib/database/databaseSearch.ts";
import type { DatabaseSearchColumnLite } from "@/lib/database/databaseSearchColumns.ts";

/** Max tables and conditions merged into one probe statement (hitting either cap starts a new batch, so huge statements don't overwhelm the parser). */
export const DATABASE_SEARCH_PROBE_TABLE_BATCH_SIZE = 20;
export const DATABASE_SEARCH_PROBE_CONDITION_LIMIT = 500;

export interface DatabaseSearchProbeSqlOptions {
  databaseType?: DatabaseType;
  driverProfile?: string;
  tables: Array<{
    schema?: string;
    tableName: string;
    columns: DatabaseSearchColumnLite[];
  }>;
  term: string;
  limit?: number;
}

export function countProbeConditions(columns: DatabaseSearchColumnLite[], term: string): number {
  const textCount = columns.filter(isTextSearchColumn).length;
  const numericCount = parseNumericTerm(term) ? columns.filter(isNumericSearchColumn).length : 0;
  return textCount + numericCount;
}

/**
 * Compute the (exclusive) end index of the next probe batch starting at nextIndex, bounded by both the table and condition caps;
 * always includes at least one table to avoid an endless zero-condition loop (tables without column info count as 0 conditions and use the in-batch per-table fallback).
 * tasks holds each table's prefetched columns (undefined = no catalog info).
 */
export function nextProbeChunkEnd(nextIndex: number, endIndex: number, tasks: Array<DatabaseSearchColumnLite[] | undefined>, term: string, options?: { tableBatchSize?: number; conditionLimit?: number }): number {
  const tableBatchSize = options?.tableBatchSize ?? DATABASE_SEARCH_PROBE_TABLE_BATCH_SIZE;
  const conditionLimit = options?.conditionLimit ?? DATABASE_SEARCH_PROBE_CONDITION_LIMIT;
  let end = Math.min(nextIndex, endIndex);
  let conditions = 0;
  let tables = 0;
  while (end < endIndex && tables < tableBatchSize) {
    const taskConditions = tasks[end] ? countProbeConditions(tasks[end]!, term) : 0;
    if (tables > 0 && conditions + taskConditions > conditionLimit) break;
    conditions += taskConditions;
    tables += 1;
    end += 1;
  }
  return Math.max(end, nextIndex + 1 <= endIndex ? nextIndex + 1 : nextIndex);
}

/**
 * Run one multi-table probe statement and return the set of matching table indices (relative to the given tables).
 * Statement failures are thrown; the caller falls back to the per-table path for that batch.
 */
export async function probeTables(options: {
  databaseType?: DatabaseType;
  driverProfile?: string;
  term: string;
  limit: number;
  tables: DatabaseSearchProbeSqlOptions["tables"];
  buildSql?: typeof api.buildDatabaseSearchProbeSql;
  executeQuery: (sql: string, executionId: string) => Promise<{ columns: string[]; rows: unknown[][] }>;
  executionId: string;
}): Promise<Set<number>> {
  const buildSql = options.buildSql ?? api.buildDatabaseSearchProbeSql;
  const probe = await buildSql({
    databaseType: options.databaseType,
    driverProfile: options.driverProfile,
    tables: options.tables,
    term: options.term,
    limit: options.limit,
  });
  if (!probe?.sql) return new Set();

  const result = await options.executeQuery(probe.sql, options.executionId);
  const headerIndex = new Map<string, number>();
  result.columns.forEach((name, index) => headerIndex.set(name.toLowerCase(), index));
  const labelIndex = headerIndex.get("table_label");
  const hitsIndex = headerIndex.get("hits");
  if (labelIndex === undefined) return new Set();

  // includedIndices[k] is the input table index for the k-th branch (t{k})
  const labelToIndex = new Map<string, number>();
  probe.includedIndices.forEach((tableIndex, branch) => {
    labelToIndex.set(`t${branch}`, tableIndex);
  });

  const hits = new Set<number>();
  for (const row of result.rows) {
    const label = String(row[labelIndex] ?? "").trim();
    const tableIndex = labelToIndex.get(label);
    if (tableIndex === undefined) continue;
    const hitCount = hitsIndex === undefined ? 1 : Number(row[hitsIndex] ?? 0);
    if (Number.isFinite(hitCount) && hitCount > 0) hits.add(tableIndex);
  }
  return hits;
}
