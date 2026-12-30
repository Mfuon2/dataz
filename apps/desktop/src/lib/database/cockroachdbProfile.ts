import type { DriverProfileExtensionDefinition, DriverProfileKeywordContext } from "@/lib/database/driverProfileExtensions";

export const COCKROACHDB_DRIVER_PROFILE = "cockroachdb";

/**
 * In Dataz, CockroachDB is `postgres` + `driver_profile="cockroachdb"`, not a separate
 * `DatabaseType`, so the PostgreSQL dialect's keyword and function tables already apply.
 * This only adds the CRDB-specific parts, layered onto the PG dialect by `driverProfileExtensions`.
 *
 * Keyword source: the reserved / type_func_name / col_name / cockroachdb_extra_reserved
 * categories of the CRDB SQL grammar (`pkg/sql/parser/sql.y`), minus entries already in
 * `COMMON_SQL_KEYWORDS` and `POSTGRES_SQL_KEYWORDS`, and minus pure admin syntax
 * (e.g. `NOVIEWACTIVITY`, `SKIP_MISSING_UDFS`) so rare keywords don't flood completion.
 * Multi-word keywords are space-separated, matching the existing tables.
 */
export const COCKROACHDB_SQL_KEYWORDS = [
  // Types: STRING / BYTES are CRDB aliases for TEXT / BYTEA; VECTOR is the vector column type
  "STRING",
  "BYTES",
  "VECTOR",
  "BOX2D",
  "GEOGRAPHY",
  "GEOMETRY",
  // Time travel
  "AS OF SYSTEM TIME",
  // Multi-region / locality
  "LOCALITY",
  "REGIONAL",
  "REGIONAL BY ROW",
  "REGIONAL BY TABLE",
  "REGIONAL IN",
  "REGION",
  "REGIONS",
  "SURVIVE",
  "FAILURE",
  "GLOBAL",
  // Column families, indexes, computed columns
  "FAMILY",
  "INVERTED",
  "INVERTED INDEX",
  "STORED",
  "STORING",
  "VIRTUAL",
  "VISIBLE",
  "INVISIBLE",
  "HASH",
  "ON UPDATE",
  "WITH ORDINALITY",
  // Table and data management
  "SPLIT",
  "SPLIT AT",
  "UNSPLIT",
  "UNSPLIT AT",
  "EXPERIMENTAL_AUDIT",
  "UPSERT",
  // Backup, changefeeds, operations
  "BACKUP",
  "RESTORE",
  "CHANGEFEED",
  "SCHEDULE",
  "CANCELQUERY",
  "COMPACT",
  "SCRUB",
  "ANALYZE",
  "JOB",
  "JOBS",
  "TENANT",
  "CLUSTER",
  "NODE",
  "RANGE",
  "ZONE",
  "CONFIGURE",
  "CONFIGURE ZONE",
  "RELOCATE",
  "SCATTER",
  "PAUSE",
  "RESUME",
  // Expressions
  "IFERROR",
  "ISERROR",
  "ANNOTATE_TYPE",
  "EXTRACT_DURATION",
  "TREAT",
  "EXPERIMENTAL",
];

/**
 * CRDB-specific built-in functions, from functions-and-operators on docs.cockroachlabs.com.
 * Parameter names are only for completion and signature hints, not syntax validation;
 * functions PG already has come from the PG table and are not repeated here.
 */
export const COCKROACHDB_FUNCTION_SIGNATURES = new Map<string, string[]>([
  // Time and time travel
  ["CLUSTER_LOGICAL_TIMESTAMP", []],
  ["TIMEOFDAY", []],
  ["FOLLOWER_READ_TIMESTAMP", []],
  ["EXPERIMENTAL_FOLLOWER_READ_TIMESTAMP", []],
  ["WITH_MIN_TIMESTAMP", ["min_timestamp", "nearest_only"]],
  ["WITH_MAX_STALENESS", ["max_staleness", "nearest_only"]],
  ["HLC_TO_TIMESTAMP", ["hlc"]],
  ["EXPERIMENTAL_STRFTIME", ["timestamp", "format"]],
  ["EXPERIMENTAL_STRPTIME", ["string", "format"]],
  // Topology and tenants
  ["GATEWAY_REGION", []],
  ["DEFAULT_TO_DATABASE_PRIMARY_REGION", ["region"]],
  // Primary keys and row IDs
  ["UNIQUE_ROWID", []],
  ["UNORDERED_UNIQUE_ROWID", []],
  ["UUID_V4", []],
  ["EXPERIMENTAL_UUID_V4", []],
  ["ULID_TO_UUID", ["val"]],
  ["UUID_TO_ULID", ["val"]],
  ["REHOME_ROW", []],
  // Identifiers and hashing
  ["GEN_RANDOM_ULID", []],
  ["GEN_RANDOM_BYTES", ["count"]],
  ["CRC32C", ["string"]],
  ["CRC32IEEE", ["string"]],
  ["FNV32", ["string"]],
  ["FNV32A", ["string"]],
  ["FNV64", ["string"]],
  ["FNV64A", ["string"]],
  ["SHA1", ["string"]],
  ["SHA256", ["string"]],
  ["SHA512", ["string"]],
  ["DIGEST", ["data", "algorithm"]],
  ["FROM_IP", ["string"]],
  ["FROM_UUID", ["uuid"]],
  ["TO_UUID", ["bytes"]],
  // JSON
  ["JSON_VALID", ["json"]],
  ["JSON_REMOVE_PATH", ["json", "path"]],
  ["JSON_SET", ["json", "path", "value"]],
  ["JSONB_ARRAY_TO_STRING_ARRAY", ["jsonb"]],
  // Parsing
  ["PARSE_DATE", ["string"]],
  ["PARSE_TIME", ["string"]],
  ["PARSE_TIMETZ", ["string"]],
  ["PARSE_TIMESTAMP", ["string"]],
  ["PARSE_INTERVAL", ["string"]],
  ["PARSE_IDENT", ["string"]],
  // Vector distance (CRDB v25.2+)
  ["L1_DISTANCE", ["vector1", "vector2"]],
  ["L2_DISTANCE", ["vector1", "vector2"]],
  ["COSINE_DISTANCE", ["vector1", "vector2"]],
  ["INNER_PRODUCT", ["vector1", "vector2"]],
  ["VECTOR_DIMS", ["vector"]],
  ["VECTOR_NORM", ["vector"]],
  // Networking and distribution
  ["TO_IP", ["val"]],
  ["BROADCAST", ["val"]],
  // Formatting and metadata
  ["PRETTIFY_STATEMENT", ["statement", "line_width", "align_mode", "case_mode"]],
  ["STRFTIME", ["input", "extract_format"]],
  ["STRPTIME", ["input", "format"]],
  ["PG_GET_KEYWORDS", []],
  ["PG_GET_SEQUENCE_DATA", ["sequence_oid"]],
  // Aggregates
  ["COUNT_ROWS", []],
  ["SUM_INT", ["arg1"]],
  ["XOR_AGG", ["arg1"]],
  ["ARRAY_CAT_AGG", ["array"]],
  ["CONCAT_AGG", ["expression"]],
  ["BITMASK_AND", ["bit"]],
  ["BITMASK_OR", ["bit"]],
  ["BITMASK_XOR", ["bit"]],
]);

export function isCockroachDbDriverProfile(driverProfile?: string): boolean {
  return driverProfile?.trim().toLowerCase() === COCKROACHDB_DRIVER_PROFILE;
}

/**
 * Common clauses after `SHOW`. CRDB's SHOW statements cover far more than PostgreSQL's;
 * these only appear as high-priority candidates after `SHOW `, not in the general keyword table.
 */
export const COCKROACHDB_SHOW_CLAUSES = [
  "ALL",
  "CHANGEFEED JOBS",
  "CLUSTER SETTING",
  "COLUMNS",
  "CONSTRAINTS",
  "CREATE",
  "DATABASES",
  "FUNCTIONS",
  "GRANTS",
  "INDEXES",
  "JOBS",
  "LOCKS",
  "PARTITIONS",
  "PROCEDURES",
  "QUERIES",
  "RANGES",
  "REGIONS",
  "ROLES",
  "SCHEDULES",
  "SCHEMAS",
  "SEQUENCES",
  "SESSIONS",
  "STATISTICS",
  "TABLES",
  "TENANTS",
  "TRIGGERS",
  "TYPES",
  "USERS",
  "ZONE CONFIGURATIONS",
];

/**
 * Object types after `SHOW CREATE`. CRDB supports more object types than PostgreSQL;
 * these words are already in the keyword pool, this only boosts their rank after `SHOW CREATE `.
 */
export const COCKROACHDB_SHOW_CREATE_OBJECTS = ["TABLE", "VIEW", "DATABASE", "INDEX", "SCHEMA", "SEQUENCE", "FUNCTION", "TYPE"];

/** CRDB-specific data types; marked "data type" and ranked higher only in DDL column-type positions on CRDB connections. */
export const COCKROACHDB_DATA_TYPES = ["STRING", "BYTES", "VECTOR", "BOX2D"];

function cockroachDbContextKeywords(context: DriverProfileKeywordContext): string[] {
  const trimmedBeforeToken = context.beforeToken.trimEnd();
  const keywords: string[] = [];
  // `AS OF SYSTEM TIME` can only follow FROM; typing `AS O` replaces only `O`,
  // so complete `OF SYSTEM TIME` to avoid inserting `AS` twice.
  if (/\bas$/i.test(trimmedBeforeToken) && /\bfrom\b/i.test(context.beforeToken)) keywords.push("OF SYSTEM TIME");
  // CRDB has far more SHOW clauses than PostgreSQL; offer context-specific clauses after `SHOW `.
  if (/\bshow$/i.test(trimmedBeforeToken)) keywords.push(...COCKROACHDB_SHOW_CLAUSES);
  // After `SHOW CREATE `, prefer object types over statement snippets such as create table.
  if (/\bshow\s+create$/i.test(trimmedBeforeToken)) keywords.push(...COCKROACHDB_SHOW_CREATE_OBJECTS);
  // After `SHOW TABLES/COLUMNS/INDEXES/CONSTRAINTS` only FROM is allowed, so rank it first.
  if (/\bshow\s+(?:tables|columns|indexes|constraints)$/i.test(trimmedBeforeToken)) keywords.push("FROM");
  return keywords;
}

export const COCKROACHDB_DRIVER_PROFILE_EXTENSION: DriverProfileExtensionDefinition = {
  id: COCKROACHDB_DRIVER_PROFILE,
  sqlKeywords: () => COCKROACHDB_SQL_KEYWORDS,
  functionSignatures: () => COCKROACHDB_FUNCTION_SIGNATURES,
  completionContextKeywords: cockroachDbContextKeywords,
  completionDataTypes: () => COCKROACHDB_DATA_TYPES,
  sqlBuiltinTerms: () => Array.from(COCKROACHDB_FUNCTION_SIGNATURES.keys(), (name) => name.toLowerCase()).join(" "),
};
