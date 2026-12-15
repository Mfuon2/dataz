# dataz

**An open-source database IDE for writing SQL, exploring schemas, and working with data.**

[Releases](https://github.com/Mfuon2/dataz/releases) · [Getting started](docs/content/docs/getting-started.mdx) · [Issues](https://github.com/Mfuon2/dataz/issues) · [简体中文](README.zh-CN.md) · [Polski](README.pl-PL.md)

## What you can do

- **Write and run queries** with database-aware completion, formatting, execution of selected SQL, and query history.
- **Explore and change schemas** by inspecting tables, views, indexes, and relationships, drawing ER diagrams, and comparing schemas before a migration.
- **Work with data** in an editable grid with filters, sorting, SQL previews for edits, and import and export tools.
- **Manage connections** across PostgreSQL, MySQL, SQLite, SQL Server, Oracle, MongoDB, Redis, and other [supported systems](docs/content/docs/databases.mdx). Driver requirements vary by system.
- **Automate database tasks** with the [CLI](docs/content/docs/cli.mdx) or connect an AI client through [MCP](docs/content/docs/mcp.mdx) with permissions managed in dataz.

## Get started

Download a macOS DMG or Linux AppImage, DEB or RPM from [Dataz Releases](https://github.com/Mfuon2/dataz/releases), or [build from source](#develop-and-build). Windows distribution uses the Microsoft Store after certification. See the [distribution guide](docs/releasing-dataz.md) for Homebrew and supported architectures. Start with a local SQLite file or an existing database connection. Open the query editor, run a query, then inspect the results and schema in the workspace.

The interface opens in English on first launch. Change your language in Settings.

### Run in a browser

Once the [Docker Hub image](https://hub.docker.com/r/mfuon2/dataz) is published, set a strong `DATAZ_PASSWORD` in your shell and run the stable image.

```sh
docker run --rm -p 127.0.0.1:4224:4224 -e DATAZ_PASSWORD -v dataz-data:/app/data mfuon2/dataz:stable
```

You can also build the self-hosted web app with Docker Compose.

```sh
docker compose -f deploy/docker-compose.yml up -d --build
```

Open <http://localhost:4224>. Before exposing the service, set your own login password in the Compose configuration. Keep the `/app/data` volume when replacing the container. It holds the profile database and its managed encryption key. See the [web deployment guide](docs/content/docs/web-api.mdx) for authentication, configuration, and API access.

### Use the CLI or MCP

Once the CLI is installed, run these commands against your configured dataz profile.

```sh
dataz doctor --json
dataz connections list --json
```

For MCP, use **Settings → MCP** to generate the client configuration and choose which connections and operations it can access. See the [MCP setup guide](docs/content/docs/mcp.mdx) for desktop and self-hosted configurations.

## Develop and build

Use Node.js 22, pnpm 10.34.7, and Rust 1.88 or newer. Install the platform prerequisites in the [contributor guide](docs/content/docs/contributing.mdx), or use the [Nix development shell](README-NIX.md).

```sh
git clone https://github.com/Mfuon2/dataz.git
cd dataz
pnpm install --frozen-lockfile
pnpm dev:tauri
```

Run `pnpm tauri build` to package the desktop app. Cargo puts desktop bundles under `target/release/bundle/` by default. For browser development, run `pnpm dev:backend` and `pnpm dev:web` in separate terminals.

| Area | Source |
| --- | --- |
| Desktop and web interface | [apps/desktop](apps/desktop/) |
| Tauri desktop application | [src-tauri](src-tauri/) |
| Rust backend, CLI, web server, and MCP | [crates](crates/) |
| Driver agents and plugin SDK | [agents](agents/) and [plugins](plugins/) |
| Documentation, examples, and test databases | [docs](docs/content/docs/), [examples](examples/), and [deploy/database](deploy/database/) |

See [Signing and publishing Dataz](docs/releasing-dataz.md) for desktop releases.

## Migrating from a previous installation

Export a local backup from the previous installation, then import it in dataz under **Settings → Backups**. Re-enter credentials omitted from the backup. Regenerate any MCP client configurations from **Settings → MCP**.

dataz uses the app ID `com.dataz.app`, profile database `dataz.db`, and URL scheme `dataz://`. New backups, query archives, and plugin packages use `.datazbackup`, `.datazresults`, and `.datazp`. The importers accept the previous extensions.

## Contributing and license

To publish the documentation on a custom domain, set `DATAZ_DOCS_URL` to its origin when building the docs.

Use the [contribution guide](CONTRIBUTING.md) to get started, [GitHub Issues](https://github.com/Mfuon2/dataz/issues) for bugs and feature requests, and the [security policy](SECURITY.md) for vulnerability reports.

dataz is licensed under [Apache 2.0](LICENSE). See [NOTICE](NOTICE) for upstream and third-party attribution.
