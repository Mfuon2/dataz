# @dataz-app/plugin-cli

Precompiled `dataz-plugin` CLI for creating and packaging dataz plugins. Installing this package does not compile the CLI and does not require a Dataz source checkout.

```bash
npm install --global @dataz-app/plugin-cli
dataz-plugin create my-plugin
```

Or run it without a global installation:

```bash
npx @dataz-app/plugin-cli create my-plugin
```

The package selects a precompiled binary for macOS, Linux, or Windows and bundles the matching Rust and Go dataz plugin SDK sources. Frontend-only plugins, including the Svelte template, require only Node.js. Rust and Go are needed only when the plugin itself has a Rust or Go backend.

```bash
dataz-plugin create my-plugin --template frontend
dataz-plugin create my-svelte-plugin --template svelte
dataz-plugin create my-rust-plugin --template rust
dataz-plugin create my-go-plugin --template go
dataz-plugin package my-plugin
dataz-plugin dev --path my-plugin --port 5190
```

The `dev` subcommand requires Node.js 22+ and runs the bundled browser development runtime, without dataz or source-tree dependencies. It supports frontend-only workbenches and Rust/Go backends, with JSONL or framed transport. Optional `[dev]` `ui_build` and `ui_watch` command arrays configure project builds. Development credentials are stored locally as plaintext under `.dataz-dev/` (or `--data-dir`). Other commands retain their existing Node requirements.
