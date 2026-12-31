//! Orchestration layer for Oracle Data Pump (DBMS_DATAPUMP) via the oracle-go agent.
//!
//! The job lifecycle is managed on the agent side (agents/drivers/oracle-go/datapump.go) on a single
//! pinned connection. This module resolves the agent connection pool, gates on the `datapump_v1`
//! capability and the connection's read-only protection, then polls `oracle_datapump_status` and turns
//! snapshots into job progress events, so the desktop dialog behaves like the DM native dump.

use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::connection::{AppState, PoolKind};
use crate::db::agent_driver::{AgentCapability, AgentMethod, PooledAgentClient};
use crate::models::connection::DatabaseType;
use crate::query::{agent_execute_query_params, connection_readonly_name, QueryExecutionOptions};

const NOT_SUPPORTED_TAG: &str = "oracleDatapumpNotSupported";
const CONNECTION_REQUIRED_TAG: &str = "oracleDatapumpConnectionRequired";
const READONLY_TAG: &str = "oracleDatapumpConnectionReadonly";
const SESSION_TAG: &str = "oracleDatapumpSessionUnavailable";
const STATUS_TAG: &str = "oracleDatapumpStatusFailed";

const START_TIMEOUT: Duration = Duration::from_secs(30);
const STATUS_TIMEOUT: Duration = Duration::from_secs(20);
const POLL_INTERVAL: Duration = Duration::from_millis(750);

/// Job request sent by the desktop dialog; camelCase names match the Go agent's
/// `datapumpStartRequest`, plus host-side routing fields.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OracleDatapumpTaskRequest {
    pub task_id: String,
    pub connection_id: String,
    #[serde(default)]
    pub database: String,
    pub kind: String,
    pub mode: String,
    pub directory: String,
    pub dumpfile: String,
    #[serde(default)]
    pub logfile: Option<String>,
    #[serde(default)]
    pub schemas: Vec<String>,
    #[serde(default)]
    pub tables: Vec<String>,
    #[serde(default)]
    pub remap_schema_from: Option<String>,
    #[serde(default)]
    pub remap_schema_to: Option<String>,
    #[serde(default)]
    pub table_exists_action: Option<String>,
    #[serde(default)]
    pub compression: bool,
}

/// Progress payload carried by the `oracle-datapump-progress` event;
/// the terminal event (Done/Error/Cancelled) is sent exactly once.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OracleDatapumpProgress {
    pub task_id: String,
    pub status: String, // Running | Done | Error | Cancelled
    pub state: String,  // current value of the agent-side state machine
    #[serde(skip_serializing_if = "Option::is_none")]
    pub job_state: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
    /// Phase code of KU$_JOB_STATUS1020 (1 define / 2 execute / 3 finish).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phase_code: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_count: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elapsed_ms: Option<u64>,
    /// Tagged error string on terminal states, for frontend localization; empty while running.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OracleDatapumpDirectory {
    pub name: String,
    pub path: String,
}

/// Maps the agent's snake_case failure reason codes to frontend error tags (see the i18n
/// backend-errors pattern table). Unknown codes fall back to the generic job-failed tag,
/// so no error is ever swallowed.
fn reason_tag(reason: &str) -> &'static str {
    match reason {
        "datapump_preflight_directory_missing" => "oracleDatapumpPreflightDirectoryMissing",
        "datapump_preflight_directory_not_writable" => "oracleDatapumpPreflightDirectoryNotWritable",
        "datapump_preflight_directory_no_privilege" => "oracleDatapumpPreflightDirectoryNoPrivilege",
        "datapump_preflight_cross_schema_denied" => "oracleDatapumpPreflightCrossSchemaDenied",
        "datapump_preflight_version_unsupported" => "oracleDatapumpPreflightVersionUnsupported",
        "datapump_preflight_user_unavailable"
        | "datapump_preflight_version_unavailable"
        | "datapump_preflight_directory_unavailable" => "oracleDatapumpPreflightUnavailable",
        "datapump_busy" => "oracleDatapumpBusy",
        "datapump_start_failed" => "oracleDatapumpStartFailed",
        "datapump_completed_with_errors" => "oracleDatapumpJobFailed",
        "datapump_status_failed" => STATUS_TAG,
        "datapump_job_lost" | "datapump_session_closed" => "oracleDatapumpSessionLost",
        "datapump_session_open_failed" | "datapump_connection_missing" => "oracleDatapumpConnectionFailed",
        "datapump_lease_expired" => "oracleDatapumpLeaseExpired",
        "datapump_stopped_externally" | "datapump_canceled" => "oracleDatapumpCancelled",
        "datapump_session_unavailable" => SESSION_TAG,
        // Validation rejections: the offending field name is in context.
        _ => "oracleDatapumpInvalidRequest",
    }
}

/// Turns the agent's status JSON snapshot into a progress payload.
fn snapshot_progress(task_id: &str, status: Value) -> Option<OracleDatapumpProgress> {
    let state = status["state"].as_str()?.to_string();
    let agent_status = match state.as_str() {
        "running" => "Running",
        "succeeded" => "Done",
        "cancelled" => "Cancelled",
        _ => "Error",
    };
    let error = (agent_status == "Error").then(|| {
        let tag = reason_tag(status["reason"].as_str().unwrap_or(""));
        match status["reason"].as_str() {
            Some(reason) if !reason.is_empty() => format!("[{tag}] {reason}"),
            _ => format!("[{tag}]"),
        }
    });
    Some(OracleDatapumpProgress {
        task_id: task_id.to_string(),
        status: agent_status.to_string(),
        state,
        job_state: status["jobState"].as_str().map(str::to_string),
        percent: status["percent"].as_f64(),
        phase_code: status["phaseCode"].as_f64(),
        error_count: status["errorCount"].as_f64(),
        error_text: status["errorText"].as_str().map(str::to_string),
        elapsed_ms: status["elapsedMs"].as_u64(),
        error,
    })
}

fn terminal(progress: &OracleDatapumpProgress) -> bool {
    matches!(progress.status.as_str(), "Done" | "Error" | "Cancelled")
}

/// Builds a tagged terminal error progress.
fn failed_progress(task_id: &str, tag: &str, detail: String) -> OracleDatapumpProgress {
    OracleDatapumpProgress {
        task_id: task_id.to_string(),
        status: "Error".into(),
        state: "failed".into(),
        job_state: None,
        percent: None,
        phase_code: None,
        error_count: None,
        error_text: None,
        elapsed_ms: None,
        error: Some(format!("[{tag}] {detail}")),
    }
}

/// Resolves the agent session pool for the connection and returns the agent client handle.
async fn agent_pool(state: &AppState, connection_id: &str, database: &str) -> Result<PoolKind, String> {
    let database = if database.trim().is_empty() { None } else { Some(database) };
    let pool_key = state
        .get_or_create_metadata_pool_for_session(connection_id, database, None)
        .await
        .map_err(|_| format!("[{SESSION_TAG}] agent session could not be opened"))?;
    state.pool_handle(&pool_key).await.ok_or_else(|| format!("[{SESSION_TAG}] agent pool not found"))
}

/// Checks that the connection is Oracle and returns its agent client.
async fn oracle_agent_client(
    state: &AppState,
    connection_id: &str,
    database: &str,
) -> Result<Arc<PooledAgentClient>, String> {
    let config = state.configs.read().await.get(connection_id).cloned();
    match config {
        Some(config) if config.db_type == DatabaseType::Oracle => {}
        Some(_) => {
            return Err(format!("[{CONNECTION_REQUIRED_TAG}] Data Pump is only available for Oracle connections"))
        }
        None => return Err(format!("[{CONNECTION_REQUIRED_TAG}] connection not found")),
    }
    match agent_pool(state, connection_id, database).await? {
        PoolKind::Agent(client) => Ok(client),
        _ => Err(format!("[{CONNECTION_REQUIRED_TAG}] an agent connection is required")),
    }
}

/// Full flow of one Data Pump job: start it on the agent, then poll status snapshots until a terminal state,
/// honouring the shared export cancellation registry. Callers wrap this in `spawn_export_task`
/// and forward `emit` to the Tauri event channel (same contract as the DM dump runner).
pub async fn run_oracle_datapump_task(
    state: &Arc<AppState>,
    request: &OracleDatapumpTaskRequest,
    emit: impl Fn(OracleDatapumpProgress) + Send + Sync,
) {
    let task_id = request.task_id.clone();
    // Reject read-only connections outright (export also creates a master table, so block it too).
    if connection_readonly_name(state, &request.connection_id).await.is_some() {
        emit(failed_progress(&task_id, READONLY_TAG, "connection is read-only".into()));
        return;
    }
    let client = match oracle_agent_client(state, &request.connection_id, &request.database).await {
        Ok(client) => client,
        Err(detail) => {
            // Errors returned by oracle_agent_client already carry a [tag] prefix; extract and reuse it.
            let tag =
                detail.split(']').next().and_then(|head| head.strip_prefix('[')).unwrap_or(SESSION_TAG).to_string();
            let mut progress = failed_progress(&task_id, &tag, String::new());
            progress.error = Some(detail);
            emit(progress);
            return;
        }
    };

    // In table mode, prefix table names that lack a schema with the current schema (otherwise Data Pump
    // looks in the connecting user's schema: under a SYS connection business tables aren't found → ORA-31655 zero objects).
    let tables: Vec<String> = request
        .tables
        .iter()
        .map(|table| {
            if table.contains('.') || request.database.trim().is_empty() {
                table.clone()
            } else {
                format!("{}.{}", request.database.trim().to_uppercase(), table)
            }
        })
        .collect();

    let start_params = json!({
        "operationId": format!("dbx-{}", request.task_id),
        "kind": request.kind,
        "mode": request.mode,
        "directory": request.directory,
        "dumpfile": request.dumpfile,
        "logfile": request.logfile,
        "schemas": request.schemas,
        "tables": tables,
        "remapSchemaFrom": request.remap_schema_from,
        "remapSchemaTo": request.remap_schema_to,
        "tableExistsAction": request.table_exists_action,
        "compression": request.compression,
    });

    let started: Value = {
        let mut client = client.lock().await;
        // Capability gate: older agents don't know the Data Pump methods, so give an understandable error up front.
        if !client.supports_capability(AgentCapability::DatapumpV1) {
            drop(client);
            emit(failed_progress(
                &task_id,
                NOT_SUPPORTED_TAG,
                "the Oracle agent does not advertise datapump_v1; update the agent".into(),
            ));
            return;
        }
        match client
            .call_method_with_timeout::<Value>(AgentMethod::OracleDatapumpStart, start_params, Some(START_TIMEOUT))
            .await
        {
            Ok(value) => value,
            Err(error) => {
                drop(client);
                emit(failed_progress(&task_id, STATUS_TAG, error.to_string()));
                return;
            }
        }
    };

    // Failed at start (validation/precheck): map the agent reason code to a tag
    // and append the context (which directory, which role is missing) to the error details.
    if started["state"] == "failed" {
        let tag = reason_tag(started["reason"].as_str().unwrap_or(""));
        let mut detail = started["reason"].as_str().unwrap_or("start failed").to_string();
        if let Some(context) = started["context"].as_object() {
            let parts: Vec<String> = context.iter().map(|(key, value)| format!("{key}={value}")).collect();
            if !parts.is_empty() {
                detail = format!("{detail} ({})", parts.join(", "));
            }
        }
        emit(failed_progress(&task_id, tag, detail));
        let _ = client
            .lock()
            .await
            .call_method_with_timeout::<Value>(
                AgentMethod::OracleDatapumpClose,
                json!({ "operationId": started["operationId"] }),
                Some(STATUS_TIMEOUT),
            )
            .await;
        return;
    }

    let operation_id = started["operationId"].as_str().unwrap_or_default().to_string();
    // Emit a 0% Running event so the frontend enters the running state immediately.
    emit(OracleDatapumpProgress {
        task_id: task_id.clone(),
        status: "Running".into(),
        state: "running".into(),
        job_state: None,
        percent: Some(0.0),
        phase_code: None,
        error_count: None,
        error_text: None,
        elapsed_ms: Some(0),
        error: None,
    });

    loop {
        // User cancelled: tell the agent to run STOP_JOB (clean shutdown), then emit the terminal event.
        if crate::data::database_export::is_export_cancelled(&task_id).await {
            let _ = client
                .lock()
                .await
                .call_method_with_timeout::<Value>(
                    AgentMethod::OracleDatapumpStop,
                    json!({ "operationId": operation_id }),
                    Some(STATUS_TIMEOUT),
                )
                .await;
            crate::data::database_export::clear_export_cancelled(&task_id).await;
            emit(OracleDatapumpProgress {
                task_id: task_id.clone(),
                status: "Cancelled".into(),
                state: "cancelled".into(),
                job_state: None,
                percent: None,
                phase_code: None,
                error_count: None,
                error_text: None,
                elapsed_ms: None,
                error: None,
            });
            let _ = client
                .lock()
                .await
                .call_method_with_timeout::<Value>(
                    AgentMethod::OracleDatapumpClose,
                    json!({ "operationId": operation_id }),
                    Some(STATUS_TIMEOUT),
                )
                .await;
            return;
        }

        let status: Value = match client
            .lock()
            .await
            .call_method_with_timeout::<Value>(
                AgentMethod::OracleDatapumpStatus,
                json!({ "operationId": operation_id }),
                Some(STATUS_TIMEOUT),
            )
            .await
        {
            Ok(value) => value,
            Err(error) => {
                emit(failed_progress(&task_id, STATUS_TAG, error.to_string()));
                return;
            }
        };

        let progress = match snapshot_progress(&task_id, status) {
            Some(progress) => progress,
            None => {
                emit(failed_progress(&task_id, STATUS_TAG, "malformed status snapshot".into()));
                return;
            }
        };
        let done = terminal(&progress);
        emit(progress);
        if done {
            // After the terminal state, clear the agent-side entry.
            let _ = client
                .lock()
                .await
                .call_method_with_timeout::<Value>(
                    AgentMethod::OracleDatapumpClose,
                    json!({ "operationId": operation_id }),
                    Some(STATUS_TIMEOUT),
                )
                .await;
            return;
        }
        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

/// Runs one DDL/single-row query on the agent and returns the first cell.
/// DDL (CREATE/DROP DIRECTORY) uses the same execute_query channel as listing,
/// without adding an agent protocol method.
async fn agent_scalar(client: &Arc<PooledAgentClient>, sql: &str, timeout: Duration) -> Result<Option<Value>, String> {
    let params = agent_execute_query_params(sql, None, None, QueryExecutionOptions::default());
    let result: Value = client
        .lock()
        .await
        .call_method_with_timeout::<Value>(AgentMethod::ExecuteQuery, params, Some(timeout))
        .await
        .map_err(|error| error.to_string())?;
    Ok(result["rows"]
        .as_array()
        .and_then(|rows| rows.first())
        .and_then(|row| row.as_array())
        .and_then(|cells| cells.first())
        .cloned())
}

/// Identifier validation (matches the agent-side datapumpValidateName rules):
/// non-empty, ≤128, no quotes/NUL/path separators.
fn valid_directory_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 128 && !name.contains('\0') && !name.contains(['\'', '"', '/', '\\'])
}

/// Server path validation: no NUL or single quotes (it goes into a SQL string literal).
fn valid_directory_path(path: &str) -> bool {
    !path.trim().is_empty() && path.len() <= 1024 && !path.contains('\0') && !path.contains('\'')
}

/// Oracle reports ORA-01031 when CREATE/DROP ANY DIRECTORY privilege is missing;
/// detect it to give the frontend more actionable text.
fn directory_privilege_tag(raw: &str) -> &'static str {
    if raw.contains("ORA-01031") || raw.contains("ORA-00942") {
        "oracleDatapumpDirectoryPrivilegeDenied"
    } else if raw.contains("ORA-65040") {
        // CDB architecture: CREATE/DROP DIRECTORY can only run from CDB$ROOT, not inside a PDB.
        "oracleDatapumpDirectoryPdbRestricted"
    } else {
        "oracleDatapumpDirectoryCommandFailed"
    }
}

/// Creates a DIRECTORY object (only creates the "alias", doesn't touch the server file system).
/// Requires read-only clearance + CREATE ANY DIRECTORY privilege (ordinary users usually lack it,
/// so a precise hint is reported instead of a bare ORA code).
pub async fn create_oracle_datapump_directory(
    state: &Arc<AppState>,
    connection_id: &str,
    database: &str,
    name: &str,
    path: &str,
) -> Result<(), String> {
    let name = name.trim();
    let path = path.trim();
    if !valid_directory_name(name) {
        return Err("[oracleDatapumpDirectoryNameInvalid] directory name is invalid".into());
    }
    if !valid_directory_path(path) {
        return Err("[oracleDatapumpDirectoryPathInvalid] server path is invalid".into());
    }
    if connection_readonly_name(state, connection_id).await.is_some() {
        return Err(format!("[{READONLY_TAG}] connection is read-only"));
    }
    let client = oracle_agent_client(state, connection_id, database).await?;
    let sql = format!("CREATE DIRECTORY {} AS '{}'", name.to_uppercase(), path.replace('\'', "''"));
    match agent_scalar(&client, &sql, STATUS_TIMEOUT).await {
        Ok(_) => Ok(()),
        Err(raw) => {
            let tag = directory_privilege_tag(&raw);
            Err(format!("[{tag}] {raw}"))
        }
    }
}

/// Drops a DIRECTORY object. Runs a dependency precheck first: refuses when external tables reference it (listing the count),
/// so dropping the alias doesn't break external tables / scheduled jobs.
pub async fn drop_oracle_datapump_directory(
    state: &Arc<AppState>,
    connection_id: &str,
    database: &str,
    name: &str,
) -> Result<(), String> {
    let name = name.trim();
    if !valid_directory_name(name) {
        return Err("[oracleDatapumpDirectoryNameInvalid] directory name is invalid".into());
    }
    if connection_readonly_name(state, connection_id).await.is_some() {
        return Err(format!("[{READONLY_TAG}] connection is read-only"));
    }
    let client = oracle_agent_client(state, connection_id, database).await?;
    let upper = name.to_uppercase();
    let check_sql = format!(
        "SELECT COUNT(*) FROM SYS.ALL_EXTERNAL_LOCATIONS WHERE DIRECTORY_NAME = '{}'",
        upper.replace('\'', "''")
    );
    let referenced = agent_scalar(&client, &check_sql, STATUS_TIMEOUT)
        .await
        .map_err(|raw| format!("[{}] {raw}", directory_privilege_tag(&raw)))?
        .and_then(|value| value.as_i64())
        .unwrap_or(0);
    if referenced > 0 {
        return Err(format!(
            "[oracleDatapumpDirectoryInUse] {referenced} external table location(s) reference this directory"
        ));
    }
    let sql = format!("DROP DIRECTORY {}", upper);
    match agent_scalar(&client, &sql, STATUS_TIMEOUT).await {
        Ok(_) => Ok(()),
        Err(raw) => {
            let tag = directory_privilege_tag(&raw);
            Err(format!("[{tag}] {raw}"))
        }
    }
}

/// Lists DIRECTORY objects for the dialog dropdown, via the ordinary execute_query channel
/// on the agent's shared metadata pool.
pub async fn list_oracle_datapump_directories(
    state: &Arc<AppState>,
    connection_id: &str,
    database: &str,
) -> Result<Vec<OracleDatapumpDirectory>, String> {
    let client = oracle_agent_client(state, connection_id, database).await?;
    let sql = "SELECT DIRECTORY_NAME, DIRECTORY_PATH FROM SYS.ALL_DIRECTORIES ORDER BY DIRECTORY_NAME";
    let params = agent_execute_query_params(
        sql,
        Some(database).filter(|database| !database.trim().is_empty()),
        None,
        QueryExecutionOptions { max_rows: Some(1000), ..Default::default() },
    );
    let mut client = client.lock().await;
    if !client.supports_capability(AgentCapability::DatapumpV1) {
        return Err(format!("[{NOT_SUPPORTED_TAG}] the Oracle agent does not advertise datapump_v1; update the agent"));
    }
    let result: Value = client
        .call_method_with_timeout::<Value>(AgentMethod::ExecuteQuery, params, Some(STATUS_TIMEOUT))
        .await
        .map_err(|error| format!("[{STATUS_TAG}] {error}"))?;
    // The agent's execute_query returns { columns: [...], rows: [[v1, v2], ...] }.
    let mut directories = Vec::new();
    if let Some(rows) = result["rows"].as_array() {
        for row in rows {
            let cells = row.as_array();
            let name = cells.and_then(|cells| cells.first()).and_then(Value::as_str).unwrap_or_default().trim();
            if name.is_empty() {
                continue;
            }
            directories.push(OracleDatapumpDirectory {
                name: name.to_string(),
                path: cells
                    .and_then(|cells| cells.get(1))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .trim()
                    .to_string(),
            });
        }
    }
    Ok(directories)
}
