/** Frontend types for the "Preview changes" request/response (backend: dml_preview_sql). */

export interface DmlChangePreviewSqlOptions {
  /** The DML statement the user wrote (usually the current statement). */
  sql: string;
  /** Connection type (selects the parsing dialect / default identifier quote). */
  databaseType?: string;
  /** The connection's identifier quote character (e.g. `"`, `` ` ``, `[`). */
  identifierQuote?: string;
  /** Target table columns (ordinal). When given for a single-table UPDATE, each new-value column follows its original column. */
  columns?: string[];
}

export interface DmlChangePreviewTableRef {
  catalog?: string;
  database?: string;
  schema?: string;
  table?: string;
}

export interface DmlChangePreviewSqlResult {
  /** Generated read-only SELECT: shows affected rows plus "new value" columns in the result grid. */
  sql: string;
  /** Statement type: update / insert / delete. */
  operation: string;
  /** Whether there are "new value" columns (UPDATE only). */
  hasNewValueColumns: boolean;
  /** Target table references (the frontend fetches their column metadata to interleave new-value columns). */
  tables: DmlChangePreviewTableRef[];
}

/** Rough check whether SQL text is previewable DML (controls visibility of the "Preview changes" entry). */
const DML_PREVIEW_RE = /^\s*(update|insert|delete)\b/i;

export function looksLikeDmlStatement(sql: string): boolean {
  return DML_PREVIEW_RE.test(sql);
}

const DML_KEYWORD_RE = /(^|\s)(update|insert|delete)\s/i;

/**
 * Whether `sql` contains a DML statement anywhere. Without a selection the executable SQL can be
 * the whole document, so any DML statement is enough to offer the preview action; the exact
 * "current statement" is resolved by the editor according to the execute mode.
 */
export function mayContainDmlStatement(sql: string): boolean {
  return looksLikeDmlStatement(sql) || DML_KEYWORD_RE.test(sql);
}
