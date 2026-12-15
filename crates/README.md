# Crates

Rust crates for Dataz live here.

## Directories

- `dataz-core/` - application orchestration: connections, queries, schema operations, data workflows, AI tools, administration, persistence, safety, and host services.
- `dataz-types/` - shared connection, query, metadata, and serialization contracts; generated database identities.
- `dataz-sql/` - SQL parsing, dialects, analysis, risk classification, DDL/DML generation, and schema diff planning.
- `dataz-drivers/` - native database adapters, database Agents, tunnels, execution budgets, and driver lifecycle.
- `dataz-formats/` - data formatting and file encoders, independent of database connections.
- `dataz-ai-provider/` - AI provider clients, CLI adapters, streaming, and token usage.
- `dataz-plugin-runtime/` - plugin packages, signatures, marketplace, subprocess sessions, and host requests.
- `dataz-platform/` - shared process, path, proxy, download, version, and host-prompt primitives.
- `dataz-web/` - the Docker/web backend service binary published as `dataz-web`.
- `dataz-cli/` - the command-line application.
- `dataz-mcp/` - the MCP service library and binary.
- `dataz-sqlite-worker/` - the isolated SQLite file-host worker and protocol.

The workspace root is defined in the repository-level `Cargo.toml`.

See [ARCHITECTURE.md](ARCHITECTURE.md) for dependency rules, compatibility exports, feature selection, and validation commands.
