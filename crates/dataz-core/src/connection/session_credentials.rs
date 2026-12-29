//! Run-time session credential store.
//!
//! Temporarily keeps the main password of `save_password=false` connections for the current process, so manual actions,
//! editor SQL, AI tools, metadata requests and pool rebuilds can all reuse the password entered first,
//! without prompting again.
//!
//! Separate from the persistent secret store ([`crate::connection_secrets::FileSecretStore`]):
//! the persistent layer keeps "saved passwords" (save_password=true); this store only keeps "temporary passwords for this run"
//! (save_password=false, lost on process exit, never written to disk).
//!
//! Constraints:
//! - Exists only in Rust process memory and is lost when the process exits;
//! - Never written to SQLite, cloud sync exports, logs or any disk storage;
//! - [`fmt::Debug`] only shows the credential count, never the owner, connection ID or password, so debug logs and error text can't leak them.
//!
//! # Multi-session isolation (web)
//!
//! Credentials are keyed by `(owner_scope, connection_id)`: the desktop (Tauri) uses the empty string as
//! owner; the web uses the authenticated session token as owner, so different login sessions can't reuse each other's temporary
//! passwords, and logout only clears the current session's credentials ([`SessionCredentialStore::clear_owner`]).
//!
//! The owner is injected at the request boundary via [`tokio::task_local`] (see [`with_credential_owner`] /
//! [`current_credential_owner`]), so pool creation deep inside dataz-core doesn't need the owner threaded
//! through every function signature. Calls without an injected owner (desktop, background tasks) use the empty owner, which is naturally
//! isolated from any web session credentials; even if a background task loses the owner, the key mismatch makes it "fail closed"
//! (no session password can be read), so nothing leaks across sessions.

use std::collections::HashMap;
use std::fmt;
use std::future::Future;
use std::sync::RwLock;

/// Owner scope used by the desktop (Tauri): no authenticated sessions, single user.
pub const DESKTOP_OWNER: &str = "";

#[derive(Clone, Eq, Hash, PartialEq)]
struct CredentialKey {
    owner_scope: String,
    connection_id: String,
}

impl CredentialKey {
    fn new(owner_scope: &str, connection_id: &str) -> Self {
        Self { owner_scope: owner_scope.to_string(), connection_id: connection_id.to_string() }
    }
}

#[derive(Clone, Eq, Hash, PartialEq)]
struct PurposeCredentialKey {
    credential: CredentialKey,
    purpose: String,
}

impl PurposeCredentialKey {
    fn new(owner_scope: &str, connection_id: &str, purpose: &str) -> Self {
        Self { credential: CredentialKey::new(owner_scope, connection_id), purpose: purpose.to_string() }
    }
}

struct SessionCredential {
    password: String,
    generation: u64,
}

#[derive(Default)]
struct SessionCredentialState {
    credentials: HashMap<CredentialKey, SessionCredential>,
    purpose_credentials: HashMap<PurposeCredentialKey, SessionCredential>,
    pool_credential_owners: HashMap<String, String>,
    next_generation: u64,
}

pub struct SessionCredentialWriteToken {
    key: CredentialKey,
    generation: u64,
}

pub struct PurposeSessionCredentialWriteToken {
    key: PurposeCredentialKey,
    generation: u64,
}

/// The authenticated session scope of the current request (web session token / empty string on desktop).
///
/// Injected at the request boundary by the web auth middleware via [`with_credential_owner`]; when not injected (desktop,
/// background tasks, paths not covered by the middleware) returns `None`, and callers use the empty owner.
pub fn current_credential_owner() -> Option<String> {
    CREDENTIAL_OWNER.try_get().ok().flatten()
}

/// Sets the credential owner scope for the whole execution of a future.
///
/// The web auth middleware wraps downstream handlers with it, so everything inside the request task (including awaited pool creation)
/// can read the current session owner. Calls not wrapped by this function (desktop, standalone background tasks) are equivalent to
/// the empty owner.
pub async fn with_credential_owner<F, T>(owner_scope: Option<String>, future: F) -> T
where
    F: Future<Output = T>,
{
    CREDENTIAL_OWNER.scope(owner_scope, future).await
}

tokio::task_local! {
    static CREDENTIAL_OWNER: Option<String>;
}

/// In-memory session credential store: `(owner_scope, connection_id) -> password`.
#[derive(Default)]
pub struct SessionCredentialStore {
    state: RwLock<SessionCredentialState>,
}

impl SessionCredentialStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// Records the password entered for a no-save connection during this run.
    ///
    /// An empty password is a no-op (neither overwrites nor deletes existing credentials); deletion only happens explicitly via [`Self::remove`]
    /// ("disconnect and forget this password"). That way building a pool with an empty-password config after a successful connect
    /// doesn't accidentally clear the recorded credential.
    pub fn set(&self, owner_scope: &str, connection_id: &str, password: &str) -> Option<SessionCredentialWriteToken> {
        if password.is_empty() {
            return None;
        }
        let mut state = self.state.write().unwrap_or_else(|error| error.into_inner());
        state.next_generation = state.next_generation.checked_add(1).expect("session credential generation overflow");
        let key = CredentialKey::new(owner_scope, connection_id);
        let generation = state.next_generation;
        state.credentials.insert(key.clone(), SessionCredential { password: password.to_string(), generation });
        Some(SessionCredentialWriteToken { key, generation })
    }

    /// Reads the temporary password for this run under an owner scope; returns `None` if absent.
    pub fn get(&self, owner_scope: &str, connection_id: &str) -> Option<String> {
        let state = self.state.read().unwrap_or_else(|error| error.into_inner());
        state.credentials.get(&CredentialKey::new(owner_scope, connection_id)).map(|entry| entry.password.clone())
    }

    /// Stores an additional transient secret for a connection-specific purpose.
    pub fn set_for_purpose(&self, owner_scope: &str, connection_id: &str, purpose: &str, password: &str) {
        let _ = self.set_for_purpose_with_token(owner_scope, connection_id, purpose, password);
    }

    /// Stores a purpose-specific secret and returns a token that can roll back
    /// this exact write without deleting a newer concurrent value.
    pub fn set_for_purpose_with_token(
        &self,
        owner_scope: &str,
        connection_id: &str,
        purpose: &str,
        password: &str,
    ) -> Option<PurposeSessionCredentialWriteToken> {
        if purpose.is_empty() || password.is_empty() {
            return None;
        }
        let mut state = self.state.write().unwrap_or_else(|error| error.into_inner());
        state.next_generation = state.next_generation.checked_add(1).expect("session credential generation overflow");
        let key = PurposeCredentialKey::new(owner_scope, connection_id, purpose);
        let generation = state.next_generation;
        state.purpose_credentials.insert(key.clone(), SessionCredential { password: password.to_string(), generation });
        Some(PurposeSessionCredentialWriteToken { key, generation })
    }

    pub fn get_for_purpose(&self, owner_scope: &str, connection_id: &str, purpose: &str) -> Option<String> {
        let state = self.state.read().unwrap_or_else(|error| error.into_inner());
        state
            .purpose_credentials
            .get(&PurposeCredentialKey::new(owner_scope, connection_id, purpose))
            .map(|entry| entry.password.clone())
    }

    /// Whether a temporary password for this run exists under an owner scope.
    pub fn has(&self, owner_scope: &str, connection_id: &str) -> bool {
        self.get(owner_scope, connection_id).is_some()
    }

    /// Clears the temporary password under an owner scope (connection deleted / "disconnect and forget this password").
    pub fn remove(&self, owner_scope: &str, connection_id: &str) {
        let mut state = self.state.write().unwrap_or_else(|error| error.into_inner());
        state.credentials.remove(&CredentialKey::new(owner_scope, connection_id));
        state.purpose_credentials.retain(|key, _| {
            key.credential.owner_scope != owner_scope || key.credential.connection_id != connection_id
        });
    }

    /// Deletes only if the given write is still the current value; used to roll back failed connects so an old attempt can't delete a newer password.
    pub fn remove_if_current(&self, token: &SessionCredentialWriteToken) -> bool {
        let mut state = self.state.write().unwrap_or_else(|error| error.into_inner());
        let is_current =
            state.credentials.get(&token.key).is_some_and(|credential| credential.generation == token.generation);
        if is_current {
            state.credentials.remove(&token.key);
        }
        is_current
    }

    pub fn remove_purpose_if_current(&self, token: &PurposeSessionCredentialWriteToken) -> bool {
        let mut state = self.state.write().unwrap_or_else(|error| error.into_inner());
        let is_current = state
            .purpose_credentials
            .get(&token.key)
            .is_some_and(|credential| credential.generation == token.generation);
        if is_current {
            state.purpose_credentials.remove(&token.key);
        }
        is_current
    }

    /// Clears all credentials under an owner scope (web logout / login session expired), without affecting other
    /// login sessions' credentials.
    pub fn clear_owner(&self, owner_scope: &str) {
        let mut state = self.state.write().unwrap_or_else(|error| error.into_inner());
        state.credentials.retain(|key, _| key.owner_scope != owner_scope);
        state.purpose_credentials.retain(|key, _| key.credential.owner_scope != owner_scope);
    }

    /// When a global connection config is edited, deleted or its ID reused, atomically clears every owner's temporary credentials and
    /// all pool owner markers for that connection, so old passwords or pools can't leak into the new connection definition.
    pub fn clear_connection(&self, connection_id: &str) {
        let mut state = self.state.write().unwrap_or_else(|error| error.into_inner());
        state.credentials.retain(|key, _| key.connection_id != connection_id);
        state.purpose_credentials.retain(|key, _| key.credential.connection_id != connection_id);
        let pool_prefix = format!("{connection_id}:");
        state
            .pool_credential_owners
            .retain(|pool_key, _| pool_key != connection_id && !pool_key.starts_with(&pool_prefix));
    }

    /// Clears all session credentials (fallback before desktop exit; full web instance reset).
    pub fn clear(&self) {
        let mut state = self.state.write().unwrap_or_else(|error| error.into_inner());
        state.credentials.clear();
        state.purpose_credentials.clear();
    }

    pub fn record_pool_owner(&self, pool_key: &str, owner_scope: &str) {
        let mut state = self.state.write().unwrap_or_else(|error| error.into_inner());
        state.pool_credential_owners.insert(pool_key.to_string(), owner_scope.to_string());
    }

    pub fn pool_owner_mismatch(&self, pool_key: &str, owner_scope: &str) -> bool {
        let state = self.state.read().unwrap_or_else(|error| error.into_inner());
        state.pool_credential_owners.get(pool_key).is_none_or(|recorded| recorded != owner_scope)
    }

    pub fn has_pool_owner(&self, pool_key: &str) -> bool {
        let state = self.state.read().unwrap_or_else(|error| error.into_inner());
        state.pool_credential_owners.contains_key(pool_key)
    }

    pub fn remove_pool_owners(&self, pool_keys: &[String]) {
        let mut state = self.state.write().unwrap_or_else(|error| error.into_inner());
        for pool_key in pool_keys {
            state.pool_credential_owners.remove(pool_key);
        }
    }

    pub fn clear_pool_owners(&self) {
        let mut state = self.state.write().unwrap_or_else(|error| error.into_inner());
        state.pool_credential_owners.clear();
    }

    fn credential_count(&self) -> usize {
        let state = self.state.read().unwrap_or_else(|error| error.into_inner());
        state.credentials.len() + state.purpose_credentials.len()
    }
}

impl fmt::Debug for SessionCredentialStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SessionCredentialStore").field("credential_count", &self.credential_count()).finish()
    }
}

#[cfg(test)]
mod tests {
    use super::SessionCredentialStore;
    use std::sync::{Arc, Barrier};

    #[test]
    fn set_get_has_round_trip() {
        let store = SessionCredentialStore::new();
        assert!(!store.has("", "conn-a"));
        assert_eq!(store.get("", "conn-a"), None);

        let _ = store.set("", "conn-a", "s3cret");
        assert!(store.has("", "conn-a"));
        assert_eq!(store.get("", "conn-a").as_deref(), Some("s3cret"));
    }

    #[test]
    fn set_with_empty_password_is_noop_and_keeps_existing() {
        let store = SessionCredentialStore::new();
        let _ = store.set("", "conn-a", "s3cret");
        let empty_write = store.set("", "conn-a", "");
        assert!(empty_write.is_none());
        assert_eq!(store.get("", "conn-a").as_deref(), Some("s3cret"));
    }

    #[test]
    fn remove_clears_credential() {
        let store = SessionCredentialStore::new();
        let _ = store.set("", "conn-a", "s3cret");
        store.remove("", "conn-a");
        assert!(!store.has("", "conn-a"));
        assert_eq!(store.get("", "conn-a"), None);
    }

    #[test]
    fn clear_removes_all_credentials() {
        let store = SessionCredentialStore::new();
        let _ = store.set("", "conn-a", "secret-a");
        let _ = store.set("", "conn-b", "secret-b");
        store.clear();
        assert!(!store.has("", "conn-a"));
        assert!(!store.has("", "conn-b"));
        assert_eq!(store.get("", "conn-a"), None);
    }

    #[test]
    fn credentials_are_isolated_by_connection_id() {
        let store = SessionCredentialStore::new();
        let _ = store.set("", "conn-a", "secret-a");
        let _ = store.set("", "conn-b", "secret-b");
        assert_eq!(store.get("", "conn-a").as_deref(), Some("secret-a"));
        assert_eq!(store.get("", "conn-b").as_deref(), Some("secret-b"));
        store.remove("", "conn-a");
        assert_eq!(store.get("", "conn-a"), None);
        assert_eq!(store.get("", "conn-b").as_deref(), Some("secret-b"));
    }

    #[test]
    fn credentials_are_isolated_by_owner_scope() {
        let store = SessionCredentialStore::new();
        let _ = store.set("token-x", "conn-a", "x-secret");
        let _ = store.set("token-y", "conn-a", "y-secret");
        // The same connection is invisible across different login sessions.
        assert_eq!(store.get("token-x", "conn-a").as_deref(), Some("x-secret"));
        assert_eq!(store.get("token-y", "conn-a").as_deref(), Some("y-secret"));
        // Desktop (empty owner) is isolated from every session token.
        assert!(!store.has("", "conn-a"));
        assert!(!store.has("token-z", "conn-a"));
    }

    #[test]
    fn clear_owner_only_removes_that_sessions_credentials() {
        let store = SessionCredentialStore::new();
        let _ = store.set("token-x", "conn-a", "x-secret");
        let _ = store.set("token-y", "conn-a", "y-secret");
        let _ = store.set("token-y", "conn-b", "y2-secret");
        store.clear_owner("token-y");
        // Y logging out only clears Y's credentials; X and the desktop are unaffected.
        assert!(!store.has("token-y", "conn-a"));
        assert!(!store.has("token-y", "conn-b"));
        assert!(store.has("token-x", "conn-a"));
    }

    #[test]
    fn purpose_credentials_follow_owner_and_connection_cleanup() {
        let store = SessionCredentialStore::new();
        store.set_for_purpose("token-x", "conn-a", "nacos-primary", "new-secret");
        store.set_for_purpose("token-y", "conn-a", "nacos-primary", "other-secret");

        assert_eq!(store.get_for_purpose("token-x", "conn-a", "nacos-primary").as_deref(), Some("new-secret"));
        assert_eq!(store.get_for_purpose("token-y", "conn-a", "nacos-primary").as_deref(), Some("other-secret"));
        store.clear_owner("token-x");
        assert_eq!(store.get_for_purpose("token-x", "conn-a", "nacos-primary"), None);
        store.clear_connection("conn-a");
        assert_eq!(store.get_for_purpose("token-y", "conn-a", "nacos-primary"), None);
    }

    #[test]
    fn stale_purpose_write_token_cannot_remove_newer_credential() {
        let store = SessionCredentialStore::new();
        let first = store.set_for_purpose_with_token("token-x", "conn-a", "nacos-console", "first-secret").unwrap();
        let second = store.set_for_purpose_with_token("token-x", "conn-a", "nacos-console", "second-secret").unwrap();

        assert!(!store.remove_purpose_if_current(&first));
        assert_eq!(store.get_for_purpose("token-x", "conn-a", "nacos-console").as_deref(), Some("second-secret"));
        assert!(store.remove_purpose_if_current(&second));
        assert_eq!(store.get_for_purpose("token-x", "conn-a", "nacos-console"), None);
    }

    #[test]
    fn debug_output_hides_password_values() {
        let store = SessionCredentialStore::new();
        let _ = store.set("session-token-sensitive", "connection-sensitive", "super-secret-value");
        let debug = format!("{store:?}");
        assert!(debug.contains("credential_count: 1"));
        assert!(!debug.contains("session-token-sensitive"));
        assert!(!debug.contains("connection-sensitive"));
        assert!(!debug.contains("super-secret-value"));
    }

    #[test]
    fn clear_connection_removes_all_owners_and_pool_owner_state() {
        let store = SessionCredentialStore::new();
        let _ = store.set("token-x", "conn-a", "x-secret");
        let _ = store.set("token-y", "conn-a", "y-secret");
        let _ = store.set("token-y", "conn-b", "other-secret");
        store.record_pool_owner("conn-a", "token-x");
        store.record_pool_owner("conn-a:analytics", "token-y");
        store.record_pool_owner("conn-b", "token-y");

        store.clear_connection("conn-a");

        assert!(!store.has("token-x", "conn-a"));
        assert!(!store.has("token-y", "conn-a"));
        assert!(store.has("token-y", "conn-b"));
        assert!(!store.has_pool_owner("conn-a"));
        assert!(!store.has_pool_owner("conn-a:analytics"));
        assert!(store.pool_owner_mismatch("conn-a", "token-z"));
        assert!(store.pool_owner_mismatch("conn-a:analytics", "token-z"));
        assert!(store.has_pool_owner("conn-b"));
        assert!(store.pool_owner_mismatch("conn-b", "token-z"));
    }

    #[test]
    fn stale_write_token_cannot_remove_newer_credential() {
        let store = Arc::new(SessionCredentialStore::new());
        let first_write_done = Arc::new(Barrier::new(2));
        let second_write_done = Arc::new(Barrier::new(2));
        let attempt_store = store.clone();
        let attempt_first_write_done = first_write_done.clone();
        let attempt_second_write_done = second_write_done.clone();

        let attempt_a = std::thread::spawn(move || {
            let token = attempt_store.set("token-x", "conn-a", "attempt-a-password").unwrap();
            attempt_first_write_done.wait();
            attempt_second_write_done.wait();
            assert!(!attempt_store.remove_if_current(&token));
        });

        first_write_done.wait();
        let _attempt_b_token = store.set("token-x", "conn-a", "attempt-b-password").unwrap();
        second_write_done.wait();
        attempt_a.join().unwrap();

        assert_eq!(store.get("token-x", "conn-a").as_deref(), Some("attempt-b-password"));
    }
}
