use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fmt;
use std::io::Write;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CsvQuoteMode {
    #[default]
    All,
    Necessary,
    // Combined wire modes keep the existing CSV request and streaming APIs intact.
    AllExcel,
    NecessaryExcel,
}

impl CsvQuoteMode {
    pub fn excel_integer_text(self) -> bool {
        matches!(self, Self::AllExcel | Self::NecessaryExcel)
    }

    pub fn quotes_all(self) -> bool {
        matches!(self, Self::All | Self::AllExcel)
    }
}

/// Maximum length of a single text literal in an Excel formula.
pub const EXCEL_TEXT_LITERAL_LIMIT: usize = 255;

/// Default literal for NULL in CSV (`\N`, the MySQL `SELECT ... INTO OUTFILE` convention).
///
/// Both export and import must use this default: export writes the literal and import turns it back into NULL,
/// while empty strings are always written as `""`, so empty strings and NULL can no longer pass for each other in CSV.
pub const DEFAULT_CSV_NULL_LITERAL: &str = "\\N";

/// Resolves the raw literal from export/import settings into the effective value: an empty string means "no NULL marker",
/// i.e. the legacy behaviour (NULL is written as an empty field, indistinguishable from an empty string).
pub fn csv_null_literal(raw: &str) -> Option<&str> {
    if raw.is_empty() {
        None
    } else {
        Some(raw)
    }
}

/// serde default for the NULL literal in export/import settings: [`DEFAULT_CSV_NULL_LITERAL`] when not set explicitly.
pub fn default_csv_null_literal() -> String {
    DEFAULT_CSV_NULL_LITERAL.to_string()
}

/// serde default for the NULL literal in query result exports: an empty field.
///
/// Query result exports don't take part in an export-then-import round trip, so they don't need the `\N`
/// marker that tells NULL from empty strings; empty fields match other clients and keep `\N` out of ordinary CSV files.
/// `\N` is still the default for whole-table exports ([`default_csv_null_literal`]), where it preserves
/// round trips for `NOT NULL DEFAULT ''` columns.
pub fn default_query_result_csv_null_literal() -> String {
    String::new()
}

/// Excel/Sheets formula injection neutralization (OWASP CSV Injection trigger characters): text starting with `=`, `+`, `-`,
/// `@`, Tab or CR gets a leading `'` on export so values like `=WEBSERVICE(...)` aren't run as formulas by spreadsheet
/// apps (data exfiltration). DataGrip uses the same convention for CSV export.
/// Numeric columns are unaffected (the Number branch doesn't take the text path).
///
/// `@` only triggers when followed by an ASCII token (see [`at_sign_begins_excel_formula`]):
/// `@` followed by non-ASCII text, such as `@冯十二`, has no executable formula surface, and a `'` would only corrupt the content.
///
/// Writing and stripping the prefix must stay a symmetric once-per-cell pair: [`push_formula_guard`] and
/// [`strip_formula_guard`]. The guard must never go into a fragment-level write path such as [`push_csv_escaped_content`]:
/// serde_json's `Display` splits objects/arrays into several fragments written one by one through
/// `CsvEscapedWriter`, and a fragment-level guard would insert `'` in the middle of a JSON cell.
const FORMULA_TRIGGER_BYTES: &[u8] = b"=+-@\t\r";

/// Maximum number of significant decimal digits an Excel numeric cell keeps; beyond that it becomes a float and loses trailing digits.
const EXCEL_SIGNIFICANT_DIGIT_LIMIT: usize = 15;

/// Whether text needs formula neutralization: after skipping leading spaces (the `" =cmd"` leading-whitespace bypass noted by OWASP),
/// a trigger character as the first byte is a match, with two exceptions:
/// - it starts with `-` and the **whole string** is a decimal literal Excel parses losslessly (see
///   [`is_excel_exact_decimal_literal`]）；
/// - it starts with `@` not followed by an ASCII token, so Excel has no expression to evaluate (see
///   [`at_sign_begins_excel_formula`]）。
pub fn needs_formula_guard(value: &str) -> bool {
    let rest = value.trim_start_matches(' ');
    match rest.as_bytes().first() {
        Some(b'-') if is_excel_exact_decimal_literal(&rest[1..]) => false,
        Some(b'@') if !at_sign_begins_excel_formula(&rest[1..]) => false,
        Some(byte) if FORMULA_TRIGGER_BYTES.contains(byte) => true,
        _ => false,
    }
}

/// Whether `@` is followed by an ASCII token: Excel's `@` (an AppleWorks-compatible trigger, the implicit intersection
/// operator in modern Excel) only forms an evaluable expression when bound to an ASCII function name, cell reference, number or operator.
/// `=@WEBSERVICE("https://evil")` really sends a request, and `@SUM(1)` and
/// `@A1` are evaluated too, so these values must stay neutralized.
///
/// Conversely, when `@` is followed directly by non-ASCII text (`@`-prefixed text such as `@冯十二` is common in Oracle)
/// or the string ends after `@`, there is no token to bind to and Excel at most shows `#NAME?`;
/// there is no formula execution surface, and a leading `'` would only corrupt exported files and copied content without protecting anything.
fn at_sign_begins_excel_formula(rest: &str) -> bool {
    rest.as_bytes().first().is_some_and(u8::is_ascii)
}

/// Whether the whole string is a decimal literal Excel keeps exactly: `[+-]? digits [. digits]` (no exponent
/// notation, thousands separators or whitespace) with at most 15 significant digits.
///
/// Drivers send DECIMAL/NUMERIC/BIGINT as text to keep precision (PostgreSQL numeric and
/// MySQL DECIMAL/BIGINT both return strings), so negative values start with the `-` trigger; such
/// whole-string numbers are only ever parsed as numbers by spreadsheets and pose no formula risk, while a `'` corrupts
/// copied content (`-1` becomes `'-1`). Formula injection payloads (`-2+1+cmd|…`) can't be parsed as a whole number
/// and stay neutralized. Values with more than 15 significant digits (large integers like i64::MIN) are not exempt: Excel
/// would turn them into floats and drop trailing digits, so keeping them as text via the guard is the lossless choice.
///
/// Only the `-` sign is exempt: numbers starting with `+` are typically identifiers such as phone numbers (`+86138…`),
/// which Excel would swallow as numbers, dropping the leading plus and trailing precision; the guard keeps them as text.
fn is_excel_exact_decimal_literal(value: &str) -> bool {
    let bytes = value.as_bytes();
    let digits = if matches!(bytes.first(), Some(b'+') | Some(b'-')) { &bytes[1..] } else { bytes };
    let valid_digits = |part: &[u8]| !part.is_empty() && part.iter().all(u8::is_ascii_digit);
    let valid = match digits.iter().position(|&byte| byte == b'.') {
        Some(dot) => valid_digits(&digits[..dot]) && valid_digits(&digits[dot + 1..]),
        None => valid_digits(digits),
    };
    // Count the whole decimal together: fractional zeros are significant once
    // the first nonzero digit has appeared in either part.
    valid
        && digits.iter().filter(|&&byte| byte != b'.').skip_while(|&&byte| byte == b'0').count()
            <= EXCEL_SIGNIFICANT_DIGIT_LIMIT
}

/// Writes the formula neutralization prefix at the start of a cell value; call once per cell:
/// - text matching [`needs_formula_guard`] gets a leading `'`;
/// - text that starts with `'` and still needs neutralization after it (or itself starts with `''`) gets one extra `'`
///   to escape the literal apostrophe, making the stripping in [`strip_formula_guard`] an unambiguous inverse:
///   the user's literal data `'+8613800000000` is exported as `''+86…` and re-imports losslessly.
pub fn push_formula_guard(out: &mut String, value: &str) {
    if value.as_bytes().first() == Some(&b'\'') {
        if value.as_bytes().get(1) == Some(&b'\'') || needs_formula_guard(&value[1..]) {
            out.push('\'');
        }
    } else if needs_formula_guard(value) {
        out.push('\'');
    }
}

/// Inverse of [`push_formula_guard`]: when a cell starts with `'` and what follows meets the neutralization condition (a literal
/// apostrophe escaped as `''`, or a `'<trigger>` / `' <trigger>` guard), one `'` is stripped;
/// otherwise the value is returned unchanged, since a lone `'` is user data.
pub fn strip_formula_guard(value: &str) -> &str {
    let guarded = value.as_bytes().first() == Some(&b'\'')
        && (value.as_bytes().get(1) == Some(&b'\'') || needs_formula_guard(&value[1..]));
    if guarded {
        &value[1..]
    } else {
        value
    }
}

/// CSV-escapes straight into the target buffer: wraps in quotes and doubles inner `"`. Values without `"` are copied whole,
/// with no replace allocation (streaming export calls this for every cell; it is the export hot path).
/// This is a pure escaping primitive without formula neutralization; the guard is cell-level (see [`push_formula_guard`]).
fn push_csv_escaped_content(out: &mut String, value: &str) {
    let mut rest = value;
    while let Some(pos) = rest.find('"') {
        out.push_str(&rest[..=pos]);
        out.push('"');
        rest = &rest[pos + 1..];
    }
    out.push_str(rest);
}

pub fn push_csv_escaped(out: &mut String, value: &str) {
    out.push('"');
    push_csv_escaped_content(out, value);
    out.push('"');
}

fn csv_field_needs_quotes(value: &str) -> bool {
    value.bytes().any(|byte| matches!(byte, b',' | b'"' | b'\n' | b'\r'))
}

pub fn push_csv_field(out: &mut String, value: &str, quote_mode: CsvQuoteMode) {
    if quote_mode.quotes_all() || csv_field_needs_quotes(value) {
        // The guard prefix goes inside the quotes: `"'-total"` is a valid quoted field, `'"-total"'` is not
        out.push('"');
        push_formula_guard(out, value);
        push_csv_escaped_content(out, value);
        out.push('"');
    } else {
        push_formula_guard(out, value);
        out.push_str(value);
    }
}

struct CsvEscapedWriter<'a>(&'a mut String);

impl fmt::Write for CsvEscapedWriter<'_> {
    fn write_str(&mut self, value: &str) -> fmt::Result {
        push_csv_escaped_content(self.0, value);
        Ok(())
    }
}

/// Writes a table-export CSV value straight into an existing buffer; all values, NULL included, keep the paged export's legacy quoted semantics.
pub fn push_csv_text_value(out: &mut String, value: &Value) {
    out.push('"');
    match value {
        Value::Null => {}
        Value::String(value) => {
            push_formula_guard(out, value);
            push_csv_escaped_content(out, value)
        }
        Value::Bool(value) => out.push_str(if *value { "true" } else { "false" }),
        Value::Number(value) => {
            fmt::write(out, format_args!("{value}")).expect("writing a number into a String cannot fail")
        }
        // Arrays and objects may contain quotes; format them through the escaping writer to avoid allocating an intermediate JSON string
        other => fmt::write(&mut CsvEscapedWriter(out), format_args!("{other}"))
            .expect("writing JSON into a String cannot fail"),
    }
    out.push('"');
}

fn push_csv_value_with_quote_mode(
    out: &mut String,
    value: &Value,
    quote_mode: CsvQuoteMode,
    quote_null: bool,
    null_literal: Option<&str>,
) {
    if quote_mode.excel_integer_text() {
        let text = match value {
            Value::String(text) => text.as_str(),
            Value::Number(number) => number.as_str(),
            _ => "",
        };
        // Only generate a constant text formula for ASCII integers. Never interpolate
        // arbitrary input. Excel limits each formula string literal to 255 characters.
        let digits = text.strip_prefix('-').unwrap_or(text);
        if digits.len() >= 12 && text.len() <= EXCEL_TEXT_LITERAL_LIMIT && digits.bytes().all(|b| b.is_ascii_digit()) {
            out.push_str("\"=\"\"");
            out.push_str(text);
            out.push_str("\"\"\"");
            return;
        }
    }
    if value.is_null() {
        // With a NULL literal configured, NULL is written as that literal; empty strings are still written as `""`.
        // The two no longer pass for each other, so export→import round trips losslessly.
        //
        // The literal must be written bare whenever possible: PostgreSQL's COPY ... FORMAT csv never treats a quoted value as NULL
        // (`"\N"` is an ordinary string, and integer columns fail outright), and ClickHouse's CSV reader even fails to parse
        // `\N` inside quotes; only a bare `\N` is the NULL that both of them and MySQL recognize. The literal is quoted only when it
        // contains a delimiter/quote/newline (in which case it is no longer a standard NULL marker anyway).
        if let Some(literal) = null_literal {
            push_csv_field(out, literal, CsvQuoteMode::Necessary);
            return;
        }
    }
    if quote_mode.quotes_all() {
        if value.is_null() && !quote_null {
            return;
        }
        push_csv_text_value(out, value);
        return;
    }

    match value {
        Value::Null => {}
        Value::String(value) => push_csv_field(out, value, quote_mode),
        Value::Bool(value) => out.push_str(if *value { "true" } else { "false" }),
        Value::Number(value) => {
            fmt::write(out, format_args!("{value}")).expect("writing a number into a String cannot fail")
        }
        other => push_csv_field(out, &other.to_string(), quote_mode),
    }
}

/// TSV-escapes straight into the buffer: quotes only when special characters are present (same semantics as the old escape_tsv); the guard prefix goes inside the quotes.
fn push_tsv_escaped(out: &mut String, value: &str) {
    if value.contains('\t') || value.contains('\n') || value.contains('\r') || value.contains('"') {
        out.push('"');
        push_formula_guard(out, value);
        push_csv_escaped_content(out, value);
        out.push('"');
    } else {
        push_formula_guard(out, value);
        out.push_str(value);
    }
}

fn push_tsv_value(out: &mut String, value: &Value, null_literal: Option<&str>) {
    if value.is_null() {
        // Same as CSV: NULL is written as the literal and empty strings as empty fields, so export→import round trips losslessly.
        if let Some(literal) = null_literal {
            push_tsv_escaped(out, literal);
            return;
        }
    }
    match value {
        Value::Null => {}
        Value::String(v) => push_tsv_escaped(out, v),
        Value::Bool(v) => out.push_str(if *v { "true" } else { "false" }),
        Value::Number(value) => {
            fmt::write(out, format_args!("{value}")).expect("writing a number into a String cannot fail")
        }
        other => push_tsv_escaped(out, &other.to_string()),
    }
}

pub fn push_tsv_row(out: &mut String, row: &[Value], null_literal: Option<&str>) {
    for (cell_index, cell) in row.iter().enumerate() {
        if cell_index > 0 {
            out.push('\t');
        }
        push_tsv_value(out, cell, null_literal);
    }
}

/// Rough preallocation estimate: sums the actual cell count of every row (no equal-width assumption), uses saturating arithmetic against overflow,
/// and is capped: the estimate is only a performance hint and must never blow up into a huge allocation on pathological input
const ROWS_CAPACITY_ESTIMATE_MAX: usize = 16 * 1024 * 1024;

pub fn estimated_rows_capacity(rows: &[Vec<Value>]) -> usize {
    let cells: usize = rows.iter().map(Vec::len).fold(0usize, usize::saturating_add);
    cells.saturating_mul(12).min(ROWS_CAPACITY_ESTIMATE_MAX)
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn escape_csv(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    push_csv_escaped(&mut out, value);
    out
}

fn escape_csv_with_quote_mode(value: &str, quote_mode: CsvQuoteMode) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    push_csv_field(&mut out, value, quote_mode);
    out
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn escape_tsv(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    push_tsv_escaped(&mut out, value);
    out
}

fn push_tsv_rows(out: &mut String, rows: &[Vec<Value>], null_literal: Option<&str>) {
    for (row_index, row) in rows.iter().enumerate() {
        if row_index > 0 {
            out.push('\n');
        }
        push_tsv_row(out, row, null_literal);
    }
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn format_tsv_rows(rows: &[Vec<Value>]) -> String {
    let mut out = String::with_capacity(estimated_rows_capacity(rows));
    push_tsv_rows(&mut out, rows, None);
    out
}

pub fn format_tsv(columns: &[String], rows: &[Vec<Value>]) -> String {
    let mut out = String::with_capacity(
        estimated_rows_capacity(rows).saturating_add(columns.len().saturating_mul(12)).min(ROWS_CAPACITY_ESTIMATE_MAX),
    );
    for (index, column) in columns.iter().enumerate() {
        if index > 0 {
            out.push('\t');
        }
        push_tsv_escaped(&mut out, column);
    }
    out.push('\n');
    push_tsv_rows(&mut out, rows, None);
    out
}

/// Format query-result rows as CSV text without a header row. Database NULLs
/// use the same empty-cell representation as table-data exports. Used by the
/// streaming query-result export for batches after the first.
pub fn push_query_result_csv_row(out: &mut String, row: &[Value]) {
    push_query_result_csv_row_with_quote_mode(out, row, CsvQuoteMode::All);
}

pub fn push_query_result_csv_row_with_quote_mode(out: &mut String, row: &[Value], quote_mode: CsvQuoteMode) {
    push_query_result_csv_row_with_options(out, row, quote_mode, None);
}

/// Same as [`push_query_result_csv_row_with_quote_mode`], but allows writing NULL as a given literal.
pub fn push_query_result_csv_row_with_options(
    out: &mut String,
    row: &[Value],
    quote_mode: CsvQuoteMode,
    null_literal: Option<&str>,
) {
    for (cell_index, cell) in row.iter().enumerate() {
        if cell_index > 0 {
            out.push(',');
        }
        push_csv_value_with_quote_mode(out, cell, quote_mode, false, null_literal);
    }
}

pub fn push_table_csv_row(out: &mut String, row: &[Value]) {
    push_table_csv_row_with_quote_mode(out, row, CsvQuoteMode::All);
}

pub fn push_table_csv_row_with_quote_mode(out: &mut String, row: &[Value], quote_mode: CsvQuoteMode) {
    push_table_csv_row_with_options(out, row, quote_mode, None);
}

/// Same as [`push_table_csv_row_with_quote_mode`], but allows writing NULL as a given literal.
pub fn push_table_csv_row_with_options(
    out: &mut String,
    row: &[Value],
    quote_mode: CsvQuoteMode,
    null_literal: Option<&str>,
) {
    for (cell_index, cell) in row.iter().enumerate() {
        if cell_index > 0 {
            out.push(',');
        }
        push_csv_value_with_quote_mode(out, cell, quote_mode, true, null_literal);
    }
}

fn push_query_result_csv_rows(out: &mut String, rows: &[Vec<Value>]) {
    for (row_index, row) in rows.iter().enumerate() {
        if row_index > 0 {
            out.push('\n');
        }
        push_query_result_csv_row(out, row);
    }
}

pub fn format_query_result_csv_rows(rows: &[Vec<Value>]) -> String {
    let mut out = String::with_capacity(estimated_rows_capacity(rows));
    push_query_result_csv_rows(&mut out, rows);
    out
}

fn format_csv_with_value_formatter(columns: &[String], rows: &[Vec<Value>]) -> String {
    let mut out = String::with_capacity(
        estimated_rows_capacity(rows).saturating_add(columns.len().saturating_mul(12)).min(ROWS_CAPACITY_ESTIMATE_MAX),
    );
    for (index, column) in columns.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        push_csv_field(&mut out, column, CsvQuoteMode::All);
    }
    out.push('\n');
    push_query_result_csv_rows(&mut out, rows);
    out
}

pub fn format_csv(columns: &[String], rows: &[Vec<Value>]) -> String {
    format_csv_with_value_formatter(columns, rows)
}

pub fn format_csv_with_quote_mode(columns: &[String], rows: &[Vec<Value>], quote_mode: CsvQuoteMode) -> String {
    format_csv_with_options(columns, rows, quote_mode, None)
}

/// Same as [`format_csv_with_quote_mode`], but allows writing NULL as a given literal.
///
/// The first batch of a table data export goes through here and later batches through [`push_table_csv_row_with_options`]:
/// both must receive the same literal, or NULL would be inconsistent within one file.
pub fn format_csv_with_options(
    columns: &[String],
    rows: &[Vec<Value>],
    quote_mode: CsvQuoteMode,
    null_literal: Option<&str>,
) -> String {
    let mut out = String::with_capacity(
        estimated_rows_capacity(rows).saturating_add(columns.len().saturating_mul(12)).min(ROWS_CAPACITY_ESTIMATE_MAX),
    );
    for (index, column) in columns.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        push_csv_field(&mut out, column, quote_mode);
    }
    out.push('\n');
    for (row_index, row) in rows.iter().enumerate() {
        if row_index > 0 {
            out.push('\n');
        }
        push_query_result_csv_row_with_options(&mut out, row, quote_mode, null_literal);
    }
    out
}

pub fn format_query_result_csv(columns: &[String], rows: &[Vec<Value>]) -> String {
    format_csv(columns, rows)
}

pub fn format_query_result_csv_with_quote_mode(
    columns: &[String],
    rows: &[Vec<Value>],
    quote_mode: CsvQuoteMode,
) -> String {
    format_csv_with_options(columns, rows, quote_mode, None)
}

/// Same as [`format_query_result_csv_with_quote_mode`], but allows writing NULL as a given literal.
pub fn format_query_result_csv_with_options(
    columns: &[String],
    rows: &[Vec<Value>],
    quote_mode: CsvQuoteMode,
    null_literal: Option<&str>,
) -> String {
    format_csv_with_options(columns, rows, quote_mode, null_literal)
}

pub fn write_csv_text_row(
    writer: &mut impl Write,
    values: impl IntoIterator<Item = String>,
    quote_mode: CsvQuoteMode,
) -> Result<(), String> {
    let mut first = true;
    for value in values {
        if !first {
            writer.write_all(b",").map_err(|err| err.to_string())?;
        }
        first = false;
        writer.write_all(escape_csv_with_quote_mode(&value, quote_mode).as_bytes()).map_err(|err| err.to_string())?;
    }
    Ok(())
}

pub fn write_csv_value_row(
    writer: &mut impl Write,
    values: impl IntoIterator<Item = Value>,
    quote_mode: CsvQuoteMode,
) -> Result<(), String> {
    write_csv_value_row_with_options(writer, values, quote_mode, None)
}

/// Same as [`write_csv_value_row`], but allows writing NULL as a given literal.
pub fn write_csv_value_row_with_options(
    writer: &mut impl Write,
    values: impl IntoIterator<Item = Value>,
    quote_mode: CsvQuoteMode,
    null_literal: Option<&str>,
) -> Result<(), String> {
    let mut first = true;
    let mut formatted = String::new();
    for value in values {
        if !first {
            writer.write_all(b",").map_err(|err| err.to_string())?;
        }
        first = false;
        formatted.clear();
        push_csv_value_with_quote_mode(&mut formatted, &value, quote_mode, false, null_literal);
        writer.write_all(formatted.as_bytes()).map_err(|err| err.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        format_csv, format_csv_with_options, format_csv_with_quote_mode, format_query_result_csv,
        format_query_result_csv_rows, format_tsv, CsvQuoteMode, DEFAULT_CSV_NULL_LITERAL,
    };
    use serde_json::json;

    #[test]
    fn excel_integer_mode_is_opt_in_and_matches_streaming_output() {
        let row = vec![json!(1234567890123456789_i64), json!("001234567890"), json!("-123456789012"), Value::Null];
        let columns = vec!["123456789012".to_string(), "code".into(), "negative".into(), "missing".into()];
        for (wire, header) in [
            ("allExcel", r#""123456789012","code","negative","missing""#),
            ("necessaryExcel", "123456789012,code,negative,missing"),
        ] {
            let mode: CsvQuoteMode = serde_json::from_value(json!(wire)).unwrap();
            let expected = r#""=""1234567890123456789""","=""001234567890""","=""-123456789012""",\N"#;
            let mut streamed = String::new();
            super::push_table_csv_row_with_options(&mut streamed, &row, mode, Some("\\N"));
            assert_eq!(streamed, expected);
            assert_eq!(
                format_csv_with_options(&columns, std::slice::from_ref(&row), mode, Some("\\N")),
                format!("{header}\n{expected}")
            );
        }
        assert_eq!(format_csv(&["id".into()], &[vec![row[0].clone()]]), "\"id\"\n\"1234567890123456789\"");
    }

    #[test]
    fn excel_mode_never_interpolates_arbitrary_text_into_formulas() {
        for text in [
            "12345678901",
            "123456789012.0",
            "123456789012e3",
            "123456789012\"&1",
            "=123456789012",
            "-123456789012+1",
            "123456789012\n",
            &"1".repeat(256),
        ] {
            let rows = [vec![json!(text)]];
            assert_eq!(
                format_csv_with_quote_mode(&["id".into()], &rows, CsvQuoteMode::AllExcel),
                format_csv(&["id".into()], &rows)
            );
        }
    }

    #[test]
    fn formats_csv_with_header_and_escaped_values() {
        let out = format_csv(&["id".to_string(), "name".to_string()], &[vec![json!(1), json!("Ada \"Lovelace\"")]]);
        assert_eq!(out, "\"id\",\"name\"\n\"1\",\"Ada \"\"Lovelace\"\"\"");
    }

    #[test]
    fn formats_null_as_empty_cell() {
        let out = format_csv(&["id".to_string(), "note".to_string()], &[vec![json!(1), Value::Null]]);
        assert_eq!(out, "\"id\",\"note\"\n\"1\",");
    }

    #[test]
    fn formats_query_result_null_as_empty_cell() {
        let out = format_query_result_csv(&["id".to_string(), "note".to_string()], &[vec![json!(1), Value::Null]]);
        assert_eq!(out, "\"id\",\"note\"\n\"1\",");
    }

    #[test]
    fn necessary_quote_mode_only_quotes_csv_special_characters() {
        let out = format_csv_with_quote_mode(
            &["id".to_string(), "district,name".to_string(), "note".to_string()],
            &[
                vec![json!(2085252644_u64), json!("延庆县"), json!("plain")],
                vec![json!(2085252645_u64), json!("门头沟区"), json!("line 1\n\"line 2\"")],
            ],
            CsvQuoteMode::Necessary,
        );
        assert_eq!(
            out,
            "id,\"district,name\",note\n2085252644,延庆县,plain\n2085252645,门头沟区,\"line 1\n\"\"line 2\"\"\""
        );
    }

    #[test]
    fn csv_quote_mode_defaults_to_all_for_backward_compatibility() {
        assert_eq!(CsvQuoteMode::default(), CsvQuoteMode::All);
    }

    #[test]
    fn formats_streamed_query_result_null_as_empty_cell_and_preserves_literal_null() {
        let out = format_query_result_csv_rows(&[vec![Value::Null, json!("NULL"), json!("")]]);
        assert_eq!(out, ",\"NULL\",\"\"");
    }

    #[test]
    fn formats_tsv_with_empty_null_and_escaped_special_values() {
        let out = format_tsv(
            &["id".to_string(), "note".to_string()],
            &[vec![json!(1), Value::Null], vec![json!(2), json!("line1\n\"line2\"")]],
        );
        assert_eq!(out, "id\tnote\n1\t\n2\t\"line1\n\"\"line2\"\"\"");
    }

    #[test]
    fn capacity_estimate_sums_actual_cells_across_ragged_rows() {
        // Ragged rows are summed by their actual cell count, not inflated by the first row's width
        let wide_first = vec![vec![serde_json::Value::Null; 1000], vec![], vec![serde_json::Value::Null]];
        assert_eq!(super::estimated_rows_capacity(&wide_first), 1001 * 12);
        assert!(super::estimated_rows_capacity(&[]) == 0);
    }

    #[test]
    fn escape_tsv_matches_reference_semantics() {
        // TSV quotes only when \t/\n/\r/quotes are present; commas don't trigger it
        for input in ["", "plain", "with,comma", "tab\there", "line\nbreak", "cr\rhere", "quo\"te", "\t\"mix\""] {
            // The formula neutralization prefix is orthogonal to escaping: the guard comes from the shared primitive and is added whether or not the value is quoted
            let mut guard = String::new();
            super::push_formula_guard(&mut guard, input);
            let expected =
                if input.contains('\t') || input.contains('\n') || input.contains('\r') || input.contains('"') {
                    format!("\"{guard}{}\"", input.replace('"', "\"\""))
                } else {
                    format!("{guard}{input}")
                };
            assert_eq!(super::escape_tsv(input), expected, "input: {input:?}");
        }
    }

    #[test]
    fn push_csv_escaped_matches_replace_reference() {
        // The direct-write implementation must be byte-for-byte identical to the old replace version (including quotes at the start/end/in runs)
        for input in ["", "plain", "\"", "\"\"", "a\"b", "\"start", "end\"", "mid\"\"dle", "逗,号\n换行"] {
            let expected = format!("\"{}\"", input.replace('"', "\"\""));
            assert_eq!(super::escape_csv(input), expected, "input: {input:?}");
        }
    }

    #[test]
    fn push_csv_text_value_preserves_paginated_export_semantics() {
        let cases = [
            (serde_json::Value::Null, "\"\""),
            (serde_json::json!(true), "\"true\""),
            (serde_json::json!(42.5), "\"42.5\""),
            (serde_json::json!("a\"b"), "\"a\"\"b\""),
            (serde_json::json!({"key": "value"}), "\"{\"\"key\"\":\"\"value\"\"}\""),
        ];

        for (value, expected) in cases {
            let mut out = String::from("prefix,");
            super::push_csv_text_value(&mut out, &value);
            assert_eq!(out, format!("prefix,{expected}"));
        }
    }

    #[test]
    fn default_null_literal_is_the_mysql_outfile_convention() {
        assert_eq!(DEFAULT_CSV_NULL_LITERAL, "\\N");
        // An empty string means "no NULL marker", i.e. the legacy behaviour
        assert_eq!(super::csv_null_literal(""), None);
        assert_eq!(super::csv_null_literal(DEFAULT_CSV_NULL_LITERAL), Some("\\N"));
    }

    #[test]
    fn tsv_null_literal_separates_null_from_an_empty_string() {
        let row = vec![Value::Null, json!("")];

        // No literal configured (legacy behaviour): NULL and empty strings are both written as empty fields and can't be told apart in the file
        let mut out = String::new();
        super::push_tsv_row(&mut out, &row, None);
        assert_eq!(out, "\t");

        // With a literal configured: NULL is written as the literal, empty strings are still empty fields
        let mut out = String::new();
        super::push_tsv_row(&mut out, &row, Some(DEFAULT_CSV_NULL_LITERAL));
        assert_eq!(out, "\\N\t");
    }

    #[test]
    fn null_literal_stops_null_from_impersonating_an_empty_string() {
        let columns = vec!["a".to_string(), "b".to_string()];
        let row = vec![Value::Null, json!("")];

        // No literal configured (legacy behaviour): NULL is a bare empty field and empty strings are `""`;
        // that looks distinguishable in the file, but the importer gets no quoting information, so both end up as NULL
        assert_eq!(
            format_csv_with_options(&columns, std::slice::from_ref(&row), CsvQuoteMode::All, None),
            "\"a\",\"b\"\n,\"\""
        );

        // With a literal configured: NULL is the bare literal and empty strings are `""`; even with quote mode = All the literal
        // is not quoted, or PostgreSQL/ClickHouse CSV readers wouldn't recognize it as NULL
        assert_eq!(
            format_csv_with_options(
                &columns,
                std::slice::from_ref(&row),
                CsvQuoteMode::All,
                Some(DEFAULT_CSV_NULL_LITERAL)
            ),
            "\"a\",\"b\"\n\\N,\"\""
        );
        // Necessary mode: empty strings are written bare as empty fields, but NULL has its own literal, so they stay distinguishable
        assert_eq!(
            format_csv_with_options(
                &columns,
                std::slice::from_ref(&row),
                CsvQuoteMode::Necessary,
                Some(DEFAULT_CSV_NULL_LITERAL)
            ),
            "a,b\n\\N,"
        );
    }

    #[test]
    fn null_literal_is_quoted_only_when_it_needs_quoting() {
        let columns = vec!["a".to_string()];
        let row = vec![Value::Null];

        // The standard literal is written bare (the NULL spelling recognized by PostgreSQL/ClickHouse/MySQL alike)
        assert_eq!(
            format_csv_with_options(&columns, std::slice::from_ref(&row), CsvQuoteMode::All, Some("\\N")),
            "\"a\"\n\\N"
        );
        // A custom literal containing the delimiter can't be written bare and falls back to an ordinary quoted field
        assert_eq!(
            format_csv_with_options(&columns, std::slice::from_ref(&row), CsvQuoteMode::All, Some("a,b")),
            "\"a\"\n\"a,b\""
        );
    }

    #[test]
    fn null_literal_applies_to_streaming_row_writers_too() {
        let row = vec![Value::Null, json!("NULL"), json!("")];

        let mut table = String::new();
        super::push_table_csv_row_with_options(&mut table, &row, CsvQuoteMode::All, Some(DEFAULT_CSV_NULL_LITERAL));
        assert_eq!(table, "\\N,\"NULL\",\"\"");

        let mut query = String::new();
        super::push_query_result_csv_row_with_options(
            &mut query,
            &row,
            CsvQuoteMode::All,
            Some(DEFAULT_CSV_NULL_LITERAL),
        );
        assert_eq!(query, "\\N,\"NULL\",\"\"");

        let mut written = Vec::new();
        super::write_csv_value_row_with_options(&mut written, row, CsvQuoteMode::All, Some(DEFAULT_CSV_NULL_LITERAL))
            .unwrap();
        assert_eq!(String::from_utf8(written).unwrap(), "\\N,\"NULL\",\"\"");
    }

    #[test]
    fn reusable_row_buffers_match_batch_formatters() {
        let row = vec![Value::Null, json!("NULL"), json!("line\n\"two\""), json!(42)];

        let mut csv = String::new();
        super::push_query_result_csv_row(&mut csv, &row);
        assert_eq!(csv, super::format_query_result_csv_rows(std::slice::from_ref(&row)));

        let mut table_csv = String::new();
        super::push_table_csv_row(&mut table_csv, &row);
        assert_eq!(table_csv, "\"\",\"NULL\",\"line\n\"\"two\"\"\",\"42\"");

        let mut tsv = String::new();
        super::push_tsv_row(&mut tsv, &row, None);
        assert_eq!(tsv, super::format_tsv_rows(&[row]));
    }

    #[test]
    fn formula_like_text_cells_are_neutralized() {
        let out = format_csv(
            &["cmd".to_string()],
            &[
                vec![json!("=WEBSERVICE(\"https://evil\")")],
                vec![json!("+2")],
                vec![json!("-3")],
                vec![json!("@x")],
                vec![json!("\tlead")],
                vec![json!("safe")],
                vec![json!(-4)],
            ],
        );
        // `-3` is a whole-string decimal literal (the text form drivers use for DECIMAL/BIGINT), exempt from neutralization
        assert_eq!(
            out,
            "\"cmd\"\n\"'=WEBSERVICE(\"\"https://evil\"\")\"\n\"'+2\"\n\"-3\"\n\"'@x\"\n\"'\tlead\"\n\"safe\"\n\"-4\""
        );
    }

    #[test]
    fn at_sign_before_non_ascii_text_keeps_its_plain_form() {
        // Regression: `@` followed by non-ASCII text (such as `@冯十二` in Oracle) used to be treated as a formula trigger
        // and written as `'@冯十二`. With no ASCII token after `@`, Excel has no expression to evaluate;
        // forms where `@` is followed by an ASCII token (function call, reference, number) are still a formula surface and stay guarded.
        let out = format_csv(
            &["v".to_string()],
            &[
                vec![json!("@冯十二")],
                vec![json!("@张三@李四")],
                vec![json!("@")],
                vec![json!("@🐴")],
                vec![json!("@ 冯十二")],
                vec![json!("@WEBSERVICE(\"https://evil\")")],
                vec![json!("@SUM(1)")],
                vec![json!("@A1")],
            ],
        );
        assert_eq!(
            out,
            concat!(
                "\"v\"\n",
                "\"@冯十二\"\n",
                "\"@张三@李四\"\n",
                "\"@\"\n",
                "\"@🐴\"\n",
                // `@` followed by an ASCII space is still treated as a trigger (conservative)
                "\"'@ 冯十二\"\n",
                "\"'@WEBSERVICE(\"\"https://evil\"\")\"\n",
                "\"'@SUM(1)\"\n",
                "\"'@A1\""
            )
        );
    }

    #[test]
    fn negative_decimal_text_cells_keep_their_plain_numeric_form() {
        // Regression: negative DECIMAL/NUMERIC/BIGINT values arrive as text (PG numeric and MySQL DECIMAL
        // both return strings) and used to be written as `'-1` because of the `-` trigger, corrupting copied/exported content.
        // Whole-string numeric literals are exempt; more than 15 significant digits, the `+` form and injection payloads stay guarded.
        let out = format_csv(
            &["v".to_string()],
            &[
                vec![json!("-1")],
                vec![json!("-123.45")],
                vec![json!("-0.000000000000001")],
                vec![json!(" -1")],
                vec![json!("-9223372036854775808")],
                vec![json!("+8613800000000")],
                vec![json!("-2+1+cmd|'x'")],
                vec![json!("-cmd")],
            ],
        );
        assert_eq!(
            out,
            concat!(
                "\"v\"\n",
                "\"-1\"\n",
                "\"-123.45\"\n",
                "\"-0.000000000000001\"\n",
                "\" -1\"\n",
                // 19 significant digits exceed Excel's 15-digit precision, so it is guarded as text to keep trailing digits
                "\"'-9223372036854775808\"\n",
                // The `+` form is identifier text such as phone numbers; the guard keeps it as text
                "\"'+8613800000000\"\n",
                "\"'-2+1+cmd|'x'\"\n",
                "\"'-cmd\""
            )
        );
    }

    #[test]
    fn negative_decimal_precision_counts_digits_across_the_decimal_point() {
        for (value, guarded) in [
            ("-123456789012345.6", true),
            ("-12345678.12345678", true),
            ("-12345678.01234567", true),
            ("-12345678.1234567", false),
            ("-00012345678.1234567", false),
            ("-0.000000000000000123456789012345", false),
            ("-0.0000000000000001234567890123456", true),
            ("-0.00000000000000000000", false),
        ] {
            let expected = format!("{}{value}", if guarded { "'" } else { "" });
            let rows = [vec![json!(value)]];
            assert_eq!(format_csv(&["v".to_string()], &rows), format!("\"v\"\n\"{expected}\""), "CSV: {value}");
            assert_eq!(format_tsv(&["v".to_string()], &rows), format!("v\n{expected}"), "TSV: {value}");
            assert_eq!(super::strip_formula_guard(&expected), value);
        }
    }

    #[test]
    fn formula_guard_covers_necessary_mode_raw_cells_and_tsv() {
        let out = format_csv_with_quote_mode(
            &["v".to_string()],
            &[vec![json!("=sum")], vec![json!("x=y")]],
            CsvQuoteMode::Necessary,
        );
        assert_eq!(out, "v\n'=sum\nx=y");
        let tsv = format_tsv(&["v".to_string()], &[vec![json!("=sum")], vec![json!("plain")]]);
        assert_eq!(tsv, "v\n'=sum\nplain");
    }

    #[test]
    fn formula_guard_covers_headers() {
        let out = format_csv(&["-total".to_string()], &[vec![json!(1)]]);
        assert_eq!(out, "\"'-total\"\n\"1\"");
    }

    #[test]
    fn json_cells_are_exported_verbatim_and_strings_still_guarded() {
        // Regression: the guard used to sit on the fragment-level write path (push_csv_escaped_content), which is also
        // the fmt::Write sink for serde_json's Display; objects/arrays are split into fragments written one by one,
        // so the guard fired mid-cell, writing {"n": -5} as {"n":'-5} and [1, -2] as [1,'-2]
        // and breaking the exported JSON. The guard is now cell-level, and JSON cells are written byte for byte.
        let out = format_csv(
            &["v".to_string()],
            &[
                vec![json!({"n": -5})],
                vec![json!([1, -2])],
                vec![json!(["-5"])],
                vec![json!({"formula": "=1+1"})],
                vec![json!("-5")],
            ],
        );
        assert_eq!(
            out,
            concat!(
                "\"v\"\n",
                "\"{\"\"n\"\":-5}\"\n",
                "\"[1,-2]\"\n",
                "\"[\"\"-5\"\"]\"\n",
                "\"{\"\"formula\"\":\"\"=1+1\"\"}\"\n",
                "\"-5\""
            )
        );
    }

    #[test]
    fn formula_guard_escapes_literal_leading_apostrophe_for_symmetric_round_trip() {
        // A literal leading apostrophe ('+86 is a common way to store phone numbers in spreadsheets) is doubled to '' on export,
        // making stripping on import an unambiguous inverse; leading spaces followed by a trigger (the OWASP " =cmd"
        // bypass) are neutralized too; a lone ' or ' followed by an ordinary character is user data and left alone.
        let out = format_csv(
            &["v".to_string()],
            &[
                vec![json!("'+8613800000000")],
                vec![json!("''-already-doubled")],
                vec![json!("'plain")],
                vec![json!(" =cmd")],
                vec![json!("  -note")],
                vec![json!("' =spaced")],
            ],
        );
        assert_eq!(
            out,
            concat!(
                "\"v\"\n",
                "\"''+8613800000000\"\n",
                "\"'''-already-doubled\"\n",
                "\"'plain\"\n",
                "\"' =cmd\"\n",
                "\"'  -note\"\n",
                "\"'' =spaced\""
            )
        );
    }

    #[test]
    fn formula_guard_strip_is_the_exact_inverse_of_push() {
        // strip after guard must restore the original value, covering triggers, leading spaces, apostrophe escaping and
        // the empty string; cells that don't start with an apostrophe always come back unchanged from strip.
        for value in [
            "=cmd",
            " =cmd",
            "  -x",
            "+2",
            "-3",
            "@a",
            "\tx",
            "\rx",
            "'+86",
            "''-e",
            "' =spaced",
            "'",
            "''",
            "'''",
            "'plain",
            "plain",
            "",
        ] {
            let mut guarded = String::new();
            super::push_formula_guard(&mut guarded, value);
            let cell = format!("{guarded}{value}");
            assert_eq!(super::strip_formula_guard(&cell), value, "value: {value:?}");
        }
        assert_eq!(super::strip_formula_guard("plain"), "plain");
        assert_eq!(super::strip_formula_guard("'"), "'");
    }

    use serde_json::Value;
}
