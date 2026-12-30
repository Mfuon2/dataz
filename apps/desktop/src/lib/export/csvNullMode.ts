/**
 * How NULL is written in CSV exports. Matches Rust `dataz_formats::csv_export`:
 * `marker` writes NULL as `\N` (the convention of MySQL `SELECT ... INTO OUTFILE` and ClickHouse
 * `format_csv_null_representation`) and only empty strings as empty fields, so the two stay distinguishable
 * and aren't turned back into NULL when imported into NOT NULL DEFAULT '' columns; `empty` is the old behaviour: both NULL and empty strings become empty fields.
 */
export const DEFAULT_CSV_NULL_LITERAL = "\\N";

export const CSV_NULL_MODE_MARKER = "marker";
export const CSV_NULL_MODE_EMPTY = "empty";

export type CsvNullMode = typeof CSV_NULL_MODE_MARKER | typeof CSV_NULL_MODE_EMPTY;

export const DEFAULT_CSV_NULL_MODE: CsvNullMode = CSV_NULL_MODE_MARKER;

export function normalizeCsvNullMode(value: unknown): CsvNullMode {
  return value === CSV_NULL_MODE_EMPTY ? CSV_NULL_MODE_EMPTY : DEFAULT_CSV_NULL_MODE;
}

/** NULL literal in the export request; an empty string turns the literal off (old behaviour). */
export function csvNullLiteralForMode(mode: CsvNullMode): string {
  return mode === CSV_NULL_MODE_EMPTY ? "" : DEFAULT_CSV_NULL_LITERAL;
}

/**
 * How NULL is written when exporting query results: always an empty field.
 *
 * The `\N` literal exists because a full-table export and re-import must tell NULL apart from empty strings
 * (see `csvNullLiteralForMode`); query result exports aren't part of that round trip, and writing `\N`
 * only shows users who just want the data a MySQL dump convention that doesn't match tools like Navicat
 * (#16284). Full-table / table data exports still follow the `csvNullMode` setting via
 * `csvNullLiteralForMode`。
 */
export function queryResultCsvNullLiteral(): string {
  return "";
}

/**
 * NULL literal for grid exports (#16284): query results always write empty fields; only table data exports
 * still use `csvNullMode` to decide whether to write `\N`.
 *
 * `context` is an optional `DataGrid` prop that result grids in query tabs don't pass, so
 * `undefined` must be treated as "query results"; only an explicit `table-data` uses the round-trip marker.
 */
export function csvNullLiteralForExportContext(context: "results" | "table-data" | undefined, mode: CsvNullMode): string {
  return context === "table-data" ? csvNullLiteralForMode(mode) : queryResultCsvNullLiteral();
}
