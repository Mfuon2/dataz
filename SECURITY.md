# Security Policy

## Reporting a Vulnerability

Please do not report security vulnerabilities in public GitHub issues.

Use GitHub's private vulnerability reporting for this repository when available. If that is not available to you, open a minimal GitHub issue asking for a private security contact without including exploit details, credentials, tokens, connection strings, database dumps, or screenshots containing secrets.

## What to Include

Helpful reports include:

- Affected DBX version or commit.
- Operating system and installation method.
- The impacted component, such as desktop app, Docker service, CLI, MCP server, or JDBC plugin.
- Steps to reproduce in a safe test environment.
- Impact assessment and any known workaround.

## Scope

Security-sensitive areas include:

- Connection storage, config import/export, and encryption.
- Database credential handling.
- SSH tunnel and proxy handling.
- AI provider keys and OpenAI-compatible endpoint configuration.
- MCP and CLI access to local DBX connections.
- Docker web service authentication and data directory handling.
- Plugin package verification, native sidecar execution, sandboxed plugin UI, host bridge permissions, and plugin connection secrets.

Plugin connection secrets are stored outside ordinary connection JSON. Unencrypted sync snapshots are always redacted. If encrypted secret sync is enabled with a user-provided passphrase, plugin secrets are included only in the encrypted payload and are restored through the normal secret-store path.

Please avoid testing against systems you do not own or have explicit permission to assess.

## Release verification

- The desktop build jobs stage updater packages. The separate `release-signing`
  job signs those packages and uploads the updater manifest. Keep the existing
  `TAURI_SIGNING_PRIVATE_KEY_BASE64` and optional password available to that
  environment. Protect desktop and `agents-v*` release tags and restrict who
  can approve signing jobs.
- The agent release signs a separate registry envelope with the pinned DBX
  release key. It publishes the envelope alongside the previous registry for
  existing clients. Current clients accept only a verified envelope or the
  byte-exact bootstrap registry from `agents-v0.2.170` until signed releases
  are available.
- The MCP package release attests native archives and installer scripts from
  official GitHub-hosted runs. Manual installers on Linux and Windows verify
  that provenance with authenticated GitHub CLI. macOS verifies the Developer
  ID signature in the installer. Run the MCP release from the default branch.
- The Gradle wrapper properties pin the downloaded distribution. The agents
  build checks its vendored JDBC JARs against `agents/vendor-jars.sha256`.
  Verify any replacement against an independently obtained vendor artifact
  before updating that manifest. The recorded hashes identify the approved
  repository copies.
