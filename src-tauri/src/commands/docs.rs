use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use dataz_core::connection::AppState;
// `apply_annotations` is NOT re-exported at `dataz_core::docs` — that module's
// `pub use` list covers collector, color, dbml, keys, relations and snapshot,
// but not annotations. It must come from the submodule path.
use dataz_core::docs::annotations::{
    apply_annotations, load_annotations, resolve_notes_path, save_annotations, AnnotationFile,
};
use dataz_core::docs::{
    collect_snapshot, collect_snapshot_with_concurrency, to_standalone_html, CollectOptions, SchemaSnapshot,
};
use dataz_core::models::connection::ConnectionConfig;
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::State;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocsCollectProgress {
    completed: usize,
    total: usize,
    current: String,
}

async fn connection_of(state: &Arc<AppState>, connection_id: &str) -> Result<ConnectionConfig, String> {
    let configs = state.configs.read().await;
    configs.get(connection_id).cloned().ok_or_else(|| format!("Connection {connection_id} not found."))
}

/// The notes file for a connection, resolved against Dataz's data directory.
///
/// `AppState.storage.data_dir()` is the directory Dataz is actually using — it
/// honours a custom data dir, which a fresh `app_data_dir()` lookup would not.
/// (`dataz-mcp::paths::app_data_dir()` is NOT available here: src-tauri does not
/// depend on dataz-mcp.)
async fn notes_path_of(state: &Arc<AppState>, connection_id: &str) -> Result<std::path::PathBuf, String> {
    let config = connection_of(state, connection_id).await?;
    Ok(resolve_notes_path(&config.id, config.docs_notes_path.as_deref(), state.storage.data_dir()))
}

/// Collect a RAW snapshot — annotations are applied separately, so the
/// frontend can re-derive after an edit without touching the database.
#[tauri::command]
pub async fn docs_collect_snapshot(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    database: String,
    schemas: Vec<String>,
    tables: Vec<String>,
    project_name: Option<String>,
) -> Result<SchemaSnapshot, String> {
    let config = connection_of(&state, &connection_id).await?;
    let options =
        CollectOptions { database, schemas, tables, project_name: project_name.unwrap_or_else(|| config.name.clone()) };
    collect_snapshot(&state, &config, &options, &|_progress| {}, &AtomicBool::new(false)).await
}

#[tauri::command]
pub async fn docs_collect_snapshot_for_export(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    database: String,
    schemas: Vec<String>,
    tables: Vec<String>,
    project_name: Option<String>,
    on_progress: Channel<DocsCollectProgress>,
) -> Result<SchemaSnapshot, String> {
    let config = connection_of(&state, &connection_id).await?;
    let options =
        CollectOptions { database, schemas, tables, project_name: project_name.unwrap_or_else(|| config.name.clone()) };
    collect_snapshot_with_concurrency(
        &state,
        &config,
        &options,
        &|event| {
            let _ = on_progress.send(DocsCollectProgress {
                completed: event.completed,
                total: event.total,
                current: event.current,
            });
        },
        &AtomicBool::new(false),
        2,
    )
    .await
}

#[tauri::command]
pub async fn docs_load_annotations(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<Option<AnnotationFile>, String> {
    let path = notes_path_of(&state, &connection_id).await?;
    load_annotations(&path)
}

/// Apply annotations to a raw snapshot. Pure — no database access.
///
/// This exists so the `shadowedNote` rule has exactly ONE implementation.
/// Re-implementing it in TypeScript to update the view optimistically is the
/// drift this feature has repeatedly suffered from.
#[tauri::command]
pub async fn docs_apply_annotations(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    snapshot: SchemaSnapshot,
    annotations: AnnotationFile,
) -> Result<SchemaSnapshot, String> {
    let config = connection_of(&state, &connection_id).await?;
    let mut applied = snapshot;
    apply_annotations(&mut applied, &annotations, config.db_type);
    Ok(applied)
}

#[tauri::command]
pub async fn docs_save_annotations(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    annotations: AnnotationFile,
) -> Result<(), String> {
    let path = notes_path_of(&state, &connection_id).await?;
    // Writing the notes file is synchronous disk IO: run it on the blocking pool so it doesn't tie up a tokio worker
    tauri::async_runtime::spawn_blocking(move || save_annotations(&path, &annotations))
        .await
        .map_err(|error| format!("annotation save task failed: {error}"))?
}

#[tauri::command]
pub async fn docs_export_html(
    file_path: String,
    snapshot: SchemaSnapshot,
    annotations: AnnotationFile,
    lang: String,
) -> Result<(), String> {
    // Standalone HTML can be several MB, and serializing plus writing to disk is blocking work: like
    // csv_export/xlsx_export, use spawn_blocking so it doesn't tie up the shared runtime's
    // tokio workers.
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let html = to_standalone_html(&snapshot, &annotations, &lang)?;
        std::fs::write(&file_path, html).map_err(|error| format!("Failed to write {file_path}: {error}"))
    })
    .await
    .map_err(|error| format!("docs export task failed: {error}"))?
}
