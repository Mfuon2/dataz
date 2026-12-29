//! `DBX_DEMO_MODE` guard: for public demo deployments, blocks entry points that change server state or make the server
//! connect to arbitrary endpoints. Off by default, in which case behaviour is identical to a regular deployment.
//!
//! What is blocked falls into two groups:
//! 1. The `demo_mode_gate` middleware blocks by path: credential changes (auth/setup, cloud-sync, AI
//!    provider settings), plugin/JDBC/driver installs (native sidecar processes = remote code execution), and pure
//!    probe endpoints (connection/test*, mq/nacos test-connection, tunnel-profiles/test
//!    — the body carries a full connection config, which amounts to SSRF).
//! 2. `connection/connect` is not blocked outright (demo visitors must be able to open the preset connections); instead
//!    `ensure_demo_connect_allowed` requires the connection id in the request body to be saved and its endpoint identity
//!    to match the saved value, so a forged body can't make the server dial an arbitrary host.

use std::sync::Arc;

use axum::extract::State;
use axum::http::{Method, Request, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::Json;
use dataz_core::connection::{connection_configs_session_credentials_compatible, AppState};
use dataz_core::models::connection::ConnectionConfig;

use crate::auth::middleware_api_path_suffix;
use crate::state::WebState;

pub(crate) const DEMO_CONNECT_REJECTED: &str = "Demo mode only allows connecting to the pre-configured connections";

pub fn demo_mode_from_env() -> bool {
    demo_mode_from_env_value(std::env::var("DBX_DEMO_MODE").ok().as_deref())
}

pub fn demo_mode_from_env_value(value: Option<&str>) -> bool {
    value.map(|v| matches!(v.trim().to_lowercase().as_str(), "1" | "true" | "yes" | "on")).unwrap_or(false)
}

/// Paths blocked for every method (the routes themselves register only that one method).
const BLOCKED_EXACT: &[&str] = &[
    // Visitors must not set or change the demo instance password first
    "auth/setup",
    "auth/change-password",
    // Pure probe endpoints: the body carries a full connection config and the server would dial any host
    "connection/test",
    "connection/test-info",
    "connection/parameters",
    "connection/test-ssh-tunnel",
    "mq/test-connection",
    "nacos/test-connection",
    "tunnel-profiles/test",
    // The demo connection list is read-only: overwriting the whole list would delete others' entries, and adding one amounts to SSRF
    "connection/save",
    "connection/mcp/add",
    "connection/mcp/update",
    "connection/mcp/duplicate",
    "connection/mcp/remove",
    "tunnel-profiles/save",
    // Decryption outlet for saved connection credentials
    "app-settings/config/decrypt",
    // The demo instance must not expose an MCP bearer token that can reach every connection
    "app-settings/mcp-http",
    "app-settings/mcp-http/rotate-token",
    // Reads the server's local ~/.ssh/config
    "ssh/config-hosts",
    // Writes plugin data access grants (permission for plugins to read saved connection data)
    "plugin/data/grant",
];

/// Prefixes whose non-GET requests are blocked as a family: plugin/JDBC/driver install and runtime control, and the cloud sync outbound channel.
/// GET stays allowed (store browsing, installed list, install progress).
const BLOCKED_MUTATING_PREFIXES: &[&str] = &["plugins/", "jdbc/", "agents/", "cloud-sync/"];

/// Endpoints that write AI provider settings or call out based on them (unusable without a config anyway; blocked so visitors
/// can't bring their own key and use the server as an outbound relay). Sessions, cancellation and read-only GET are unaffected.
const BLOCKED_AI_EXACT: &[&str] = &[
    "ai/config",
    "ai/provider-config",
    "ai/configs",
    "ai/default-config",
    "ai/config-item",
    "ai/chat-selection",
    "ai/complete",
    "ai/stream",
    "ai/agent-stream",
    "ai/test-connection",
    "ai/models",
    "ai/model-effort",
    // Toggle allowing the built-in AI to call plugin tools; preview starts the plugin sidecar
    "ai/plugin-tools/plugins",
    "ai/plugin-tools/preview",
];

pub(crate) fn is_demo_blocked(method: &Method, suffix: &str) -> bool {
    if BLOCKED_EXACT.contains(&suffix) {
        return true;
    }
    if method != Method::GET {
        if BLOCKED_MUTATING_PREFIXES.iter().any(|prefix| suffix.starts_with(prefix)) {
            return true;
        }
        // DELETE /ai/config/{config_id}
        if suffix.starts_with("ai/config/") {
            return true;
        }
    }
    method != Method::GET && BLOCKED_AI_EXACT.contains(&suffix)
}

pub async fn demo_mode_gate(
    State(state): State<Arc<WebState>>,
    request: Request<axum::body::Body>,
    next: Next,
) -> Response {
    if state.demo_mode {
        let suffix = middleware_api_path_suffix(request.uri().path(), &state.public_base_path);
        if suffix.is_some_and(|suffix| is_demo_blocked(request.method(), suffix)) {
            return (
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({
                    "code": "DEMO_MODE_DISABLED",
                    "message": "This operation is disabled in demo mode"
                })),
            )
                .into_response();
        }
    }
    next.run(request).await
}

/// Admission check for `/connection/connect` in demo mode: the connection must be saved, and the endpoint identity in the request body
/// must match the saved value (ignoring the password and currently selected database). Credentials resolve as usual, so preset connections'
/// stored passwords still apply.
pub(crate) async fn ensure_demo_connect_allowed(app: &AppState, config: &ConnectionConfig) -> Result<(), String> {
    let stored = app
        .storage
        .load_connections()
        .await
        .map_err(|error| format!("Failed to load connections: {error}"))?
        .into_iter()
        .find(|stored| stored.id == config.id);
    match stored {
        Some(stored) if demo_connect_endpoint_matches(&stored, config) => Ok(()),
        _ => Err(DEMO_CONNECT_REJECTED.to_string()),
    }
}

fn demo_connect_endpoint_matches(stored: &ConnectionConfig, requested: &ConnectionConfig) -> bool {
    let mut stored = stored.clone();
    let mut requested = requested.clone();
    // The stored password wins and the selected database is a per-session choice, so neither is part of the endpoint identity comparison.
    stored.save_password = false;
    requested.save_password = false;
    stored.password.clear();
    requested.password.clear();
    stored.database = None;
    requested.database = None;
    connection_configs_session_credentials_compatible(&stored, &requested)
}

#[cfg(test)]
mod tests {
    use super::{
        demo_connect_endpoint_matches, demo_mode_from_env_value, ensure_demo_connect_allowed, is_demo_blocked,
    };
    use axum::http::Method;
    use dataz_core::models::connection::ConnectionConfig;

    fn config(json: serde_json::Value) -> ConnectionConfig {
        serde_json::from_value(json).unwrap()
    }

    fn stored_config() -> ConnectionConfig {
        config(serde_json::json!({
            "id": "demo-pg",
            "name": "Demo PostgreSQL",
            "db_type": "postgres",
            "host": "demo-postgres",
            "port": 5432,
            "username": "demo",
            "password": "stored-secret",
            "database": "dvdrental",
            "save_password": true
        }))
    }

    #[test]
    fn demo_env_flag_accepts_common_truthy_spellings_only() {
        for value in ["1", "true", "TRUE", " Yes ", "on"] {
            assert!(demo_mode_from_env_value(Some(value)), "expected truthy: {value}");
        }
        for value in [None, Some(""), Some("0"), Some("false"), Some("off"), Some("demo")] {
            assert!(!demo_mode_from_env_value(value), "expected falsy: {value:?}");
        }
    }

    #[test]
    fn demo_gate_blocks_credential_plugin_and_probe_routes() {
        let blocked = [
            (Method::POST, "auth/setup"),
            (Method::POST, "auth/change-password"),
            (Method::POST, "connection/test"),
            (Method::POST, "connection/test-info"),
            (Method::POST, "connection/parameters"),
            (Method::POST, "connection/test-ssh-tunnel"),
            (Method::POST, "connection/save"),
            (Method::POST, "connection/mcp/add"),
            (Method::POST, "connection/mcp/update"),
            (Method::POST, "connection/mcp/duplicate"),
            (Method::POST, "connection/mcp/remove"),
            (Method::POST, "mq/test-connection"),
            (Method::POST, "nacos/test-connection"),
            (Method::POST, "tunnel-profiles/test"),
            (Method::POST, "tunnel-profiles/save"),
            (Method::POST, "app-settings/config/decrypt"),
            (Method::GET, "ssh/config-hosts"),
            (Method::POST, "plugins/install"),
            (Method::POST, "plugins/marketplace/install"),
            (Method::POST, "plugins/uninstall"),
            (Method::POST, "plugins/trusted-keys/save"),
            (Method::POST, "plugins/filesystem/write"),
            (Method::POST, "jdbc/plugin/install"),
            (Method::POST, "jdbc/plugin/install-local"),
            (Method::DELETE, "jdbc/drivers/maven/bundle-1"),
            (Method::POST, "agents/install"),
            (Method::POST, "agents/import-offline"),
            (Method::POST, "agents/runtime/stop"),
            (Method::POST, "cloud-sync/webdav/upload"),
            (Method::POST, "cloud-sync/snippet/save-token"),
            (Method::POST, "ai/config"),
            (Method::POST, "ai/provider-config"),
            (Method::POST, "ai/stream"),
            (Method::POST, "ai/test-connection"),
            (Method::DELETE, "ai/config/cfg-1"),
        ];
        for (method, suffix) in blocked {
            assert!(is_demo_blocked(&method, suffix), "expected blocked: {method} {suffix}");
        }
    }

    #[test]
    fn demo_gate_keeps_readonly_and_demo_core_routes_open() {
        let allowed = [
            (Method::GET, "connection/list"),
            (Method::POST, "connection/connect"),
            (Method::POST, "connection/disconnect"),
            (Method::POST, "query/execute"),
            (Method::POST, "query/cancel"),
            (Method::GET, "plugins"),
            (Method::GET, "plugins/marketplace/catalogs"),
            (Method::GET, "agents/installed"),
            (Method::GET, "agents/progress/op-1"),
            (Method::POST, "history/save"),
            (Method::DELETE, "history/entry-1"),
            (Method::POST, "saved-sql"),
            (Method::POST, "ai/conversation"),
            (Method::POST, "ai/cancel-stream"),
            (Method::GET, "ai/config"),
            (Method::POST, "app-settings/mcp-policy"),
            (Method::POST, "plugin/table-metadata"),
            (Method::POST, "migration/start"),
            (Method::POST, "database-backups"),
            (Method::POST, "schema/cache"),
            (Method::DELETE, "schema/cache-prefix"),
            (Method::POST, "redis/set-string"),
            (Method::POST, "mongo/find-documents"),
            (Method::POST, "consul/txn"),
            (Method::POST, "export/table"),
            (Method::POST, "import/preview"),
        ];
        for (method, suffix) in allowed {
            assert!(!is_demo_blocked(&method, suffix), "expected allowed: {method} {suffix}");
        }
    }

    #[test]
    fn demo_connect_endpoint_match_ignores_password_and_selected_database() {
        let stored = stored_config();
        let requested = config(serde_json::json!({
            "id": "demo-pg",
            "name": "Demo PostgreSQL",
            "db_type": "postgres",
            "host": "demo-postgres",
            "port": 5432,
            "username": "demo",
            "password": "",
            "database": "postgres",
            "save_password": true
        }));
        assert!(demo_connect_endpoint_matches(&stored, &requested));
    }

    #[test]
    fn demo_connect_endpoint_match_rejects_endpoint_and_transport_changes() {
        let stored = stored_config();

        let hijacked_host = config(serde_json::json!({
            "id": "demo-pg",
            "name": "Demo PostgreSQL",
            "db_type": "postgres",
            "host": "internal-bastion",
            "port": 5432,
            "username": "demo",
            "password": ""
        }));
        assert!(!demo_connect_endpoint_matches(&stored, &hijacked_host));

        let mut smuggled_tunnel = stored_config();
        smuggled_tunnel.password.clear();
        smuggled_tunnel.transport_layers = vec![serde_json::from_value(serde_json::json!({
            "type": "ssh",
            "id": "smuggled",
            "enabled": true,
            "host": "internal-bastion",
            "port": 22,
            "user": "root"
        }))
        .unwrap()];
        assert!(!demo_connect_endpoint_matches(&stored, &smuggled_tunnel));
    }

    #[tokio::test]
    async fn demo_connect_guard_requires_a_pool_equivalent_stored_connection() {
        let directory = tempfile::tempdir().unwrap();
        let storage =
            dataz_core::persistence::test_storage::open_unmigrated(&directory.path().join("dataz.db")).await.unwrap();
        let app = std::sync::Arc::new(dataz_core::connection::AppState::new(storage));

        let unknown = stored_config();
        let error = ensure_demo_connect_allowed(&app, &unknown).await.unwrap_err();
        assert_eq!(error, super::DEMO_CONNECT_REJECTED);

        app.storage.save_connections(&[stored_config()]).await.unwrap();

        let mut tampered = stored_config();
        tampered.host = "evil.example.com".to_string();
        assert_eq!(ensure_demo_connect_allowed(&app, &tampered).await.unwrap_err(), super::DEMO_CONNECT_REJECTED);

        let mut legitimate = stored_config();
        legitimate.password.clear();
        legitimate.database = Some("postgres".to_string());
        ensure_demo_connect_allowed(&app, &legitimate).await.unwrap();
    }

    #[tokio::test]
    async fn demo_gate_returns_forbidden_only_when_enabled() {
        use axum::routing::{get, post};

        let directory = tempfile::tempdir().unwrap();
        let storage =
            dataz_core::persistence::test_storage::open_unmigrated(&directory.path().join("dataz.db")).await.unwrap();
        let app = std::sync::Arc::new(dataz_core::connection::AppState::new(storage));
        let state = {
            let mut web_state = crate::state::WebState::for_tests(app, directory.path().to_path_buf());
            web_state.demo_mode = true;
            std::sync::Arc::new(web_state)
        };
        let router = axum::Router::new()
            .route("/api/plugins/install", post(|| async { "install" }))
            .route("/api/connection/list", get(|| async { "connections" }))
            .layer(axum::middleware::from_fn_with_state(state.clone(), super::demo_mode_gate));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let client = reqwest::Client::new();

        let blocked = client.post(format!("http://{address}/api/plugins/install")).send().await.unwrap();
        assert_eq!(blocked.status(), reqwest::StatusCode::FORBIDDEN);
        let payload = blocked.json::<serde_json::Value>().await.unwrap();
        assert_eq!(payload["code"], "DEMO_MODE_DISABLED");
        assert_eq!(payload["message"], "This operation is disabled in demo mode");

        let allowed = client.get(format!("http://{address}/api/connection/list")).send().await.unwrap();
        assert_eq!(allowed.status(), reqwest::StatusCode::OK);
        assert_eq!(allowed.text().await.unwrap(), "connections");

        server.abort();

        // With the toggle off, the same middleware lets requests through.
        let app = std::sync::Arc::new(dataz_core::connection::AppState::new(
            dataz_core::persistence::test_storage::open_unmigrated(&directory.path().join("dataz.db")).await.unwrap(),
        ));
        let state = std::sync::Arc::new(crate::state::WebState::for_tests(app, directory.path().to_path_buf()));
        let router = axum::Router::new()
            .route("/api/plugins/install", post(|| async { "install" }))
            .layer(axum::middleware::from_fn_with_state(state, super::demo_mode_gate));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let response = client.post(format!("http://{address}/api/plugins/install")).send().await.unwrap();
        assert_eq!(response.status(), reqwest::StatusCode::OK);
        assert_eq!(response.text().await.unwrap(), "install");
        server.abort();
    }
}
