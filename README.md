# Dataz

Dataz is a database IDE for exploring schemas, running SQL and editing results. It runs as a desktop app on macOS, Linux and Windows, or as a shared browser workspace on your own server.

## What Dataz does

**Connect to almost any data store.** Dataz includes drivers for 89 database types: relational databases such as PostgreSQL, MySQL, SQL Server, Oracle and SQLite; analytics engines such as ClickHouse, DuckDB, Snowflake and BigQuery; and document, key-value, search, vector, graph, time-series and configuration stores such as MongoDB, Redis, Elasticsearch, Qdrant, Neo4j, InfluxDB and etcd. Any other database with a JDBC driver can be added with the JDBC plugin. Connections can go through an SSH tunnel, and settings can be imported from other database clients.

**Query and explore.**
- A SQL editor runs a statement or a selection against the database you intended.
- The data grid filters rows, edits values and lets you review changes before saving.
- The schema browser shows a table's structure without running a query.
- Dedicated workspaces handle Redis keys, MongoDB documents, search and vector indexes, message queues, and configuration stores such as etcd, ZooKeeper, Nacos and Consul.
- Oracle and OceanBase Oracle procedures can be debugged step by step.

**Move and protect data.**
- Compare schemas or table data and deploy the synchronization SQL.
- Transfer tables between connections or engines.
- Import CSV, JSON, Excel, SQL and Parquet files.
- Export databases to SQL.
- Schedule SQL backups for MySQL, PostgreSQL and openGauss (desktop only).
- Production safety limits writes and asks for review before changes run.
- Database docs, field lineage and cloud sync of connections and saved SQL complete the toolkit.

**Automate.**
- The built-in AI assistant generates SQL and analyses results using your schema as context. It works with cloud, compatible-API or local models.
- The [MCP server](docs/content/docs/mcp.mdx) lets AI coding agents read metadata and query data within policies you set.
- The [Dataz CLI](packages/cli/README.md) brings connections, schemas and queries to terminals, scripts and CI.

The full [documentation](docs/content/docs/what-is-dataz.mdx) covers each feature.

## Install Dataz

Choose one installation method.

| Platform | Where to start |
| --- | --- |
| macOS | [Homebrew](#homebrew) or [disk image](#macos-disk-image) |
| Linux | [AppImage, DEB or RPM](#linux) |
| Windows | [Windows x64 and ARM64](#windows) |
| Browser | [Connect to a server or use Docker](#docker) |
| Terminal | [Dataz CLI](#command-line) |

[Latest stable release](https://github.com/Mfuon2/dataz/releases/latest) · [First connection](docs/content/docs/getting-started.mdx) · [Troubleshooting](docs/content/docs/faq.mdx)

## Homebrew

Dataz is distributed through the [Dataz tap](https://github.com/Mfuon2/homebrew-tap) outside Homebrew’s default repositories. Register the tap once per Mac before installing the cask.

```sh
brew tap mf/tap https://github.com/Mfuon2/homebrew-tap.git
brew install --cask mf/tap/dataz
dataz
```

If Homebrew asks for confirmation, review the cask and run `brew trust --cask mf/tap/dataz` before retrying the install. See [Packaging](PACKAGING.md) for beta installation.

The `dataz` command opens the desktop app. If your shell cannot find it, run `open -a dataz` and check that `$(brew --prefix)/bin` is on your PATH. To update, run `brew upgrade --cask mf/tap/dataz`.

## macOS disk image

1. Open **Apple menu → About This Mac**. For an Apple chip, choose the file ending in `arm64-macOS-apple-silicon.dmg`. For Intel, choose `x64-macOS-intel.dmg`.
2. Download that file from [Releases](https://github.com/Mfuon2/dataz/releases/latest). Files ending in `.sig` are signatures.
3. Open the disk image, drag **dataz** into **Applications**, then eject the image.
4. Open **Applications → dataz**.

## Linux

Download the package for your processor from [Releases](https://github.com/Mfuon2/dataz/releases/latest). Run `uname -m` to check. Choose amd64 or x86_64 for Intel and AMD, or arm64 for aarch64.

- **Debian or Ubuntu** — open the DEB in your software installer.
- **Fedora** — open the RPM in Software.
- **AppImage** — enable **Allow executing file as program** in the file properties, then open the file.

## Windows

Dataz supports Windows 10 (build 19041 or later) and Windows 11 on x64 and ARM64. Open **Settings → System → About** and check **System type**. In the [latest stable release](https://github.com/Mfuon2/dataz/releases/latest), choose the installer ending in `x64-windows-setup.exe` for Intel or AMD processors, or `arm64-windows-setup.exe` for ARM. Run the installer and follow the prompts.

If your team hosts Dataz Web, open its URL in Edge or Chrome and sign in. No desktop installation is required.

## Docker

For a self-hosted browser workspace, follow the [Docker installation guide](deploy/dockerhub/README.md). It includes an image availability check, a persistent volume and a local-only port mapping.

Publish the container on host port 4225 (`-p 127.0.0.1:4225:4224`) and open http://127.0.0.1:4225. The Dataz desktop app already listens on 4224, and a container started in Docker Desktop without a host port can't be reached at all.

Images are published at `ghcr.io/mfuon2/dataz` and `mfuon2/dataz` on Docker Hub. Pull `latest` or `stable` for the stable release, `beta` for the current beta, or a version tag such as `v0.6.81`. Tags that start with `build-cache-` hold build caches for CI. They aren't images, and `docker pull` rejects them.

## Command line

The [CLI installation guide](packages/cli/README.md) explains how to check package availability and verify your installation. The Homebrew desktop launcher opens a window and does not run CLI queries.

## First connection

Select **New Connection**, choose the database engine and enter the connection details. Select **Test** before **Save & Connect**. For a first SQL query, open a query tab and run `SELECT 1;` on SQLite, PostgreSQL or MySQL.
