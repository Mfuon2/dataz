use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

use crate::commands::connection::{ensure_connection_writable, AppState};

// Re-export types and functions used by other modules
use dataz_core::models::connection::DatabaseType;
use dataz_core::persistence::task_history::{TaskHistoryStorageError, TaskLifecycleOwner, TransferTaskJournal};
pub use dataz_core::transfer::{get_db_type, TransferOwnershipPreview, TransferProgress, TransferRequest};

fn emit_progress(app: &AppHandle, state: &AppState, progress: TransferProgress) {
    crate::commands::observability::publish_transfer_progress(state, "transfer", &progress.transfer_id, &progress);
    let _ = app.emit("transfer-progress", progress);
}

async fn emit_terminal_progress(
    app: &AppHandle,
    state: &AppState,
    history: Option<&TransferTaskJournal>,
    progress: TransferProgress,
) {
    if let Some(history) = history {
        history.finish(&progress).await;
    }
    emit_progress(app, state, progress);
}

#[tauri::command]
pub async fn start_transfer(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    request: TransferRequest,
    operation_timeout_secs: Option<u64>,
    skip_target_foreign_key_checks: Option<bool>,
) -> Result<(), String> {
    let state = state.inner().clone();
    let skip_target_foreign_key_checks = skip_target_foreign_key_checks.unwrap_or_default();
    dataz_core::transfer::check_data_charset_transfer(&state, &request).await?;
    dataz_core::transfer::validate_transfer_operation_timeout(operation_timeout_secs)?;
    // Reject transfer early if the target connection is read-only — writing to it is inherently required
    ensure_connection_writable(&state, &request.target_connection_id, "Transfer").await?;
    dataz_core::transfer::validate_transfer_target_foreign_key_checks(&state, &request, skip_target_foreign_key_checks)
        .await?;

    // Validate connections exist
    let source_db_type = get_db_type(&state, &request.source_connection_id).await?;
    let target_db_type = get_db_type(&state, &request.target_connection_id).await?;
    dataz_core::transfer::validate_transfer_request(&request)?;
    dataz_core::transfer::validate_transfer_database_pair(&request, &source_db_type, &target_db_type)?;

    // `drop_target_before_create` rebuilds target tables; gate the dialect and require an
    // explicit confirmation for production databases.
    dataz_core::transfer_rebuild::ensure_drop_target_allowed(
        &state,
        &request.target_connection_id,
        &request.target_database,
        target_db_type,
        request.drop_target_before_create,
        request.drop_target_confirmed,
    )
    .await?;

    // Cross-family object transfers are validated inside transfer_schema_objects:
    // only mechanically rewriteable kinds (views, sequences) are allowed.
    // Structure-only data transfer is unsupported for MongoDB.
    if matches!(request.content, dataz_core::transfer::TransferContent::StructureOnly)
        && (matches!(source_db_type, DatabaseType::MongoDb) || matches!(target_db_type, DatabaseType::MongoDb))
    {
        return Err("MongoDB does not support structure-only transfer yet".to_string());
    }

    // External Doris/StarRocks catalogs: pool is created with `catalog=` URL
    // setup (SET catalog) and without USE <external-db>. See ensure_transfer_pool.
    let source_pool_key = dataz_core::transfer::ensure_transfer_pool(
        &state,
        &request.source_connection_id,
        &request.source_database,
        request.source_catalog.as_deref(),
    )
    .await?;
    let target_pool_key = dataz_core::transfer::ensure_transfer_pool(
        &state,
        &request.target_connection_id,
        &request.target_database,
        request.target_catalog.as_deref(),
    )
    .await?;

    dataz_core::transfer::with_transfer_operation_timeout(
        operation_timeout_secs,
        dataz_core::transfer::ensure_transfer_source_types_supported(&state, &request, &source_pool_key),
    )
    .await?;

    let history = match TransferTaskJournal::accept(&state.storage, &state, &request, TaskLifecycleOwner::Tauri).await {
        Ok(history) => history,
        Err(TaskHistoryStorageError::RunIdConflict) => return Err("TRANSFER_RUN_ID_CONFLICT".to_string()),
        Err(error) => return Err(error.code().to_string()),
    };

    tokio::spawn(async move {
        // The runner takes ownership of `state`; keep a clone for the
        // observation tap inside the progress callback.
        let observation_state = state.clone();
        let checks_disabled_pool = skip_target_foreign_key_checks.then(|| target_pool_key.clone());
        let terminal = dataz_core::transfer::with_transfer_target_foreign_key_checks_disabled(
            checks_disabled_pool,
            dataz_core::transfer_runner::run_transfer(
                state,
                request,
                source_db_type,
                target_db_type,
                source_pool_key,
                target_pool_key,
                history.clone(),
                operation_timeout_secs,
                |progress| emit_progress(&app, &observation_state, progress),
            ),
        )
        .await;
        emit_terminal_progress(&app, &observation_state, history.as_ref(), terminal).await;
    });

    Ok(())
}

#[tauri::command]
pub async fn preview_transfer_ownership(
    state: State<'_, Arc<AppState>>,
    request: TransferRequest,
) -> Result<TransferOwnershipPreview, String> {
    let state = state.inner().clone();
    let source_db_type = get_db_type(&state, &request.source_connection_id).await?;
    let target_db_type = get_db_type(&state, &request.target_connection_id).await?;
    dataz_core::transfer::validate_transfer_request(&request)?;
    dataz_core::transfer::validate_transfer_database_pair(&request, &source_db_type, &target_db_type)?;
    let source_pool_key = dataz_core::transfer::ensure_transfer_pool(
        &state,
        &request.source_connection_id,
        &request.source_database,
        request.source_catalog.as_deref(),
    )
    .await?;
    let target_pool_key = dataz_core::transfer::ensure_transfer_pool(
        &state,
        &request.target_connection_id,
        &request.target_database,
        request.target_catalog.as_deref(),
    )
    .await?;

    dataz_core::transfer::preview_transfer_ownership(
        &state,
        &request,
        &source_db_type,
        &target_db_type,
        &source_pool_key,
        &target_pool_key,
    )
    .await
}

#[tauri::command]
pub async fn cancel_transfer(transfer_id: String) -> Result<(), String> {
    dataz_core::transfer::set_cancelled(&transfer_id).await;
    Ok(())
}

/// Sort table names by foreign key dependency.
/// `parents_first: true` → parent tables first (insert/export order).
/// `parents_first: false` → child tables first (drop order).
#[allow(dead_code)]
#[tauri::command]
pub async fn sort_tables_by_fk_dependency(
    state: tauri::State<'_, std::sync::Arc<AppState>>,
    connection_id: String,
    database: String,
    schema: String,
    tables: Vec<String>,
    parents_first: bool,
) -> Result<Vec<String>, String> {
    dataz_core::transfer::sort_tables_by_fk_dependency(
        &state,
        &connection_id,
        &database,
        &schema,
        &tables,
        parents_first,
    )
    .await
}
