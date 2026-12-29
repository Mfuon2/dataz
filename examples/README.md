# DBX Examples

Runnable samples for common DBX workflows.

| Directory | What it shows |
| --- | --- |
| [cli/](cli/) | Terminal queries with `@dbx-app/cli` |
| [mcp/](mcp/) | MCP configs for Cursor and Claude Code |
| [docker/](docker/) | Self-hosted Docker deployment |
| [web-api/](web-api/) | Minimal HTTP API automation against DBX Web |

## Before You Run

1. Install DBX Desktop, or start the Docker/Web version.
2. Create at least one connection in DBX.
3. For CLI examples, install the CLI:

```bash
npm install -g @dataz-app/cli
```

4. For MCP examples, install the MCP server:

```bash
npm install -g @dataz-app/mcp-server
```

MCP connection access and execution permissions are configured centrally in **DBX Settings → MCP**. The client examples intentionally contain no permission or connection-scope environment variables.

## Suggested Learning Path

1. Read [Getting Started](https://github.com/Mfuon2/dataz/blob/stable/docs/content/docs/getting-started.mdx)
2. Try the CLI workflow in `cli/basic-workflow.sh`
3. Copy an MCP config from `mcp/` into your project
4. If you self-host DBX, use `docker/docker-compose.yml`
5. For custom integrations, inspect `web-api/automation.sh`

More docs:

- [CLI reference](https://github.com/Mfuon2/dataz/blob/stable/docs/content/docs/cli.mdx)
- [MCP integration](https://github.com/Mfuon2/dataz/blob/stable/docs/content/docs/mcp.mdx)
- [Web API reference](https://github.com/Mfuon2/dataz/blob/stable/docs/content/docs/web-api.mdx)
