use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use dataz_core::agent_kv::{
    KvDeleteOptions, KvDeleteResponse, KvGetResponse, KvListPrefixResponse, KvPutOptions, KvPutResponse, KvValue,
};
use dataz_core::connection::AppState;

async fn ensure_connection_writable(state: &Arc<AppState>, connection_id: &str, action: &str) -> Result<(), String> {
    if let Some(name) = dataz_core::query::connection_readonly_name(state, connection_id).await {
        return Err(format!(
            "Read-only mode: connection '{}' has read-only protection enabled. {} blocked.",
            name, action
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn consul_capabilities(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<dataz_core::consul::ConsulCapabilities, String> {
    dataz_core::consul::consul_capabilities_core(&state, &connection_id).await
}

#[tauri::command]
pub async fn consul_list_prefix(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    prefix: String,
    limit: usize,
    continuation: Option<String>,
) -> Result<KvListPrefixResponse, String> {
    dataz_core::consul::consul_list_prefix_core(&state, &connection_id, &prefix, limit, continuation.as_deref()).await
}

#[tauri::command]
pub async fn consul_list_recursive(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    prefix: String,
    max_entries: usize,
    max_value_bytes: usize,
) -> Result<dataz_core::consul::ConsulRecursiveListResponse, String> {
    dataz_core::consul::consul_list_recursive_core(&state, &connection_id, &prefix, max_entries, max_value_bytes).await
}

#[tauri::command]
pub async fn consul_search(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulSearchRequest,
) -> Result<dataz_core::consul::ConsulSearchResponse, String> {
    dataz_core::consul::consul_search_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_search_progress(
    connection_id: String,
    request_id: String,
    scope: dataz_core::consul::ConsulScope,
    generation: u64,
) -> Result<dataz_core::consul::ConsulSearchProgress, String> {
    Ok(dataz_core::consul::consul_search_progress_core(&connection_id, &scope, generation, &request_id))
}

#[tauri::command]
pub async fn consul_cancel_search(
    connection_id: String,
    request_id: String,
    scope: dataz_core::consul::ConsulScope,
    generation: u64,
) -> Result<bool, String> {
    Ok(dataz_core::consul::consul_cancel_search_core(&connection_id, &scope, generation, &request_id))
}

#[tauri::command]
pub async fn consul_txn(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulTxnRequest,
) -> Result<dataz_core::consul::ConsulTxnResult, String> {
    ensure_connection_writable(&state, &connection_id, "Execute Consul transaction").await?;
    dataz_core::consul::consul_txn_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_rename_key(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    source: String,
    target: String,
    expected_modify_index: dataz_core::agent_kv::KvInt64,
    copy: bool,
) -> Result<dataz_core::consul::ConsulTxnResult, String> {
    dataz_core::consul::consul_rename_key_core(&state, &connection_id, &source, &target, expected_modify_index, copy)
        .await
}

#[tauri::command]
pub async fn consul_blocking_query(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulBlockingRequest,
) -> Result<dataz_core::consul::ConsulBlockingResponse, String> {
    dataz_core::consul::consul_blocking_query_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_domain_watch(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulDomainWatchRequest,
) -> Result<dataz_core::consul::ConsulDomainWatchResponse, String> {
    dataz_core::consul::consul_domain_watch_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_cancel_blocking(
    connection_id: String,
    scope: dataz_core::consul::ConsulScope,
    generation: u64,
    operation_id: String,
) -> Result<bool, String> {
    Ok(dataz_core::consul::consul_cancel_blocking_core(&connection_id, &scope, generation, &operation_id))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ConsulWatchEvent {
    connection_id: String,
    operation_id: String,
    generation: u64,
    result: Option<dataz_core::consul::ConsulBlockingResponse>,
    error: Option<String>,
}

#[tauri::command]
pub async fn consul_watch_start(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulBlockingRequest,
) -> Result<String, String> {
    let operation_id = request.operation_id.clone();
    let event_operation_id = operation_id.clone();
    let generation = request.generation;
    let app_state = Arc::clone(state.inner());
    tauri::async_runtime::spawn(async move {
        let response = dataz_core::consul::consul_blocking_query_core(&app_state, &connection_id, request).await;
        let event = match response {
            Ok(result) => ConsulWatchEvent {
                connection_id,
                operation_id: event_operation_id,
                generation,
                result: Some(result),
                error: None,
            },
            Err(error) => ConsulWatchEvent {
                connection_id,
                operation_id: event_operation_id,
                generation,
                result: None,
                error: Some(error),
            },
        };
        let _ = app.emit("consul-watch", event);
    });
    Ok(operation_id)
}

#[tauri::command]
pub async fn consul_export_bundle(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulExportRequest,
) -> Result<dataz_core::consul::ConsulKvBundle, String> {
    dataz_core::consul::consul_export_bundle_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_import_preview(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulImportRequest,
) -> Result<dataz_core::consul::ConsulImportPreview, String> {
    dataz_core::consul::consul_import_preview_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_import_execute(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulImportRequest,
) -> Result<dataz_core::consul::ConsulImportReport, String> {
    ensure_connection_writable(&state, &connection_id, "Import Consul KV bundle").await?;
    dataz_core::consul::consul_import_execute_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_delete_prefix_preview(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    prefix: String,
) -> Result<dataz_core::consul::ConsulDeletePrefixPreview, String> {
    dataz_core::consul::consul_delete_prefix_preview_core(&state, &connection_id, &prefix).await
}

#[tauri::command]
pub async fn consul_delete_prefix_execute(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulDeletePrefixRequest,
) -> Result<dataz_core::consul::ConsulDeletePrefixReport, String> {
    ensure_connection_writable(&state, &connection_id, "Delete Consul KV prefix").await?;
    dataz_core::consul::consul_delete_prefix_execute_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_get(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    key: String,
) -> Result<KvGetResponse, String> {
    dataz_core::consul::consul_get_core(&state, &connection_id, &key).await
}

#[tauri::command]
pub async fn consul_put(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    key: String,
    value: KvValue,
    options: Option<KvPutOptions>,
) -> Result<KvPutResponse, String> {
    ensure_connection_writable(&state, &connection_id, "Put Consul KV key").await?;
    dataz_core::consul::consul_put_core(&state, &connection_id, &key, value, options.unwrap_or_default()).await
}

#[tauri::command]
pub async fn consul_delete(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    key: String,
    options: Option<KvDeleteOptions>,
) -> Result<KvDeleteResponse, String> {
    ensure_connection_writable(&state, &connection_id, "Delete Consul KV key").await?;
    dataz_core::consul::consul_delete_core(&state, &connection_id, &key, options.unwrap_or_default()).await
}

#[tauri::command]
pub async fn consul_prepared_query_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<Vec<dataz_core::consul::ConsulPreparedQuery>, String> {
    dataz_core::consul::consul_prepared_query_list_core(&state, &connection_id).await
}

#[tauri::command]
pub async fn consul_prepared_query_read(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    id: String,
) -> Result<dataz_core::consul::ConsulPreparedQuery, String> {
    dataz_core::consul::consul_prepared_query_read_core(&state, &connection_id, &id).await
}

#[tauri::command]
pub async fn consul_prepared_query_create(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    input: dataz_core::consul::ConsulPreparedQueryInput,
) -> Result<String, String> {
    ensure_connection_writable(&state, &connection_id, "Create Consul prepared query").await?;
    dataz_core::consul::consul_prepared_query_create_core(&state, &connection_id, input).await
}

#[tauri::command]
pub async fn consul_prepared_query_update(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    id: String,
    input: dataz_core::consul::ConsulPreparedQueryInput,
) -> Result<(), String> {
    ensure_connection_writable(&state, &connection_id, "Update Consul prepared query").await?;
    dataz_core::consul::consul_prepared_query_update_core(&state, &connection_id, &id, input).await
}

#[tauri::command]
pub async fn consul_prepared_query_delete(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    id: String,
) -> Result<(), String> {
    ensure_connection_writable(&state, &connection_id, "Delete Consul prepared query").await?;
    dataz_core::consul::consul_prepared_query_delete_core(&state, &connection_id, &id).await
}

#[tauri::command]
pub async fn consul_prepared_query_execute(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulPreparedQueryExecuteRequest,
) -> Result<dataz_core::consul::ConsulPreparedQueryExecuteResponse, String> {
    dataz_core::consul::consul_prepared_query_execute_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_prepared_query_explain(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    query: String,
) -> Result<serde_json::Value, String> {
    dataz_core::consul::consul_prepared_query_explain_core(&state, &connection_id, &query).await
}

#[tauri::command]
pub async fn consul_event_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    name: Option<String>,
) -> Result<Vec<dataz_core::consul::ConsulEvent>, String> {
    dataz_core::consul::consul_event_list_core(&state, &connection_id, name.as_deref()).await
}

#[tauri::command]
pub async fn consul_event_fire(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulEventFireRequest,
) -> Result<dataz_core::consul::ConsulEvent, String> {
    ensure_connection_writable(&state, &connection_id, "Fire Consul event").await?;
    dataz_core::consul::consul_event_fire_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_coordinate_nodes(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<Vec<dataz_core::consul::ConsulCoordinate>, String> {
    dataz_core::consul::consul_coordinate_nodes_core(&state, &connection_id).await
}

#[tauri::command]
pub async fn consul_operator_read(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    kind: dataz_core::consul::ConsulOperatorReadKind,
) -> Result<dataz_core::consul::ConsulOperatorDocument, String> {
    dataz_core::consul::consul_operator_read_core(&state, &connection_id, kind).await
}

#[tauri::command]
pub async fn consul_snapshot_generate(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<dataz_core::consul::ConsulSnapshot, String> {
    dataz_core::consul::consul_snapshot_generate_core(&state, &connection_id).await
}

#[tauri::command]
pub async fn consul_snapshot_restore(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulSnapshotRestoreRequest,
) -> Result<(), String> {
    ensure_connection_writable(&state, &connection_id, "Restore Consul snapshot").await?;
    dataz_core::consul::consul_snapshot_restore_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_autopilot_update(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    update: dataz_core::consul::ConsulAutopilotUpdate,
    confirmation: String,
) -> Result<(), String> {
    ensure_connection_writable(&state, &connection_id, "Update Consul Autopilot").await?;
    dataz_core::consul::consul_autopilot_update_core(&state, &connection_id, update, &confirmation).await
}

#[tauri::command]
pub async fn consul_raft_transfer(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulRaftWriteRequest,
) -> Result<(), String> {
    ensure_connection_writable(&state, &connection_id, "Transfer Consul Raft leadership").await?;
    dataz_core::consul::consul_raft_transfer_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_raft_remove(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulRaftWriteRequest,
) -> Result<(), String> {
    ensure_connection_writable(&state, &connection_id, "Remove Consul Raft peer").await?;
    dataz_core::consul::consul_raft_remove_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_keyring_write(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulKeyringWriteRequest,
) -> Result<(), String> {
    ensure_connection_writable(&state, &connection_id, "Modify Consul gossip keyring").await?;
    dataz_core::consul::consul_keyring_write_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_license_write(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulLicenseWriteRequest,
) -> Result<(), String> {
    ensure_connection_writable(&state, &connection_id, "Update Consul license").await?;
    dataz_core::consul::consul_license_write_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_status_leader(state: State<'_, Arc<AppState>>, connection_id: String) -> Result<String, String> {
    dataz_core::consul::consul_status_leader_core(&state, &connection_id).await
}

#[tauri::command]
pub async fn consul_status_peers(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<Vec<String>, String> {
    dataz_core::consul::consul_status_peers_core(&state, &connection_id).await
}

#[tauri::command]
pub async fn consul_agent_self(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<dataz_core::consul::ConsulAgentIdentity, String> {
    dataz_core::consul::consul_agent_self_core(&state, &connection_id).await
}

#[tauri::command]
pub async fn consul_agent_members(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    wan: bool,
    segment: Option<String>,
) -> Result<Vec<dataz_core::consul::ConsulAgentMember>, String> {
    dataz_core::consul::consul_agent_members_core(&state, &connection_id, wan, segment.as_deref()).await
}

#[tauri::command]
pub async fn consul_agent_metrics(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<dataz_core::consul::ConsulAgentMetrics, String> {
    dataz_core::consul::consul_agent_metrics_core(&state, &connection_id).await
}

#[tauri::command]
pub async fn consul_catalog_datacenters(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<Vec<String>, String> {
    dataz_core::consul::consul_catalog_datacenters_core(&state, &connection_id).await
}

#[tauri::command]
pub async fn consul_catalog_nodes(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    options: dataz_core::consul::ConsulReadOptions,
) -> Result<dataz_core::consul::ConsulListResponse<Vec<dataz_core::consul::ConsulCatalogNode>>, String> {
    dataz_core::consul::consul_catalog_nodes_core(&state, &connection_id, options).await
}

#[tauri::command]
pub async fn consul_catalog_services(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    options: dataz_core::consul::ConsulReadOptions,
) -> Result<dataz_core::consul::ConsulListResponse<std::collections::BTreeMap<String, Vec<String>>>, String> {
    dataz_core::consul::consul_catalog_services_core(&state, &connection_id, options).await
}

#[tauri::command]
pub async fn consul_catalog_service_nodes(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    service: String,
    options: dataz_core::consul::ConsulReadOptions,
) -> Result<dataz_core::consul::ConsulListResponse<Vec<dataz_core::consul::ConsulCatalogServiceNode>>, String> {
    dataz_core::consul::consul_catalog_service_nodes_core(&state, &connection_id, &service, options).await
}

#[tauri::command]
pub async fn consul_catalog_node_services(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    node: String,
    options: dataz_core::consul::ConsulReadOptions,
) -> Result<dataz_core::consul::ConsulListResponse<dataz_core::consul::ConsulNodeServices>, String> {
    dataz_core::consul::consul_catalog_node_services_core(&state, &connection_id, &node, options).await
}

#[tauri::command]
pub async fn consul_health_node(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    node: String,
    options: dataz_core::consul::ConsulReadOptions,
) -> Result<dataz_core::consul::ConsulListResponse<Vec<dataz_core::consul::ConsulHealthCheck>>, String> {
    dataz_core::consul::consul_health_node_core(&state, &connection_id, &node, options).await
}

#[tauri::command]
pub async fn consul_health_checks(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    service: String,
    options: dataz_core::consul::ConsulReadOptions,
) -> Result<dataz_core::consul::ConsulListResponse<Vec<dataz_core::consul::ConsulHealthCheck>>, String> {
    dataz_core::consul::consul_health_checks_core(&state, &connection_id, &service, options).await
}

#[tauri::command]
pub async fn consul_health_service(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    service: String,
    passing: Option<bool>,
    options: dataz_core::consul::ConsulReadOptions,
) -> Result<dataz_core::consul::ConsulListResponse<Vec<dataz_core::consul::ConsulServiceInstance>>, String> {
    dataz_core::consul::consul_health_service_core(&state, &connection_id, &service, passing, options).await
}

#[tauri::command]
pub async fn consul_health_state(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    health_state: String,
    options: dataz_core::consul::ConsulReadOptions,
) -> Result<dataz_core::consul::ConsulListResponse<Vec<dataz_core::consul::ConsulHealthCheck>>, String> {
    dataz_core::consul::consul_health_state_core(&state, &connection_id, &health_state, options).await
}

#[tauri::command]
pub async fn consul_agent_services(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<std::collections::BTreeMap<String, dataz_core::consul::ConsulAgentService>, String> {
    dataz_core::consul::consul_agent_services_core(&state, &connection_id).await
}

#[tauri::command]
pub async fn consul_agent_service(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    id: String,
) -> Result<dataz_core::consul::ConsulAgentService, String> {
    dataz_core::consul::consul_agent_service_core(&state, &connection_id, &id).await
}

#[tauri::command]
pub async fn consul_agent_checks(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<std::collections::BTreeMap<String, dataz_core::consul::ConsulHealthCheck>, String> {
    dataz_core::consul::consul_agent_checks_core(&state, &connection_id).await
}

#[tauri::command]
pub async fn consul_agent_register_service(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    registration: dataz_core::consul::ConsulAgentServiceRegistration,
) -> Result<dataz_core::consul::ConsulAgentWriteResult, String> {
    ensure_connection_writable(&state, &connection_id, "Register Consul Agent service").await?;
    dataz_core::consul::consul_agent_register_service_core(&state, &connection_id, registration).await
}

#[tauri::command]
pub async fn consul_agent_deregister_service(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    id: String,
) -> Result<dataz_core::consul::ConsulAgentWriteResult, String> {
    ensure_connection_writable(&state, &connection_id, "Deregister Consul Agent service").await?;
    dataz_core::consul::consul_agent_deregister_service_core(&state, &connection_id, &id).await
}

#[tauri::command]
pub async fn consul_agent_service_maintenance(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    id: String,
    enable: bool,
    reason: Option<String>,
) -> Result<dataz_core::consul::ConsulAgentWriteResult, String> {
    ensure_connection_writable(&state, &connection_id, "Change Consul Agent service maintenance").await?;
    dataz_core::consul::consul_agent_service_maintenance_core(&state, &connection_id, &id, enable, reason.as_deref())
        .await
}

#[tauri::command]
pub async fn consul_agent_register_check(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    registration: dataz_core::consul::ConsulAgentCheckRegistration,
) -> Result<dataz_core::consul::ConsulAgentWriteResult, String> {
    ensure_connection_writable(&state, &connection_id, "Register Consul Agent check").await?;
    dataz_core::consul::consul_agent_register_check_core(&state, &connection_id, registration).await
}

#[tauri::command]
pub async fn consul_agent_deregister_check(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    id: String,
) -> Result<dataz_core::consul::ConsulAgentWriteResult, String> {
    ensure_connection_writable(&state, &connection_id, "Deregister Consul Agent check").await?;
    dataz_core::consul::consul_agent_deregister_check_core(&state, &connection_id, &id).await
}

#[tauri::command]
pub async fn consul_agent_update_ttl(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    id: String,
    status: dataz_core::consul::ConsulCheckStatus,
    output: Option<String>,
) -> Result<dataz_core::consul::ConsulAgentWriteResult, String> {
    ensure_connection_writable(&state, &connection_id, "Update Consul Agent TTL check").await?;
    dataz_core::consul::consul_agent_update_ttl_core(&state, &connection_id, &id, status, output.as_deref()).await
}

#[tauri::command]
pub async fn consul_sessions(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    options: dataz_core::consul::ConsulReadOptions,
) -> Result<dataz_core::consul::ConsulListResponse<Vec<dataz_core::consul::ConsulSession>>, String> {
    dataz_core::consul::consul_sessions_core(&state, &connection_id, options).await
}

#[tauri::command]
pub async fn consul_node_sessions(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    node: String,
    options: dataz_core::consul::ConsulReadOptions,
) -> Result<dataz_core::consul::ConsulListResponse<Vec<dataz_core::consul::ConsulSession>>, String> {
    dataz_core::consul::consul_node_sessions_core(&state, &connection_id, &node, options).await
}

#[tauri::command]
pub async fn consul_session(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    id: String,
) -> Result<Option<dataz_core::consul::ConsulSession>, String> {
    dataz_core::consul::consul_session_core(&state, &connection_id, &id).await
}

#[tauri::command]
pub async fn consul_session_keys(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    id: String,
) -> Result<dataz_core::consul::ConsulSessionKeysResponse, String> {
    dataz_core::consul::consul_session_keys_core(&state, &connection_id, &id).await
}

#[tauri::command]
pub async fn consul_session_destroy_impact(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    id: String,
) -> Result<dataz_core::consul::ConsulSessionDestroyImpact, String> {
    dataz_core::consul::consul_session_destroy_impact_core(&state, &connection_id, &id).await
}

#[tauri::command]
pub async fn consul_create_session(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulSessionCreateRequest,
) -> Result<dataz_core::consul::ConsulSession, String> {
    ensure_connection_writable(&state, &connection_id, "Create Consul Session").await?;
    dataz_core::consul::consul_create_session_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_renew_session(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    id: String,
) -> Result<dataz_core::consul::ConsulSession, String> {
    ensure_connection_writable(&state, &connection_id, "Renew Consul Session").await?;
    dataz_core::consul::consul_renew_session_core(&state, &connection_id, &id).await
}

#[tauri::command]
pub async fn consul_destroy_session(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulSessionDestroyRequest,
) -> Result<bool, String> {
    ensure_connection_writable(&state, &connection_id, "Destroy Consul Session").await?;
    dataz_core::consul::consul_destroy_session_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_acquire_lock(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::ConsulLockRequest,
) -> Result<dataz_core::consul::ConsulLockResponse, String> {
    ensure_connection_writable(&state, &connection_id, "Acquire Consul KV lock").await?;
    dataz_core::consul::consul_acquire_lock_core(&state, &connection_id, request).await
}

#[tauri::command]
pub async fn consul_release_lock(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    key: String,
    session: String,
) -> Result<dataz_core::consul::ConsulLockResponse, String> {
    ensure_connection_writable(&state, &connection_id, "Release Consul KV lock").await?;
    dataz_core::consul::consul_release_lock_core(&state, &connection_id, &key, &session).await
}

#[tauri::command]
pub async fn consul_acl_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    kind: dataz_core::consul::ConsulAclKind,
) -> Result<dataz_core::consul::ConsulAclList, String> {
    dataz_core::consul::consul_acl_list_core(&state, &connection_id, kind).await
}
#[tauri::command]
pub async fn consul_acl_token_self(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<dataz_core::consul::ConsulAclToken, String> {
    dataz_core::consul::consul_acl_token_self_core(&state, &connection_id).await
}
#[tauri::command]
pub async fn consul_acl_token_clone(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    accessor_id: String,
    request: dataz_core::consul::ConsulAclTokenClone,
) -> Result<dataz_core::consul::ConsulAclToken, String> {
    ensure_connection_writable(&state, &connection_id, "Clone Consul ACL token").await?;
    dataz_core::consul::consul_acl_token_clone_core(&state, &connection_id, &accessor_id, request).await
}
#[tauri::command]
pub async fn consul_acl_get(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    kind: dataz_core::consul::ConsulAclKind,
    id: String,
) -> Result<dataz_core::consul::ConsulAclItem, String> {
    dataz_core::consul::consul_acl_get_core(&state, &connection_id, kind, &id).await
}
#[tauri::command]
pub async fn consul_acl_apply(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    id: Option<String>,
    value: dataz_core::consul::ConsulAclWrite,
) -> Result<dataz_core::consul::ConsulAclItem, String> {
    ensure_connection_writable(&state, &connection_id, "Write Consul ACL resource").await?;
    dataz_core::consul::consul_acl_apply_core(&state, &connection_id, id.as_deref(), value).await
}
#[tauri::command]
pub async fn consul_acl_references(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    kind: dataz_core::consul::ConsulAclKind,
    id: String,
) -> Result<dataz_core::consul::ConsulAclReferences, String> {
    dataz_core::consul::consul_acl_references_core(&state, &connection_id, kind, &id).await
}
#[tauri::command]
pub async fn consul_acl_delete(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    kind: dataz_core::consul::ConsulAclKind,
    id: String,
) -> Result<dataz_core::consul::ConsulAclReferences, String> {
    ensure_connection_writable(&state, &connection_id, "Delete Consul ACL resource").await?;
    dataz_core::consul::consul_acl_delete_core(&state, &connection_id, kind, &id).await
}

#[tauri::command]
pub async fn consul_enterprise_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    kind: dataz_core::consul::ConsulEnterpriseKind,
) -> Result<dataz_core::consul::ConsulEnterpriseList, String> {
    dataz_core::consul::consul_enterprise_list_core(&state, &connection_id, kind).await
}
#[tauri::command]
pub async fn consul_enterprise_get(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    kind: dataz_core::consul::ConsulEnterpriseKind,
    name: String,
) -> Result<dataz_core::consul::ConsulEnterpriseItem, String> {
    dataz_core::consul::consul_enterprise_get_core(&state, &connection_id, kind, &name).await
}
#[tauri::command]
pub async fn consul_enterprise_apply(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    existing_name: Option<String>,
    item: dataz_core::consul::ConsulEnterpriseWrite,
) -> Result<dataz_core::consul::ConsulEnterpriseItem, String> {
    ensure_connection_writable(&state, &connection_id, "Write Consul Enterprise scope").await?;
    dataz_core::consul::consul_enterprise_apply_core(&state, &connection_id, existing_name.as_deref(), item).await
}
#[tauri::command]
pub async fn consul_enterprise_impact(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    kind: dataz_core::consul::ConsulEnterpriseKind,
    name: String,
) -> Result<dataz_core::consul::ConsulScopeImpact, String> {
    dataz_core::consul::consul_enterprise_impact_core(&state, &connection_id, kind, &name).await
}
#[tauri::command]
pub async fn consul_enterprise_delete(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    kind: dataz_core::consul::ConsulEnterpriseKind,
    name: String,
) -> Result<dataz_core::consul::ConsulScopeImpact, String> {
    ensure_connection_writable(&state, &connection_id, "Delete Consul Enterprise scope").await?;
    dataz_core::consul::consul_enterprise_delete_core(&state, &connection_id, kind, &name).await
}

#[tauri::command]
pub async fn consul_mesh_config_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    kind: String,
) -> Result<Vec<dataz_core::consul::mesh::ConsulConfigEntry>, String> {
    dataz_core::consul::mesh::consul_mesh_config_list_core(&state, &connection_id, &kind).await
}
#[tauri::command]
pub async fn consul_mesh_config_get(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    kind: String,
    name: String,
) -> Result<dataz_core::consul::mesh::ConsulConfigEntry, String> {
    dataz_core::consul::mesh::consul_mesh_config_get_core(&state, &connection_id, &kind, &name).await
}
#[tauri::command]
pub async fn consul_mesh_config_apply(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::mesh::ConsulConfigEntryApply,
) -> Result<dataz_core::consul::mesh::ConsulConfigEntry, String> {
    ensure_connection_writable(&state, &connection_id, "Write Consul Service Mesh config entry").await?;
    dataz_core::consul::mesh::consul_mesh_config_apply_core(&state, &connection_id, request).await
}
#[tauri::command]
pub async fn consul_mesh_config_delete(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    kind: String,
    name: String,
    expected_modify_index: u64,
) -> Result<bool, String> {
    ensure_connection_writable(&state, &connection_id, "Delete Consul Service Mesh config entry").await?;
    dataz_core::consul::mesh::consul_mesh_config_delete_core(
        &state,
        &connection_id,
        &kind,
        &name,
        expected_modify_index,
    )
    .await
}
#[tauri::command]
pub async fn consul_mesh_intentions_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<Vec<dataz_core::consul::mesh::ConsulIntention>, String> {
    dataz_core::consul::mesh::consul_mesh_intentions_list_core(&state, &connection_id).await
}
#[tauri::command]
pub async fn consul_mesh_intention_get(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    id: String,
) -> Result<dataz_core::consul::mesh::ConsulIntention, String> {
    dataz_core::consul::mesh::consul_mesh_intention_get_core(&state, &connection_id, &id).await
}
#[tauri::command]
pub async fn consul_mesh_intention_get_exact(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::mesh::ConsulIntentionExactRequest,
) -> Result<dataz_core::consul::mesh::ConsulIntention, String> {
    dataz_core::consul::mesh::consul_mesh_intention_get_exact_core(&state, &connection_id, request).await
}
#[tauri::command]
pub async fn consul_mesh_intention_upsert(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    item: dataz_core::consul::mesh::ConsulIntention,
) -> Result<dataz_core::consul::mesh::ConsulIntention, String> {
    ensure_connection_writable(&state, &connection_id, "Write Consul intention").await?;
    dataz_core::consul::mesh::consul_mesh_intention_upsert_core(&state, &connection_id, item).await
}
#[tauri::command]
pub async fn consul_mesh_intention_delete(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    id: String,
) -> Result<bool, String> {
    ensure_connection_writable(&state, &connection_id, "Delete Consul intention").await?;
    dataz_core::consul::mesh::consul_mesh_intention_delete_core(&state, &connection_id, &id).await
}
#[tauri::command]
pub async fn consul_mesh_intention_delete_exact(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::mesh::ConsulIntentionExactRequest,
) -> Result<bool, String> {
    ensure_connection_writable(&state, &connection_id, "Delete exact Consul intention").await?;
    dataz_core::consul::mesh::consul_mesh_intention_delete_exact_core(&state, &connection_id, request).await
}
#[tauri::command]
pub async fn consul_mesh_intention_match(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::mesh::ConsulIntentionMatchRequest,
) -> Result<Vec<dataz_core::consul::mesh::ConsulIntention>, String> {
    dataz_core::consul::mesh::consul_mesh_intention_match_core(&state, &connection_id, request).await
}
#[tauri::command]
pub async fn consul_mesh_intention_check(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::mesh::ConsulIntentionCheckRequest,
) -> Result<dataz_core::consul::mesh::ConsulIntentionCheckResponse, String> {
    dataz_core::consul::mesh::consul_mesh_intention_check_core(&state, &connection_id, request).await
}
#[tauri::command]
pub async fn consul_mesh_discovery_chain(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    service: String,
) -> Result<dataz_core::consul::mesh::ConsulDiscoveryChain, String> {
    dataz_core::consul::mesh::consul_mesh_discovery_chain_core(&state, &connection_id, &service).await
}
#[tauri::command]
pub async fn consul_mesh_peering_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<Vec<dataz_core::consul::mesh::ConsulPeering>, String> {
    dataz_core::consul::mesh::consul_mesh_peering_list_core(&state, &connection_id).await
}
#[tauri::command]
pub async fn consul_mesh_peering_get(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    name: String,
) -> Result<dataz_core::consul::mesh::ConsulPeering, String> {
    dataz_core::consul::mesh::consul_mesh_peering_get_core(&state, &connection_id, &name).await
}
#[tauri::command]
pub async fn consul_mesh_peering_generate_token(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::mesh::ConsulPeeringGenerateRequest,
) -> Result<dataz_core::consul::mesh::ConsulPeeringToken, String> {
    ensure_connection_writable(&state, &connection_id, "Generate Consul peering token").await?;
    dataz_core::consul::mesh::consul_mesh_peering_generate_token_core(&state, &connection_id, request).await
}
#[tauri::command]
pub async fn consul_mesh_peering_establish(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    request: dataz_core::consul::mesh::ConsulPeeringEstablishRequest,
) -> Result<dataz_core::consul::mesh::ConsulPeering, String> {
    ensure_connection_writable(&state, &connection_id, "Establish Consul peering").await?;
    dataz_core::consul::mesh::consul_mesh_peering_establish_core(&state, &connection_id, request).await
}
#[tauri::command]
pub async fn consul_mesh_peering_delete(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    name: String,
) -> Result<bool, String> {
    ensure_connection_writable(&state, &connection_id, "Delete Consul peering").await?;
    dataz_core::consul::mesh::consul_mesh_peering_delete_core(&state, &connection_id, &name).await
}
#[tauri::command]
pub async fn consul_mesh_exported_services_list(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
) -> Result<Vec<dataz_core::consul::mesh::ConsulExportedService>, String> {
    dataz_core::consul::mesh::consul_mesh_exported_services_list_core(&state, &connection_id).await
}
#[tauri::command]
pub async fn consul_mesh_exported_services_apply(
    state: State<'_, Arc<AppState>>,
    connection_id: String,
    name: String,
    expected_modify_index: u64,
    raw: serde_json::Value,
) -> Result<dataz_core::consul::mesh::ConsulConfigEntry, String> {
    ensure_connection_writable(&state, &connection_id, "Write Consul exported services").await?;
    dataz_core::consul::mesh::consul_mesh_exported_services_apply_core(
        &state,
        &connection_id,
        &name,
        expected_modify_index,
        raw,
    )
    .await
}
