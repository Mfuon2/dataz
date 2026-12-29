# DBX public demo environment

Brings up a DBX Web demo stack that is safe to expose publicly: dataz-web (demo mode) + PostgreSQL +
MySQL + Redis (all with sample data). Visitors open `http://<host>:4224` and can try the full
product without logging in (connect to the preset demo databases, run SQL, edit in the grid, export, etc.).

## Quick start

```bash
cd deploy/demo
docker compose up -d --build
```

Scheduled reset (discards all visitor changes and reseeds):

```bash
chmod +x reset.sh
# crontab -e
# */15 * * * * cd /opt/dbx-demo && ./reset.sh >> /var/log/dbx-demo-reset.log 2>&1
```

Put it behind a reverse proxy such as Cloudflare and protect origin port 4224 with WAF/rate limiting.

## Security model (why it can be public)

Three layers, all required:

1. **`DBX_DEMO_MODE=1` (server-side lockdown, see `crates/dataz-web/src/demo.rs`)**:
   - blocks plugin installation / JDBC / driver management (sidecar native processes = remote code execution);
   - blocks connection probing and create/update/delete (`connection/test*`, `connection/save`,
     `mq/nacos test-connection` and other SSRF entry points whose body carries a full connection config);
   - blocks AI provider configuration and outbound calls, cloud sync credentials, password changes and credential decryption;
   - `/connection/connect` stays available but requires a preset connection whose endpoint identity matches storage.
2. **`internal: true` network (network-level backstop)**: the dataz-web container cannot reach the internet,
   so any missed outbound path is blocked at the network layer; only 4224 is published.
3. **Scheduled reset**: `reset.sh` destroys all data volumes, so any damage heals within 15 minutes.

### Known behaviour of a shared instance (by design, not a vulnerability)

All visitors share one workbench: query history, SQL snippets and layout are shared, and a visitor who
disconnects a connection interrupts other visitors' queries on it. If that matters, move to a per-visitor
ephemeral instance setup (the same image and lockdown switch work as is; start a separate compose project per visitor).

## Files

| File | Purpose |
| --- | --- |
| `Dockerfile` | Adds the seeding entrypoint on top of the official release image |
| `docker-compose.yml` | Demo stack (internal network + demo database health checks) |
| `seed/entrypoint.sh` | On first start, seeds the preset connections on an unpublished port, then switches to normal mode |
| `seed/connections.json` | The three preset demo connections |
| `seed/sql/postgres/init.sql` / `seed/sql/mysql/init.sql` | Demo database sample data (mini e-commerce) |
| `reset.sh` | Scheduled full reset |

## Frontend support (optional follow-up)

`GET /api/version` now returns a `demoMode` flag, which the frontend can use to hide entry points such as
"New connection" and show a demo banner; the server's 403 (`DEMO_MODE_DISABLED`) is already a sufficient backstop.
