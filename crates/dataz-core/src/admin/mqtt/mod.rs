//! MQTT module: MQTT broker connection management and message subscribe/publish.
//!
//! ## Architecture
//! ```text
//! Dataz frontend (Vue)
//!     │ Tauri invoke
//!     ▼
//! src-tauri/src/commands/mqtt_cmd.rs  (Tauri command entry point)
//!     │
//!     ▼
//! crates/dataz-core/src/admin/mqtt/service.rs  (shared core logic)
//!     │
//!     ▼
//! crates/dataz-core/src/admin/mqtt/client.rs   (rumqttc client wrapper)
//!     │
//!     ▼
//! MQTT Broker (EMQX / Mosquitto / HiveMQ / ...)
//! ```

pub mod client;
pub mod service;
mod tls_key;
pub use dataz_types::mqtt as types;
