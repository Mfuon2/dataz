# dataz CLI

Command line interface for dataz database connections, schema inspection, safe queries, and prompt-ready schema context.

## Install

### npm

```bash
npm install -g @dataz-app/cli
```

### Homebrew

```bash
brew install Mfuon2/tap/dataz-cli
```

The npm package installs the native CLI for the current platform automatically. Node.js 18.18.0 or newer is only needed for the npm launcher; direct native distributions do not require Node.js.

### Native downloads

The `packages-v*` GitHub Release also provides standalone native CLI archives:

| Platform | Archive |
| --- | --- |
| macOS Apple Silicon | `dataz-cli-darwin-arm64.tar.gz` |
| macOS Intel | `dataz-cli-darwin-x64.tar.gz` |
| Linux glibc ARM64 | `dataz-cli-linux-arm64-gnu.tar.gz` |
| Linux glibc x64 | `dataz-cli-linux-x64-gnu.tar.gz` |
| Windows ARM64 | `dataz-cli-win32-arm64.zip` |
| Windows x64 | `dataz-cli-win32-x64.zip` |

Verify the downloaded archive with `CLI-SHA256SUMS`, extract it, and run the native binary directly:

```bash
tar -xzf dataz-cli-linux-x64-gnu.tar.gz
chmod +x dataz
./dataz --version
./dataz connections list --json
```

Standalone binaries do not require Node.js. They read the same dataz connection storage as the desktop application; set `DATAZ_DATA_DIR` when using a custom or portable data directory.

## Official Agent Skill

The CLI binary includes the official dataz Skill for shell-capable AI agents. Enable it once after installing or upgrading the CLI:

```bash
dataz agent setup
dataz agent status
```

The default location is `~/.agents/skills/dataz`. `setup` runs entirely offline and can be repeated to install a newer bundled version. It refuses to overwrite an unmanaged or locally modified dataz Skill unless `--force` is supplied. Use `--skills-dir <path>` when the agent reads a different skills root.

## Usage

```bash
dataz doctor
dataz capabilities
dataz agent setup
dataz agent status --json
dataz connections list --json
dataz connections list --format csv
dataz schema list local --json
dataz schema describe local users --json
dataz query local "select count(*) as total from users" --json
dataz query local "select id, name from users" --format csv
dataz query local "select * from users" --limit 50 --timeout 10s --json
dataz query local --file ./query.sql --json
dataz context local --tables users,orders
dataz dbml local --out schema.dbml
dataz docs local --out schema.html
dataz open local users
```

## Commands

| Command                                     | Description                                           |
| ------------------------------------------- | ----------------------------------------------------- |
| `dataz doctor`                                | Show local dataz config and desktop bridge diagnostics  |
| `dataz capabilities`                          | Show direct-query and desktop-bridge database support |
| `dataz agent setup`                           | Install or update the bundled official dataz Skill      |
| `dataz agent status`                          | Inspect the installed dataz Skill                       |
| `dataz connections list`                      | List dataz connections without printing secrets         |
| `dataz schema list <connection>`              | List tables and views                                 |
| `dataz schema describe <connection> <table>`  | Show table columns                                    |
| `dataz query <connection> <sql>`              | Execute one SQL statement                             |
| `dataz query <connection> --file ./query.sql` | Execute SQL from a file                               |
| `dataz context <connection>`                  | Print compact schema context for prompts              |
| `dataz dbml <connection>`                     | Export the schema as DBML                             |
| `dataz docs <connection>`                     | Export standalone HTML schema documentation           |
| `dataz open <connection> <table>`             | Open a table in dataz Desktop                           |

## Output

Use `--json` or `--format json` for stable machine-readable output. Use `--format csv` for query, connection, and schema data that should be piped into other command line tools.

Errors are written to stderr and return a non-zero exit code.

## Query Controls

`dataz query` is read-only by default.

Use `--limit <n>` to control returned query rows and `--timeout <duration>` to control query timeout. Durations accept `ms`, `s`, or `m`, such as `500ms`, `10s`, or `1m`.

Use `--allow-writes` for non-dangerous write statements. Dangerous SQL such as `DROP`, `TRUNCATE`, and `ALTER` requires both `--allow-writes` and `--allow-dangerous-sql`. The flags cannot widen saved permissions: the access-control tier for the connection and database, connection read-only protection, and production-database protection remain upper bounds.

For SQL that starts with a dash, pass `--` before the SQL:

```bash
dataz query local --json -- "-- comment
select 1"
```

## Default Connection

Set `DATAZ_CONNECTION` to omit the connection name for query and context commands:

```bash
DATAZ_CONNECTION=local dataz query "select 1" --json
DATAZ_CONNECTION=local dataz context --tables users,orders
```

## Desktop App Requirements

Some CLI commands can run without dataz Desktop:

- `connections list`
- `schema list`
- `schema describe`
- `query`
- `context`

The CLI binary currently lists PostgreSQL, Redshift, MySQL, Doris, StarRocks, Manticore Search, SQLite, rqlite, KWDB, and QuestDB as direct-query types; `dataz capabilities` is authoritative for the installed version. Other database types use the dataz Desktop bridge or dataz Agent/JDBC infrastructure.

Use `dataz doctor` to check whether the dataz connection database, connection table, native SQLite loader, and desktop bridge are available. Use `dataz capabilities` to list direct-query and bridge-required database types.

If the optional platform package was not installed, reinstall without `--no-optional`:

```bash
npm uninstall -g @dataz-app/cli
npm install -g @dataz-app/cli
```

The native CLI does not require `better-sqlite3` and is not coupled to the Node.js ABI.

## Error Codes

CLI JSON errors use stable codes:

| Code                     | Meaning                                             |
| ------------------------ | --------------------------------------------------- |
| `UNKNOWN_OPTION`         | An unsupported flag was provided                    |
| `INVALID_OPTION`         | A flag is missing a value or has an invalid value   |
| `INVALID_ARGUMENT`       | Positional arguments are missing or conflicting     |
| `CONNECTION_STORE_ERROR` | dataz connection storage exists but could not be read |
| `CONNECTION_NOT_FOUND`   | No dataz connection matched the requested name        |
| `SQL_BLOCKED`            | SQL safety rules blocked execution                  |
| `DBX_NOT_RUNNING`        | dataz Desktop bridge is unavailable                   |
| `HOME_NOT_FOUND`         | The default user skills directory cannot be resolved |
| `SKILL_MODIFIED`         | An unmanaged or locally edited dataz Skill was found  |
| `SKILL_PATH_UNSAFE`      | A managed Skill path is a symbolic link             |
| `SKILL_READ_FAILED`      | An installed Skill file could not be read            |
| `SKILL_WRITE_FAILED`     | The bundled Skill could not be installed             |
| `ERROR`                  | Unexpected runtime failure                          |

## Codex

Codex can call the CLI directly from shell tools:

```bash
dataz schema describe local users --json
dataz context local --tables users,orders | codex exec "Write a retention query"
```
