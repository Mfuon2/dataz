# dataz MCP Server

Rust-powered Model Context Protocol server for [dataz](https://github.com/Mfuon2/dataz). It lets MCP-compatible AI agents inspect schemas and run safe database operations using connections configured in dataz.

[npm](https://www.npmjs.com/package/@dataz-app/mcp-server) | [Native releases](https://github.com/Mfuon2/dataz/releases?q=packages-v)

## Architecture

```text
@dataz-app/mcp-server
└── small Node.js launcher
    └── platform-specific Rust dataz-mcp binary
        └── dataz-core database and agent infrastructure
```

The MCP protocol, connection loading, SQL safety, schema access, Redis support, MongoDB shell parsing, Web backend access, and database execution are implemented in Rust. Node.js is used only by the npm launcher so existing `npm`, `npx`, and MCP client configurations continue to work.

## Features

- **18 MCP tools** for connection and database discovery, schemas, SQL, Redis, sessions, messages, and dataz UI integration
- **Precompiled native binaries** with no local Rust, Cargo, Python, or C/C++ build requirement
- **No `better-sqlite3` runtime dependency** and no Node native-addon ABI coupling
- **Local, Web, and Docker modes** using the same tool interface
- **Optional Streamable HTTP transport** protected by a bearer token, while stdio remains the default
- **Direct native execution** for supported SQL, Redis, and MongoDB connections
- **Agent/JDBC database support** through dataz agent infrastructure when the required agent and JRE are installed
- **dataz-managed access policy** with a connection allowlist and three execution modes
- **SQL, Redis, and MongoDB safety controls** that reload the policy for every request
- **Offline execution** through downloadable native binaries
- **Optional desktop integration** for opening tables and displaying query results in dataz

## Installation

### npm global install

```bash
npm install -g @dataz-app/mcp-server
```

Then configure the MCP client to run:

```json
{
  "mcpServers": {
    "dataz": {
      "command": "dataz-mcp-server"
    }
  }
}
```

### npx

No global installation is required:

```json
{
  "mcpServers": {
    "dataz": {
      "command": "npx",
      "args": ["-y", "@dataz-app/mcp-server"]
    }
  }
}
```

The npm package automatically installs the native package matching the current operating system and CPU. Do not install with `--no-optional`, because npm optional dependencies carry the platform binary.

### Native binary / offline install

Every package release publishes native archives and `SHA256SUMS` in [GitHub Releases](https://github.com/Mfuon2/dataz/releases?q=packages-v):

| Platform | Release asset | npm platform package |
| --- | --- | --- |
| macOS Apple Silicon | `dataz-mcp-darwin-arm64.tar.gz` | `@dataz-app/mcp-darwin-arm64` |
| macOS Intel | `dataz-mcp-darwin-x64.tar.gz` | `@dataz-app/mcp-darwin-x64` |
| Linux glibc ARM64 | `dataz-mcp-linux-arm64-gnu.tar.gz` | `@dataz-app/mcp-linux-arm64-gnu` |
| Linux glibc x64 | `dataz-mcp-linux-x64-gnu.tar.gz` | `@dataz-app/mcp-linux-x64-gnu` |
| Windows ARM64 | `dataz-mcp-win32-arm64.zip` | `@dataz-app/mcp-win32-arm64` |
| Windows x64 | `dataz-mcp-win32-x64.zip` | `@dataz-app/mcp-win32-x64` |

Verify the publisher attestation with authenticated GitHub CLI before extracting the archive. This example uses the Linux x64 archive.

```bash
gh attestation verify dataz-mcp-linux-x64-gnu.tar.gz --repo Mfuon2/dataz --deny-self-hosted-runners --cert-identity https://github.com/Mfuon2/dataz/.github/workflows/mcp-release.yml@refs/heads/stable &&
  tar -xzf dataz-mcp-linux-x64-gnu.tar.gz &&
  chmod +x dataz-mcp
```

Pass the downloaded ZIP to the same verification command on Windows. The
release also provides `SHA256SUMS` for checking the archive's checksum.

Configure the MCP client to run the extracted file directly:

```json
{
  "mcpServers": {
    "dataz": {
      "command": "/absolute/path/to/dataz-mcp"
    }
  }
}
```

Direct native execution does not require Node.js. GitHub package releases are intentionally not marked as the repository's latest release, so they do not replace the latest dataz desktop release.

## Requirements

### npm installation

- Node.js 18.18.0 or newer
- A supported operating system and CPU from the platform table
- npm optional dependencies enabled

### Native installation

- No Node.js or npm requirement
- Linux builds currently require glibc; Alpine/musl is not supported yet

### Database configuration

dataz MCP reads connection profiles from dataz storage. dataz does not need to remain open for native connections. However:

- the connection must already exist in dataz storage, unless it is added through `dataz_add_connection`;
- dataz Agent/JDBC databases require the matching agent, JDBC driver, and JRE to be installed;
- `dataz_open_table` and `dataz_execute_and_show` require a running dataz desktop application;
- dataz Web mode requires a reachable dataz Web server.

## Usage Examples

Ask the MCP client to:

- "List my dataz connections"
- "Show tables in the production PostgreSQL connection"
- "Describe the `orders` table"
- "Build schema context for the billing database"
- "Count orders created in the last seven days"
- "Run `INFO memory` on the Redis connection"
- "Find the latest MongoDB documents in the events collection"
- "Open the orders table in dataz"

## Tools

`dataz_list_connections` and `dataz://connections` include saved connection notes regardless of the sidebar display setting. Notes are visible to MCP clients that can access the connection; do not store passwords or other secrets in notes.

| Tool | Description |
| --- | --- |
| `dataz_list_connections` | List connections visible to the MCP session, including saved notes |
| `dataz_list_databases` | List databases available through a connection, respecting its MCP database scope |
| `dataz_add_connection` | Add a connection to dataz storage |
| `dataz_update_connection` | Update saved credentials (non-empty username and/or password) by connection ID/name, or batch-refresh matching writable in-scope connections by host (requires effective Write access) |
| `dataz_duplicate_connection` | Duplicate a dataz connection with its complete settings |
| `dataz_remove_connection` | Remove a connection from dataz storage |
| `dataz_list_tables` | List tables, views, collections, or message queue topics |
| `dataz_describe_table` | Return columns and table metadata |
| `dataz_list_routines` | List stored procedures and functions in a schema, with an optional `routine_type` filter (PROCEDURE or FUNCTION) |
| `dataz_get_routine_source` | Return the source of a stored procedure or function by name, with an optional `signature` for overloaded names |
| `dataz_get_schema_context` | Return compact schema context suitable for an AI model |
| `dataz_execute_query` | Execute SQL or a supported MongoDB shell command, returning 100 rows by default (up to 1000 with `max_rows`), with optional per-call `timeout_secs` (1–3600) |
| `dataz_query` | Run one read-only SQL statement (SELECT, SHOW, DESC/DESCRIBE, EXPLAIN or WITH), with optional per-call `timeout_secs` (1–3600); writes, DDL, multi-statement scripts, EXPLAIN ANALYZE and locking reads are rejected |
| `dataz_explain_query` | Return the dialect-aware estimated execution plan (structured summary and raw plan) for one read-only SQL query without executing it (no EXPLAIN ANALYZE), with optional `timeout_secs` (1–60) |
| `dataz_execute_batch` | Execute a SQL script containing multiple statements in one call, returning a result per statement (or a single merged result with `use_transaction` on a multi-statement script), with optional per-call `timeout_secs` (1–3600) |
| `dataz_open_session` | Open a stateful SQL query session pinned to one backend connection |
| `dataz_close_session` | Close a session and release its pinned connection resources |
| `dataz_execute_redis_command` | Execute a Redis command |
| `dataz_salesforce_current_user` | Show the Salesforce user and org behind a connection, including the "Modify All Data" flag |
| `dataz_salesforce_prepare_write` | Prepare one Salesforce record write and return a summary plus a single-use confirm token |
| `dataz_salesforce_apply_write` | Apply a prepared Salesforce write using its confirm token |
| `dataz_peek_messages` | Read Kafka topic or RabbitMQ queue messages |
| `dataz_send_message` | Send a message to a supported message queue topic |
| `dataz_open_table` | Open a table in the running dataz desktop application |
| `dataz_execute_and_show` | Execute a query and display the result in the dataz desktop application |

When connection scoping is enabled, mutating connection tools and desktop UI tools are hidden.

`dataz_execute_query` accepts an optional `max_rows` parameter (1–1000, default 100; out-of-range values are clamped, not rejected). It applies to SQL connections only: MongoDB shell commands always return at most 100 rows, and multi-statement scripts routed to the batch executor return at most 100 rows per statement.

`dataz_peek_messages` reads a Kafka topic or RabbitMQ queue in local or Web mode when `mq-admin` is enabled. Pass `connection_id` or `connection_name`, `topic` (Kafka topic or RabbitMQ queue name), and optional `count` (1–100, default 20). The tool respects MCP connection and tool scopes and `mq` toolset ceilings.

- Kafka requires **Read** access. It accepts `start_position` (`latest` by default, `earliest`, or `offset`), optional non-negative `partition`, and non-negative `offset` (required only in offset mode). It does not commit offsets.
- RabbitMQ requires **Full** access and respects read-only and production protection. When **High-risk confirmation** is enabled, dataz requires desktop approval. It accepts optional `namespace` (defaults to the connection's virtual host) and rejects `*`, `_rabbitmq`, `_flat_mq`, and Kafka-only positioning parameters.
- RabbitMQ uses AMQP `basic.get` + `nack(requeue=true)`. Messages are briefly unavailable to other consumers and can be flagged as redelivered on later deliveries. Requeueing can trigger quorum delivery limits on affected brokers. Empty queues return immediately and stream queues return an unsupported-queue-type error.
- Optional `payload_char_limit` (1–65536 characters) trims previews to fit the remaining 256 KiB JSON budget. Binary previews use complete Base64 groups. Trimming preserves message metadata and sets `payloadTruncated: true` and `payloadBytes`. The response reports broker partial reads with `incomplete` and whole-message omissions with `outputTruncated`.

`dataz_list_databases` returns only database names allowed by the selected connection's MCP database scope. `dataz_send_message` is available when message-queue support is included in the server build.

Salesforce connections take SOQL through `dataz_execute_query` and list objects through `dataz_list_tables`. `dataz_execute_batch` and `dataz_open_session` are refused: SOQL is read-only, and every call is a stateless REST request with no session to pin. A record write is a two-step confirmed operation — `dataz_salesforce_prepare_write` returns a summary plus a single-use `confirm_token` that expires after 5 minutes, a person approves that summary, and `dataz_salesforce_apply_write` sends exactly the prepared statement. Preparing needs the per-connection **Allow DML** switch in dataz Settings → MCP, which is off by default, and Salesforce cannot roll an applied write back.

## Resources

Clients that support MCP Resources can read the connection catalog and expand templates for database metadata:

| Resource URI | Description |
| --- | --- |
| `dataz://connections` | Connections visible to the current MCP scope |
| `dataz://connections/{connection_id}/databases` | Databases visible through one connection |
| `dataz://connections/{connection_id}/tables{?database,schema}` | Tables and views in an optional database/schema |
| `dataz://connections/{connection_id}/table-schema{?database,schema,table}` | Column definitions for a table; `table` is required |

Resource discovery and reads reuse the corresponding Tool allowlist plus connection, group, database, and runtime scopes. Query parameter values must be URI encoded. SQL execution and all write-capable operations remain Tools.

## Execution Modes

### Local native mode

This is the default. MCP reads dataz connection storage and executes supported connections locally in the Rust process.

Common native paths include PostgreSQL, MySQL, SQLite, compatible SQL databases, Redis standalone, and MongoDB. SSH, cluster, vendor-specific, or Agent/JDBC connections may require additional dataz infrastructure.

DuckDB runs through the standalone dataz DuckDB driver. Install it from dataz Driver Manager before using a DuckDB connection through local MCP. The MCP binary includes the sidecar client but does not bundle the DuckDB engine.

dataz connection storage defaults to:

- macOS: `~/Library/Application Support/com.dataz.app/dataz.db`
- Linux: `~/.local/share/com.dataz.app/dataz.db`
- Windows: `%APPDATA%\com.dataz.app\dataz.db`

Override the directory with `DATAZ_DATA_DIR`.

### Agent/JDBC databases

Databases such as Dameng, KingbaseES, Oracle, DB2, Hive, Trino, Snowflake, SAP HANA, and other dataz Agent profiles use dataz's Java agent infrastructure rather than a Node.js database driver.

The native npm/GitHub binary does not bundle every proprietary JDBC driver or JRE. Install the database agent through dataz first, or provide a compatible agent installation under the dataz agent directory. Availability depends on the installed driver and license terms of the database vendor.

### dataz Web / Docker mode

Set `DATAZ_WEB_URL` to use a deployed dataz Web backend instead of local desktop storage:

```json
{
  "mcpServers": {
    "dataz": {
      "command": "dataz-mcp-server",
      "env": {
        "DATAZ_WEB_URL": "https://dataz.example.com",
        "DATAZ_WEB_PASSWORD": "your-web-login-password"
      }
    }
  }
}
```

`DATAZ_WEB_PASSWORD` is the password used on the dataz Web login page. Desktop-local mode does not use it. Desktop UI tools are hidden in Web mode.

dataz Web requests honor the standard system proxy environment variables (`HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`, bypass via `NO_PROXY`); an empty value means no proxy. Proxies requiring authentication use the `http://user:pass@host:port` URL form. Extra headers can be attached via `DATAZ_WEB_HEADERS` (a JSON object, e.g. `{"Authorization":"Bearer <token>"}`) — applied to every request, including authentication. For self-signed HTTPS backends, set `DATAZ_WEB_INSECURE_SKIP_VERIFY=1` to skip certificate verification, or `DATAZ_WEB_CA_CERT` to trust a private CA (verification is on by default).

Docker and dataz Web also require the standalone DuckDB driver. Install it from Driver Manager after the first launch; when `/app/data` is persisted, the driver is stored under `/app/data/agents` and survives container upgrades.

### Native Streamable HTTP

The native server uses stdio by default. To host a local Streamable HTTP endpoint instead, start it with a bearer token:

```bash
DATAZ_MCP_HTTP_TOKEN=replace-with-a-long-random-secret dataz-mcp-server --http
```

It listens on `http://127.0.0.1:5225/mcp` by default. Configure an HTTP-capable MCP client with that URL and `Authorization: Bearer <token>`:

```json
{
  "type": "http",
  "url": "http://127.0.0.1:5225/mcp",
  "headers": {
    "Authorization": "Bearer replace-with-a-long-random-secret"
  }
}
```

The default loopback address accepts only clients on the same computer. Binding to a non-loopback address requires all of the following: `DATAZ_MCP_HTTP_ALLOW_REMOTE=1`, the `--http-allow-remote` flag, and non-empty `DATAZ_MCP_HTTP_ALLOWED_HOSTS` plus `DATAZ_MCP_HTTP_ALLOWED_ORIGINS` allowlists. Use exact public Host authorities and browser Origins.

dataz Web can host native Streamable HTTP on its existing listener, rather than opening a second port. On a single password-protected Web instance, enable it in **Settings → MCP → HTTP Service** with the public Host allowlist; the generated token is encrypted in dataz's secret store and can be rotated there. For multi-instance or deployment-managed setups, set `DATAZ_WEB_MCP_TOKEN` (or `DATAZ_WEB_MCP_TOKEN_FILE`) and `DATAZ_WEB_MCP_ALLOWED_HOSTS` in the deployment. Deployment secrets take precedence and make the page read-only. For a container published as `4225:4224`, the endpoint is `http://localhost:4225/mcp`:

```yaml
environment:
  DATAZ_WEB_MCP_TOKEN: replace-with-a-long-random-secret
  DATAZ_WEB_MCP_ALLOWED_HOSTS: localhost:4225
ports:
  - "4225:4224"
```

Clients send `Authorization: Bearer <DATAZ_WEB_MCP_TOKEN>`. Browser clients also require an exact `DATAZ_WEB_MCP_ALLOWED_ORIGINS` entry. When a reverse proxy adds a path prefix, set `DATAZ_PUBLIC_BASE_PATH`; the endpoint becomes `<base-path>/mcp`. Native HTTP and the `DATAZ_WEB_URL` stdio adapter can coexist and share the same dataz policy.

### Windows portable dataz

Point `DATAZ_DATA_DIR` at the portable `data` directory containing `dataz.db`:

```json
{
  "mcpServers": {
    "dataz": {
      "command": "dataz-mcp-server",
      "env": {
        "DATAZ_DATA_DIR": "D:\\dataz_x64-portable\\data"
      }
    }
  }
}
```

## dataz-managed MCP Policy

dataz stores one authoritative policy under **Settings → MCP** and reloads it for every request:

| Permission mode | Allowed operations |
| --- | --- |
| Read only | Queries and metadata reads |
| Data read/write | Regular inserts, effectively filtered updates/deletes, scoped MongoDB mutations, and ordinary Redis writes |
| Full access | Also permits broad updates/deletes, DDL, `TRUNCATE`, MongoDB destructive operations, and Redis `FLUSH*` |

**Allowed connections** controls which stable connection IDs MCP can list or resolve. Connection-level read-only protection, production protection, database credentials, and the allowlist remain upper bounds in every mode.

Conditions such as `WHERE TRUE`, `WHERE 1 = 1`, `_id: {$exists: true}`, complementary predicates, and opaque MongoDB filters remain high risk. Unknown Redis commands also fail closed.

Legacy connection scope variables can still narrow the dataz allowlist for existing client configurations:

```json
{
  "mcpServers": {
    "dataz-production-scope": {
      "command": "dataz-mcp-server",
      "env": {
        "DATAZ_MCP_SCOPE_CONNECTION_NAME": "production-postgres",
        "DATAZ_MCP_SCOPE_DATABASE": "analytics"
      }
    }
  }
}
```

Use `DATAZ_MCP_SCOPE_CONNECTION_ID`, comma-separated `DATAZ_MCP_SCOPE_CONNECTION_IDS`, or `DATAZ_MCP_SCOPE_CONNECTION_NAME`. ID scopes take precedence over the name scope. The scoped database is optional.

## Safety

Choose **Read only**, **Data read/write**, or **Full access** in dataz instead of placing permission flags in client configuration. Updated servers do not let `DATAZ_MCP_ALLOW_WRITES` or `DATAZ_MCP_ALLOW_DANGEROUS_SQL` widen the dataz policy. `DATAZ_MCP_ALLOW_WRITES=0` (or `false`) forces the current MCP process to be read-only, even when saved group, connection, or database permissions allow writes. This applies to both local and Web backends without modifying saved settings. A value of `1`, `true`, or an unset variable still requires authorization from the dataz policy.

When `MCP_READ_ONLY` identifies `DATAZ_MCP_ALLOW_WRITES` as the restriction, check the MCP client's launch configuration; changing dataz permissions cannot override it. Otherwise, follow the error's policy context in **dataz Settings → MCP**.

MongoDB update/delete operations require a verifiably effective filter unless Full access is enabled. Aggregation stages such as `$out` and `$merge` are treated as high-risk writes.

SQL text is not included in normal MCP errors or logged by default. Enable temporary diagnostics with `DATAZ_MCP_DEBUG_SQL=1` and disable it after troubleshooting.

## Environment Variables

| Variable | Purpose |
| --- | --- |
| `DATAZ_DATA_DIR` | Override the local dataz data directory |
| `DATAZ_SESSION_IDLE_TTL_SECS` | Stateful session idle timeout in positive whole seconds (default: `1800`). Invalid, zero, negative or unrepresentable values use the default. Applies to transaction-owned connections too; restart the MCP host after changing it. |
| `DATAZ_WEB_URL` | Use a dataz Web/Docker backend |
| `DATAZ_WEB_PASSWORD` | Authenticate to the dataz Web backend |
| `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` | Standard system proxy variables for dataz Web requests; empty value means no proxy. Auth via `http://user:pass@host:port` |
| `NO_PROXY` | Standard comma-separated bypass list for the proxy above |
| `DATAZ_WEB_HEADERS` | JSON object of extra HTTP headers for dataz Web requests, e.g. `{"Authorization":"Bearer token"}` |
| `DATAZ_WEB_INSECURE_SKIP_VERIFY` | `1`/`true` disables TLS certificate verification for self-signed backends |
| `DATAZ_WEB_CA_CERT` | PEM/DER CA file to trust for dataz Web TLS verification |
| `DATAZ_WEB_MCP_TOKEN` | Enable native dataz Web Streamable HTTP MCP with this bearer token |
| `DATAZ_WEB_MCP_TOKEN_FILE` | Read the native dataz Web MCP token from a file; cannot be combined with `DATAZ_WEB_MCP_TOKEN` |
| `DATAZ_WEB_MCP_ALLOWED_HOSTS` | Required comma-separated public Host authorities for native dataz Web MCP |
| `DATAZ_WEB_MCP_ALLOWED_ORIGINS` | Comma-separated browser Origins allowed for native dataz Web MCP |
| `DATAZ_MCP_TRANSPORT` | `stdio` (default) or `streamable-http` for the native server |
| `DATAZ_MCP_HTTP_HOST` | Native HTTP bind address (default: `127.0.0.1`) |
| `DATAZ_MCP_HTTP_PORT` | Native HTTP bind port (default: `5225`) |
| `DATAZ_MCP_HTTP_PATH` | Native HTTP endpoint path (default: `/mcp`) |
| `DATAZ_MCP_HTTP_TOKEN` | Bearer token required by native Streamable HTTP |
| `DATAZ_MCP_HTTP_TOKEN_FILE` | Read the native HTTP bearer token from a file; cannot be combined with `DATAZ_MCP_HTTP_TOKEN` |
| `DATAZ_MCP_HTTP_ALLOW_REMOTE` | Set to `1` together with `--http-allow-remote` before a non-loopback bind is allowed |
| `DATAZ_MCP_HTTP_ALLOWED_HOSTS` | Required Host authority allowlist for a non-loopback native bind |
| `DATAZ_MCP_HTTP_ALLOWED_ORIGINS` | Required browser Origin allowlist for a non-loopback native bind |
| `DATAZ_MCP_ALLOW_WRITES` | `0`/`false` forces the current run to be read-only; `1`/`true` never widens dataz permissions |
| `DATAZ_MCP_SCOPE_CONNECTION_ID` | Compatibility scope for one connection ID |
| `DATAZ_MCP_SCOPE_CONNECTION_IDS` | Compatibility scope for multiple connection IDs |
| `DATAZ_MCP_SCOPE_CONNECTION_NAME` | Restrict tools to one connection name |
| `DATAZ_MCP_SCOPE_DATABASE` | Restrict tools to one database |
| `DATAZ_MCP_DEBUG_SQL` | Include SQL in temporary diagnostics |
| `DATAZ_MCP_BINARY` | Override the native binary used by the npm launcher |

## Troubleshooting

### Optional platform package was not installed

Reinstall without `--no-optional`:

```bash
npm uninstall -g @dataz-app/mcp-server
npm install -g @dataz-app/mcp-server@latest
```

Verify the current Node platform:

```bash
node -p 'process.platform + "-" + process.arch'
```

### Unsupported Linux distribution

The published Linux packages target glibc. Alpine Linux uses musl by default and is not currently supported.

### `dataz.db` cannot be found

Set `DATAZ_DATA_DIR` to the directory containing `dataz.db`, not to the database file itself.

### Desktop action says dataz is not running

Database queries can run without the desktop application when the connection is supported locally. `dataz_open_table` and `dataz_execute_and_show` intentionally require dataz desktop to be running.

### Agent/JDBC database cannot start

Open dataz Driver Manager and install/update the matching database agent and JRE. The standalone MCP binary does not redistribute every proprietary JDBC driver.

### `better-sqlite3` or Node ABI error

The Rust MCP runtime does not depend on `better-sqlite3`. This error normally indicates an older MCP version or the separate TypeScript-based `@dataz-app/cli` package. Upgrade MCP with:

```bash
npm install -g @dataz-app/mcp-server@latest
```

## Development

Run the Rust server from source:

```bash
cargo run -p dataz-mcp --no-default-features
```

Run tests:

```bash
cargo test -p dataz-mcp --no-default-features
pnpm --filter @dataz-app/mcp-server test
```

Build a release binary:

```bash
cargo build --release -p dataz-mcp --no-default-features
```

## dataz CLI

`@dataz-app/cli` is a separate terminal-oriented package and currently remains TypeScript/Node.js based:

```bash
npm install -g @dataz-app/cli
dataz connections list --json
dataz query local "select 1" --json
```

See the [CLI README](../cli/README.md).

## License

Apache-2.0
