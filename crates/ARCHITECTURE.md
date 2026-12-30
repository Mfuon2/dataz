# Dataz Rust module boundaries

## Dependency direction

`dataz-core` is the application orchestration layer and no longer holds every low-level implementation. Desktop, Web, CLI and MCP
still go through core for connections, queries, import/export and other business logic; standalone tools can use the lower crates directly.

```text
desktop / web / cli / mcp
            │
         dataz-core
            ├── dataz-drivers ── dataz-sql ── dataz-types
            │       ├── dataz-types
            │       ├── dataz-platform
            │       └── dataz-sqlite-worker (protocol, no runtime defaults)
            ├── dataz-plugin-runtime ── dataz-types + dataz-platform
            ├── dataz-ai-provider ── dataz-platform
            ├── dataz-formats
            ├── dataz-sql / dataz-types
            └── dataz-platform
```

Lower crates must not depend back on core, including build and dev dependencies. Tests that span layers live in
`dataz-core/tests/`, so testing never pulls database connections into the SQL, type or format crates.
`scripts/core-architecture.test.mjs` checks workspace dependencies, feature forwarding, source ownership,
build inputs and frontend test import paths; the CI Rust check runs this guard.

## Ownership

| Crate | Owns | Must not pull in |
| --- | --- | --- |
| `dataz-types` | Connection config, database identity, query and metadata DTOs, JS-safe JSON, MQTT/GridFS data records | Connection pools, application state, driver SDKs |
| `dataz-sql` | Parsing, dialect registry and loading, SQL risk, DDL/DML, schema diff plans | Query execution, credentials, core business logic |
| `dataz-drivers` | Native drivers, tunnels, JDBC/agent runtime and distribution, timeouts and cancellation, SQLite metadata reads | Import/migration orchestration, application config persistence |
| `dataz-formats` | CSV/XLSX/text/time formats and ZIP encoding | Database requests, connection management |
| `dataz-ai-provider` | Model and CLI adapters, streaming protocols, events and token usage | Database tool execution and the agent business loop |
| `dataz-plugin-runtime` | Manifests, signing and installation, Marketplace, child-process sessions and host requests | Database driver implementations, core application state |
| `dataz-platform` | Processes, paths, proxies, downloads, version comparison and the shared user prompt gateway | Database identity and business rules |

`dataz-sql` loads and watches dialect files, so it is not entirely I/O-free; the boundary is "no database business logic".
Capabilities such as the platform's `host-prompts` and `downloads` and the type crate's `mq-admin` are opt-in,
so consumers that only need types or pure formats do not load drivers or the application layer by accident.

## Core business directories

```text
dataz-core/src/
  lib.rs          public modules and legacy API re-exports
  connection/     connection routing, credentials, runtime config, JDBC config, task supervision
  query/          query orchestration, cancellation, document/Redis/HBase operations, transactions and object cache
  schema/         metadata orchestration, runtime SQLite table rebuilds
  data/           import/export, migration, compare, backup, document and script workflows
  ai/             database agent loop, tools, explanations, templates and MCP policy
  admin/          Nacos, Consul, MQ, MQTT
  persistence/    local storage, history, saved SQL, config and cloud sync
  safety/         production safety, write unlocks and risk indicators
  host/           updates, changelog and external app integration
  db/             driver compatibility re-exports and Cloudflare D1 business interface overrides
```

The directories hold the real implementation; `#[path]` is not used to dress old root files up as new directories. Existing but
undeclared experimental files are not enabled by the move.

Cloudflare D1 bulk import depends on migration logic and stays in `data/cloudflare_d1/`; the HTTP driver,
SQL limits and lexing live in drivers. SQLite table rebuild execution stays in core; SQL generation lives in sql.
CSV export orchestration for database queries stays in core; CSV encoding lives in formats.

## Compatibility

- The existing `dataz_core::models`, `dataz_core::types`, `dataz_core::db`, `dataz_core::sql*`,
  `dataz_core::ai`, `dataz_core::plugins` and business module paths remain available through re-exports.
- DTOs, connection pools, prompt requests and plugin types are not duplicated; old paths and new crates share the same type identity.
  The `public_api_compatibility` test covers these cross-layer identities.
- Protocols, serialized fields, default config, database semantics, install directories and process lifecycles do not change with the move.
  Existing tests moved with their implementation; cross-layer tests that depend on core moved to the core integration test directory.
- `test-support` only provides the existing stubs/test hooks, enabled through a dev-dependency and never in production dependencies.
- Log targets and Rust debug type names derived from module paths change with the crate/directory. A custom
  `RUST_LOG=dataz_core=debug` does not cover the new crates; add targets such as
  `dataz_drivers=debug,dataz_sql=debug,dataz_plugin_runtime=debug,dataz_ai_provider=debug,dataz_platform=debug`.
  The default desktop log level and the Web default filter are unchanged.

## Features and resources

core keeps its original default feature set and forwards
`duckdb-sidecar`, `dynamodb`, `mq-admin`, `openapi` and SQLite capabilities to the crates that implement them.
`sqlite-bundled`, `sqlite-sqlcipher` and `sqlite-multiple-ciphers` are alternative SQLite
backends; do not replace tests of valid combinations with workspace `--all-features`.

- `dataz-types/build.rs` consumes `plugins/connection-types/`.
- `dataz-sql/build.rs` consumes `plugins/dialects/`.
- The Pi MCP bridge ships with the AI provider; the Agent v2 protocol JSON ships with drivers and is checked against the Java resource.
- The JS/CSS for database documentation export is still in `dataz-core/assets/`, generated by `pnpm build:docs-export`.
- The Docker dependency cache stage must include every workspace manifest and stub, and the real build stage
  must include the dialect and connection type directories. Nix keeps the whole repository as source input.

## Verification

Do not start database/engine or Docker instances locally. Unit tests use in-memory SQLite and local protocol simulators;
real database verification reuses dedicated test instances on the SSH test server, reached through an SSH tunnel.
Linux file permission regression tests must run as a non-root user; root bypasses directory write permissions and
invalidates the test's premise. Exclude localhost from the test process's proxy so local HTTP simulator requests are not forwarded.

Rust unit and integration tests use `cargo nextest run`; CI pins nextest `0.9.137`.
On first use run `cargo install cargo-nextest --locked --version 0.9.137`.
Doc tests still run separately with `cargo test --doc`; `make cargo-test-fast` runs nextest
and then doc tests, keeping the local configuration that skips DuckDB and enables bundled SQLite.

```sh
pnpm test:architecture
cargo check -p dataz-core --no-default-features --all-targets

env -u DOCKER_CONTEXT \
  DOCKER_HOST=unix:///tmp/dbx-disabled-docker.sock \
  RUST_MIN_STACK=33554432 \
  cargo nextest run -p dataz-core -p dataz-drivers -p dataz-sql \
    -p dataz-types -p dataz-formats -p dataz-platform \
    -p dataz-ai-provider -p dataz-plugin-runtime \
    --no-default-features --features dataz-core/sqlite-bundled --lib --no-fail-fast

cargo nextest run -p dataz-core --no-default-features --features sqlite-bundled \
  --test public_api_compatibility --test connection_url_compatibility --no-fail-fast
```

Delivery verification should also cover the desktop/Web/CLI/MCP consumers, valid feature combinations, frontend type and source contracts,
agent install/recovery, and remote database queries/metadata/import/export. `#[ignore]` live tests need the
test environment variables they declare; live cases that did not run do not count as passing. Do not describe static build input checks as
built Docker/Nix images, or passing unit tests as every database version having been tested for real.

The direct benefit of the split is dependency boundaries, implementation ownership and regression scope that can be checked independently; gains in
compile time, memory or runtime speed need same-environment benchmarks and cannot be inferred from the directory split alone.
