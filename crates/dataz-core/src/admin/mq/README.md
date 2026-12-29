# Message Queue Admin Module

Rust implementation of the Apache Pulsar admin API.

## Module layout

```
mq/
├── mod.rs              - MqAdminRegistry
├── types.rs            - type definitions
├── auth.rs             - authentication (OAuth2 cache)
├── config.rs           - config parsing
├── port.rs             - MessageQueueAdmin trait
├── service.rs          - service-layer functions
└── adapters/
    ├── pulsar.rs       - Pulsar
    ├── kafka.rs        - Kafka (Java agent)
    ├── rabbitmq.rs     - RabbitMQ (Go native agent)
    ├── rocketmq.rs     - RocketMQ (Go native agent)
    └── pulsar_version.rs - version detection
```

## Core trait

```rust
#[async_trait]
pub trait MessageQueueAdmin: Send + Sync {
    async fn list_tenants(&self) -> Result<Vec<TenantInfo>, String>;
    async fn list_namespaces(&self, tenant: &str) -> Result<Vec<NamespaceInfo>, String>;
    async fn list_topics(&self, ns: &NamespaceRef, opts: ListTopicsOpts) -> Result<Vec<TopicInfo>, String>;
    // ... 45 more methods
}
```

## Example

```rust
// With an SSH/proxy transport layer, AppState rewrites the admin URL to the local forwarding endpoint.
let config = state.mq_admin_config_for_connection(&connection.id, &connection).await?;

let adapter = state.mq_registry.get_or_build_config(&connection.id, config).await?;
let tenants = adapter.list_tenants().await?;
```

Application code should normally reuse the `mq_*_core` functions in `service.rs`, and only use `MqAdminRegistry` directly when it needs to combine the lower-level operations.

## Feature Flag

```toml
[features]
default = ["mq-admin"]
mq-admin = []
```

## Documentation

See `docs/mq-index.md` for full documentation.
