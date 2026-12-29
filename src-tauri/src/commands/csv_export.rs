use std::sync::Arc;

use crate::commands::connection::AppState;
use dataz_core::csv_export::{
    csv_null_literal, default_query_result_csv_null_literal, export_table_data_csv_core,
    format_query_result_csv_with_options, CsvQuoteMode, TableCsvExportOptions,
};
use serde::Deserialize;
use serde_json::Value;
use tauri::State;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryResultCsvExportRequest {
    pub file_path: String,
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
    #[serde(default)]
    pub csv_quote_mode: CsvQuoteMode,
    #[serde(default)]
    pub csv_without_bom: bool,
    /// What NULL is written as in CSV. Defaults to an empty string: query result exports don't take part in an export-then-import round trip,
    /// and writing NULL as an empty field matches tools like Navicat; the `\N` literal is kept only for whole-table exports
    /// (where it tells NULL from empty strings), and callers that want MySQL dump style pass it explicitly.
    #[serde(default = "default_query_result_csv_null_literal")]
    pub null_literal: String,
}

#[tauri::command]
pub async fn export_query_result_csv(request: QueryResultCsvExportRequest) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let csv = format_query_result_csv_with_options(
            &request.columns,
            &request.rows,
            request.csv_quote_mode,
            csv_null_literal(&request.null_literal),
        );
        let content = if request.csv_without_bom { csv } else { format!("\u{FEFF}{csv}") };
        std::fs::write(&request.file_path, content).map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn export_table_data_csv(
    state: State<'_, Arc<AppState>>,
    request: TableCsvExportOptions,
) -> Result<u64, String> {
    export_table_data_csv_core(&state, request).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// #16284: query result exports no longer write NULL as `\N` by default; otherwise regular users would see
    /// the MySQL dump convention instead of the blanks tools like Navicat produce.
    #[test]
    fn query_result_export_defaults_to_an_empty_null_field() {
        let request: QueryResultCsvExportRequest =
            serde_json::from_str(r#"{"filePath":"out.csv","columns":["a"],"rows":[[null]]}"#)
                .expect("request deserializes");
        assert_eq!(request.null_literal, "");
        assert_eq!(csv_null_literal(&request.null_literal), None);
    }

    #[test]
    fn query_result_export_writes_nulls_as_empty_fields() {
        let csv =
            format_query_result_csv_with_options(&["a".to_string()], &[vec![Value::Null]], CsvQuoteMode::All, None);
        assert!(!csv.contains(r"\N"), "unexpected marker in {csv:?}");
        assert_eq!(csv, "\"a\"\n");
    }

    #[test]
    fn query_result_export_still_honours_an_explicit_marker() {
        let csv = format_query_result_csv_with_options(
            &["a".to_string()],
            &[vec![Value::Null]],
            CsvQuoteMode::All,
            csv_null_literal("\\N"),
        );
        assert_eq!(csv, "\"a\"\n\\N");
    }
}
