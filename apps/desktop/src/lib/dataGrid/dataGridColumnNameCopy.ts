import type { DatabaseType } from "@/types/database";
import { quoteTableIdentifier } from "@/lib/table/tableSelectSql";
import { BACKSLASH_ESCAPE_STRING_DIALECTS } from "@/lib/sql/sqlStatementRanges";
import { safeLocalStorageGet, safeLocalStorageSet } from "@/lib/backend/safeStorage";

export type ColumnNameCopySeparator = "tab" | "comma" | "newline" | "comma-newline";

/**
 * `identifier` wraps names in the database's identifier quote; `single` wraps them in
 * single quotes as SQL string literals, which is what an `IN ('a','b')` list needs and
 * works for any database (no identifier-quote support implied).
 */
export type ColumnNameCopyQuoteStyle = "identifier" | "single";

export const COLUMN_NAME_COPY_SEPARATOR_VALUES: Record<ColumnNameCopySeparator, string> = {
  tab: "\t",
  comma: ",",
  newline: "\n",
  "comma-newline": ",\n",
};

export const COLUMN_NAME_COPY_SEPARATOR_OPTIONS = Object.keys(COLUMN_NAME_COPY_SEPARATOR_VALUES) as ColumnNameCopySeparator[];

export const COLUMN_NAME_COPY_SEPARATOR_LABELS: Record<ColumnNameCopySeparator, string> = {
  tab: "\\t",
  comma: ",",
  newline: "\\n",
  "comma-newline": ",\\n",
};

export function isColumnNameCopySeparator(value: unknown): value is ColumnNameCopySeparator {
  return typeof value === "string" && value in COLUMN_NAME_COPY_SEPARATOR_VALUES;
}

// SQL execution is a product capability; it doesn't mean the database supports SQL identifier quoting.
const NON_SQL_DATABASE_TYPES = new Set<DatabaseType>(["redis", "mongodb", "elasticsearch", "easysearch", "meilisearch", "solr", "couchdb", "qdrant", "milvus", "weaviate", "chromadb", "etcd", "zookeeper", "consul", "mq", "nacos", "victoriametrics", "salesforce"]);
// quoteTableIdentifier returns jdbc/iotdb names as-is (no quote character available).
const UNQUOTABLE_DATABASE_TYPES = new Set<DatabaseType>(["jdbc", "iotdb"]);

export function supportsColumnNameQuoting(databaseType?: DatabaseType): boolean {
  return !!databaseType && !NON_SQL_DATABASE_TYPES.has(databaseType) && !UNQUOTABLE_DATABASE_TYPES.has(databaseType);
}

export interface ColumnNamesForCopyOptions {
  /** All column names of the result set; may include grid-internal helper columns. */
  allColumnNames: readonly string[];
  /**
   * Column indexes the grid actually displays (`displayableColumnIndexes`).
   *
   * "All column names" uses these indexes instead of spreading the result set: the result set may contain grid-internal
   * helper columns (`__DBX_PK_*` aliases for editable row location (#10464), Neo4j element ids, an added
   * row-number column) that aren't in the UI and shouldn't appear in copied column names. Columns the user hid are still
   * within "all column names", just not in "selected/visible column names".
   */
  displayableIndexes: readonly number[];
  /** Column names currently visible (not hidden by the user). */
  visibleColumnNames: readonly string[];
  scope: "all" | "visible";
}

export function columnNamesForCopy(options: ColumnNamesForCopyOptions): string[] {
  if (options.scope === "visible") return [...options.visibleColumnNames];
  return options.displayableIndexes.map((index) => options.allColumnNames[index]).filter((name): name is string => name !== undefined);
}

/**
 * Formats one name as a SQL string literal for the target dialect.
 *
 * `'` is always doubled, which every SQL dialect accepts. Dialects where a backslash
 * escapes the next character (MySQL family, via the same set the statement lexer uses)
 * also need `\` doubled — otherwise a name such as `C:\tmp` turns `\t` into a tab and
 * `a\'b` loses the string boundary (#14495 review).
 */
function sqlStringLiteralForCopy(name: string, databaseType?: DatabaseType): string {
  const escaped = (!!databaseType && BACKSLASH_ESCAPE_STRING_DIALECTS.has(databaseType) ? name.replaceAll("\\", "\\\\") : name).replaceAll("'", "''");
  return `'${escaped}'`;
}

export function formatColumnNamesForCopy(names: readonly string[], options: { separator: ColumnNameCopySeparator; quote?: boolean; quoteStyle?: ColumnNameCopyQuoteStyle; databaseType?: DatabaseType; showByComment?: boolean; commentByColumn?: Map<string, string> }): string {
  const singleQuoted = !!options.quote && options.quoteStyle === "single";
  const quote = singleQuoted || (!!options.quote && supportsColumnNameQuoting(options.databaseType));
  const displayNames = options.showByComment && options.commentByColumn ? names.map((name) => options.commentByColumn!.get(name) || name) : [...names];
  const parts = quote ? displayNames.map((name) => (singleQuoted ? sqlStringLiteralForCopy(name, options.databaseType) : quoteTableIdentifier(options.databaseType, name))) : displayNames;
  return parts.join(COLUMN_NAME_COPY_SEPARATOR_VALUES[options.separator]);
}

const SEPARATOR_STORAGE_KEY = "dbx-copy-column-names-separator";

export function loadColumnNameCopySeparator(): ColumnNameCopySeparator {
  const stored = safeLocalStorageGet(SEPARATOR_STORAGE_KEY);
  return isColumnNameCopySeparator(stored) ? stored : "tab";
}

export function saveColumnNameCopySeparator(separator: ColumnNameCopySeparator) {
  safeLocalStorageSet(SEPARATOR_STORAGE_KEY, separator);
}
