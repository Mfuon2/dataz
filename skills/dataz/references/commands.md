# dataz CLI Command Reference

Use `dataz --help` as the authoritative reference for the installed CLI version.

## Environment and Connections

```bash
dataz doctor --json
dataz capabilities --json
dataz connections list --json
```

`doctor` reports connection storage and Desktop bridge health. `capabilities` identifies direct-query and bridge-required database types. Connection listings omit secrets.

## Schema Inspection

```bash
dataz schema list <connection> --json
dataz schema list <connection> --schema <schema> --database <database> --json
dataz schema describe <connection> <table> --json
dataz schema describe <connection> <table> --schema <schema> --database <database> --json
```

## Queries

```bash
dataz query <connection> "SELECT ..." --limit 50 --timeout 10s --json
dataz query <connection> --file ./query.sql --limit 50 --timeout 10s --json
```

Set `DATAZ_CONNECTION` to omit the connection argument from `query` and `context` commands. If SQL begins with a dash, place `--` before the SQL argument.

Writes require `--allow-writes`. Dangerous SQL such as `DROP`, `TRUNCATE`, and `ALTER` requires both `--allow-writes` and `--allow-dangerous-sql`.

## Prompt Context

```bash
dataz context <connection>
dataz context <connection> --tables users,orders --max-tables 20
```

Prefer a table filter when the task concerns a known subset of the schema.

## DBML and Documentation

```bash
dataz dbml <connection> --out schema.dbml
dataz dbml <connection> --out schema.dbml --notes dataz-docs.json --tables users,orders
dataz docs <connection> --out schema.html --lang en
dataz docs <connection> --out schema.html --notes dataz-docs.json --lang zh-CN
```

Both commands accept `--schema`, `--database`, and `--tables`. An explicitly supplied `--notes` file must exist.

## Desktop Navigation

```bash
dataz open <connection> <table>
dataz open <connection> <table> --schema <schema> --database <database> --json
```

This command requires a running dataz Desktop instance.

## Agent Skill Management

```bash
dataz agent setup
dataz agent status
dataz agent setup --force
dataz agent setup --skills-dir /custom/skills/root
```

The CLI contains the official dataz Skill. `setup` installs or updates its dataz-managed files under `~/.agents/skills/dataz` by default. It refuses to replace unmanaged or locally modified files unless `--force` is supplied. `status` does not modify files.
