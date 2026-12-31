import { POSTGRES_FUNCTION_SIGNATURES } from "./postgres";

/**
 * DuckDB built-in function signatures. DuckDB deliberately follows PostgreSQL syntax, so the PG table is the baseline,
 * with DuckDB-specific list/struct/date functions layered on top (this table wins for duplicate names).
 */
export const DUCKDB_FUNCTION_SIGNATURES = new Map<string, string[]>([
  ...POSTGRES_FUNCTION_SIGNATURES,
  // Date/time
  ["STRFTIME", ["date", "format"]],
  ["STRPTIME", ["text", "format"]],
  ["DATE_DIFF", ["part", "startdate", "enddate"]],
  ["DATEDIFF", ["part", "startdate", "enddate"]],
  ["DATE_ADD", ["date", "interval"]],
  ["DATE_SUB", ["date", "interval"]],
  ["EPOCH", ["timestamp"]],
  ["EPOCH_MS", ["milliseconds"]],
  ["TODAY", []],
  // List / struct / map
  ["LIST_VALUE", ["...values"]],
  ["LIST_EXTRACT", ["list", "index"]],
  ["LIST_TRANSFORM", ["list", "lambda"]],
  ["LIST_FILTER", ["list", "lambda"]],
  ["LIST_SORT", ["list"]],
  ["LIST_REVERSE", ["list"]],
  ["LIST_CONTAINS", ["list", "element"]],
  ["LIST_POSITION", ["list", "element"]],
  ["ARRAY_LENGTH", ["list"]],
  ["LEN", ["string"]],
  ["RANGE", ["start", "stop", "step"]],
  ["STRUCT_PACK", ["...name_value_pairs"]],
  ["MAP_KEYS", ["map"]],
  ["MAP_VALUES", ["map"]],
  ["MAP_EXTRACT", ["map", "key"]],
  ["STRING_SPLIT", ["string", "separator"]],
  ["STRING_SPLIT_REGEX", ["string", "regex"]],
  // String
  ["REGEXP_EXTRACT", ["string", "pattern", "group"]],
  ["REGEXP_EXTRACT_ALL", ["string", "pattern", "group"]],
  ["REGEXP_FULL_MATCH", ["string", "pattern", "options"]],
  ["PREFIX", ["string", "search_string"]],
  ["SUFFIX", ["string", "search_string"]],
  ["CONTAINS", ["string", "search_string"]],
  ["LEVENSHTEIN", ["string1", "string2"]],
  ["JACCARD", ["string1", "string2"]],
  // Aggregate
  ["ARG_MAX", ["arg", "val"]],
  ["ARG_MIN", ["arg", "val"]],
  ["ARBITRARY", ["expr"]],
  ["FIRST", ["expr"]],
  ["LAST", ["expr"]],
  ["HISTOGRAM", ["expr"]],
  ["MODE", ["expr"]],
  ["MEDIAN", ["expr"]],
  ["QUANTILE_CONT", ["expr", "pos"]],
  ["QUANTILE_DISC", ["expr", "pos"]],
  ["APPROX_COUNT_DISTINCT", ["expr"]],
  // System information
  ["CURRENT_SETTING", ["setting"]],
  ["CURRENT_DATABASE", []],
  ["CURRENT_SCHEMA", []],
]);
