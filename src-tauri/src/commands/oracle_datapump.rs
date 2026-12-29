use std::sync::Arc;

use tauri::{AppHandle, Emitter, State};

use crate::commands::connection::AppState;

use dataz_core::query::oracle_datapump::list_oracle_datapump_directories as list_directories;
use dataz_core::query::oracle_datapump::{
    create_oracle_datapump_directory as create_directory, drop_oracle_datapump_directory as drop_directory,
};
pub use dataz_core::query::oracle_datapump::{
    run_oracle_datapump_task, OracleDatapumpDirectory, OracleDatapumpProgress, OracleDatapumpTaskRequest,
};

fn emit_progress(app: &AppHandle, progress: OracleDatapumpProgress) {
    let _ = app.emit("oracle-datapump-progress", progress);
}

/// Starts a Data Pump job. Core sends one `Running` progress event at the start
/// and exactly one terminal event (Done/Error/Cancelled) before returning,
/// the same contract as the DM dump command; this wrapper doesn't synthesize progress itself.
#[tauri::command]
pub async fn start_oracle_datapump(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    request: OracleDatapumpTaskRequest,
) -> Result<(), String> {
    let state = state.inner().clone();
    dataz_core::export_runtime::spawn_export_task(async move {
        run_oracle_datapump_task(&state, &request, |progress| emit_progress(&app, progress)).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn cancel_oracle_datapump(task_id: String) -> Result<(), String> {
    dataz_core::database_export::set_export_cancelled(&task_id).await;
    Ok(())
}

/// DIRECTORY objects for the dialog drop-down (with server path hints,
/// so users know where on the server the .dmp file will end up).
#[tauri::command]
pub async fn list_oracle_datapump_directories(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    database: Option<String>,
) -> Result<Vec<OracleDatapumpDirectory>, String> {
    let state = state.inner().clone();
    list_directories(&state, &connection_id, database.as_deref().unwrap_or("")).await
}

/// Creates a DIRECTORY object (alias only; requires the CREATE ANY DIRECTORY privilege).
#[tauri::command]
pub async fn create_oracle_datapump_directory(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    database: Option<String>,
    name: String,
    path: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    create_directory(&state, &connection_id, database.as_deref().unwrap_or(""), &name, &path).await
}

/// Drops a DIRECTORY object; core first checks for external table dependencies and refuses if it is referenced.
#[tauri::command]
pub async fn drop_oracle_datapump_directory(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    database: Option<String>,
    name: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    drop_directory(&state, &connection_id, database.as_deref().unwrap_or(""), &name).await
}
