/**
 * Oracle built-in SQL function signatures (also used by OceanBase Oracle mode, DM, YashanDB, Shentong, Xugu and other Oracle-compatible databases).
 *
 * Notes:
 * - Only common, syntactically stable built-in SQL functions; parameter names follow the official Oracle docs. Used for completion and signature hints only,
 *   not syntax validation. PL/SQL built-in packages (DBMS_*, UTL_*) are out of scope.
 * - Functions also in `COMMON_SQL_FUNCTION_NAMES` (COUNT/SUM/SUBSTR/COALESCE, etc.) may be overridden here;
 *   this table wins on a match (dialect tables are merged last in `activeFunctionSignatures`).
 * - Window functions (ROW_NUMBER/RANK/LAG, etc.) come from `WINDOW_FUNCTIONS` and are not repeated here.
 */
export const ORACLE_FUNCTION_SIGNATURES = new Map<string, string[]>([
  // Null handling / conditional
  ["NVL", ["expr1", "expr2"]],
  ["NVL2", ["expr1", "expr2", "expr3"]],
  ["DECODE", ["expr", "search", "result", "...default"]],
  ["LNNVL", ["condition"]],
  ["NANVL", ["value", "replacement"]],
  ["GREATEST", ["...values"]],
  ["LEAST", ["...values"]],
  ["NULLIF", ["expr1", "expr2"]],
  ["COALESCE", ["expr", "...exprs"]],
  // Type conversion
  ["TO_CHAR", ["value", "format"]],
  ["TO_DATE", ["char", "format"]],
  ["TO_NUMBER", ["expr", "format"]],
  ["TO_TIMESTAMP", ["char", "format"]],
  ["TO_TIMESTAMP_TZ", ["char", "format"]],
  ["TO_NCHAR", ["expr"]],
  ["TO_CLOB", ["char"]],
  ["TO_BLOB", ["raw"]],
  ["TO_DSINTERVAL", ["char"]],
  ["TO_YMINTERVAL", ["char"]],
  ["TO_MULTI_BYTE", ["char"]],
  ["TO_SINGLE_BYTE", ["char"]],
  ["TREAT", ["expr AS type"]],
  ["CAST", ["expr AS type"]],
  ["RAWTOHEX", ["raw"]],
  ["HEXTORAW", ["char"]],
  ["SYS_GUID", []],
  ["EMPTY_CLOB", []],
  ["EMPTY_BLOB", []],
  // Character
  ["SUBSTR", ["string", "position", "length"]],
  ["SUBSTRB", ["string", "position", "length"]],
  ["INSTR", ["string", "substring", "position", "occurrence"]],
  ["INSTRB", ["string", "substring", "position", "occurrence"]],
  ["LENGTH", ["string"]],
  ["LENGTHB", ["string"]],
  ["LPAD", ["expr", "length", "pad"]],
  ["RPAD", ["expr", "length", "pad"]],
  ["TRIM", ["trim_source"]],
  ["LTRIM", ["string", "set"]],
  ["RTRIM", ["string", "set"]],
  ["REPLACE", ["string", "search", "replacement"]],
  ["TRANSLATE", ["expr", "from", "to"]],
  ["UPPER", ["string"]],
  ["LOWER", ["string"]],
  ["INITCAP", ["string"]],
  ["CONCAT", ["string1", "string2"]],
  ["ASCII", ["char"]],
  ["CHR", ["number"]],
  ["SOUNDEX", ["char"]],
  ["NLSSORT", ["char", "nlsparam"]],
  ["UNISTR", ["string"]],
  ["COMPOSE", ["string"]],
  ["DECOMPOSE", ["string"]],
  // Regular expressions
  ["REGEXP_LIKE", ["source", "pattern", "match_param"]],
  ["REGEXP_REPLACE", ["source", "pattern", "replacement", "position", "occurrence", "match_param"]],
  ["REGEXP_SUBSTR", ["source", "pattern", "position", "occurrence", "match_param"]],
  ["REGEXP_INSTR", ["source", "pattern", "position", "occurrence", "return_option", "match_param"]],
  ["REGEXP_COUNT", ["source", "pattern", "position", "match_param"]],
  // Numeric
  ["ABS", ["number"]],
  ["CEIL", ["number"]],
  ["FLOOR", ["number"]],
  ["ROUND", ["number", "decimals"]],
  ["TRUNC", ["number", "decimals"]],
  ["MOD", ["dividend", "divisor"]],
  ["REMAINDER", ["n1", "n2"]],
  ["POWER", ["base", "exponent"]],
  ["SQRT", ["number"]],
  ["EXP", ["number"]],
  ["LN", ["number"]],
  ["LOG", ["base", "number"]],
  ["SIGN", ["number"]],
  ["BITAND", ["expr1", "expr2"]],
  ["WIDTH_BUCKET", ["expr", "min_value", "max_value", "num_buckets"]],
  // Date/time (SYSDATE / SYSTIMESTAMP / CURRENT_DATE / CURRENT_TIMESTAMP / LOCALTIMESTAMP /
  // SESSIONTIMEZONE / DBTIMEZONE / USER / UID come from `buildOracleSystemValueItems` and insert without parentheses; not repeated here)
  ["ADD_MONTHS", ["date", "months"]],
  ["MONTHS_BETWEEN", ["date1", "date2"]],
  ["LAST_DAY", ["date"]],
  ["NEXT_DAY", ["date", "day"]],
  ["NEW_TIME", ["date", "zone1", "zone2"]],
  ["NUMTODSINTERVAL", ["n", "unit"]],
  ["NUMTOYMINTERVAL", ["n", "unit"]],
  ["SYS_EXTRACT_UTC", ["datetime"]],
  ["TZ_OFFSET", ["time_zone"]],
  ["FROM_TZ", ["timestamp", "time_zone"]],
  // Special syntax: arguments are not a plain comma list; apply uses a template (see ORACLE_FUNCTION_APPLY_TEMPLATES)
  ["EXTRACT", ["unit FROM datetime"]],
  ["POSITION", ["substring IN string"]],
  // Aggregate / analytic (window functions: see WINDOW_FUNCTIONS)
  ["LISTAGG", ["expr", "delimiter"]],
  ["MEDIAN", ["expr"]],
  ["STATS_MODE", ["expr"]],
  ["RATIO_TO_REPORT", ["expr"]],
  ["STDDEV", ["expr"]],
  ["VARIANCE", ["expr"]],
  ["CORR", ["expr1", "expr2"]],
  ["COVAR_POP", ["expr1", "expr2"]],
  ["COVAR_SAMP", ["expr1", "expr2"]],
  ["GROUPING", ["expr"]],
  ["GROUPING_ID", ["...exprs"]],
  ["APPROX_COUNT_DISTINCT", ["expr"]],
  // JSON (12c+)
  ["JSON_VALUE", ["json", "path"]],
  ["JSON_QUERY", ["json", "path"]],
  ["JSON_EXISTS", ["json", "path"]],
  ["JSON_OBJECT", ["key", "value", "...pairs"]],
  ["JSON_ARRAY", ["...values"]],
  ["JSON_MERGEPATCH", ["target", "patch"]],
  ["JSON_EQUAL", ["expr1", "expr2"]],
  // XML
  ["XMLAGG", ["xml"]],
  ["EXTRACTVALUE", ["xml", "xpath"]],
  ["XMLELEMENT", ["name", "...content"]],
  ["XMLFOREST", ["...values"]],
  // System information / misc (USER / UID come from the Oracle system value items; not repeated here)
  ["SYS_CONTEXT", ["namespace", "parameter"]],
  ["USERENV", ["parameter"]],
  ["ORA_HASH", ["expr", "max_bucket", "seed"]],
  ["STANDARD_HASH", ["expr", "hash_method"]],
  ["DUMP", ["expr"]],
  ["VSIZE", ["expr"]],
]);

/**
 * Oracle-family functions whose syntax differs from the usual comma-separated arguments.
 * Completion inserts them from a template, e.g. EXTRACT must be written as `EXTRACT(YEAR FROM hiredate)`.
 */
export const ORACLE_FUNCTION_APPLY_TEMPLATES = new Map<string, string>([
  ["EXTRACT", "EXTRACT(${unit} FROM ${datetime})"],
  ["POSITION", "POSITION(${substring} IN ${string})"],
  ["LISTAGG", "LISTAGG(${expr}, ${delimiter}) WITHIN GROUP (ORDER BY ${order_by})"],
]);
