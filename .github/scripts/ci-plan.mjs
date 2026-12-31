import { appendFileSync, existsSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { goAgents, integrationCases, rustAgents, rustGroups } from "./ci-config.mjs";

// Inputs that can change the standard Windows desktop build outside the Cargo graph.
const windowsInfrastructureFiles = new Set([
  ".github/scripts/assert-windows-stack-reserve.ps1",
  ".github/workflows/ci.yml",
  ".github/workflows/release.yml",
  "src-tauri/build.rs",
]);
const windowsInfrastructurePrefixes = [".cargo/", "rust-toolchain", "src-tauri/windows/nsis/", "src-tauri/src/commands/update", "crates/dataz-core/src/host/update", "crates/dataz-platform/", "vendor/"];

function expandAffectedPackages(packages, members, affected) {
  let expanded;
  do {
    expanded = false;
    for (const pkg of packages) {
      if (!affected.has(pkg.name) && pkg.dependencies.some((dependency) => members.has(dependency.name) && affected.has(dependency.name))) {
        affected.add(pkg.name);
        expanded = true;
      }
    }
  } while (expanded);
}

export function changedPaths(base, root) {
  if (!base || /^0+$/.test(base)) return null;
  execFileSync("git", ["rev-parse", "--verify", `${base}^{commit}`], { cwd: root, stdio: "pipe" });
  return execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", base, "HEAD", "--"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean);
}

export function knownJavaDrivers(root, nativeDrivers) {
  try {
    const driversRoot = path.join(root, "agents/drivers");
    return readdirSync(driversRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(path.join(driversRoot, entry.name, "build.gradle")) && !nativeDrivers.includes(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

export function cargoMetadata(root, execute = execFileSync) {
  return JSON.parse(
    execute("cargo", ["+stable", "metadata", "--locked", "--offline", "--no-deps", "--format-version", "1"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    }),
  );
}

export function planCi({ files, metadata, root, eventName = "pull_request", rustChanged = false, agentsChanged = false, javaDrivers }) {
  const unknownDiff = files === null;
  files ??= [];
  const packages = metadata.packages.filter((pkg) => metadata.workspace_members.includes(pkg.id));
  const members = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const packagePaths = packages.map((pkg) => [pkg.name, `${path.relative(root, path.dirname(pkg.manifest_path)).split(path.sep).join("/")}/`]);
  const ciChanged = unknownDiff || files.some((file) => /^\.github\/(?:workflows\/ci(?:[.-]|\/)|scripts\/ci-|actions\/ci-)/.test(file));
  const sharedRust = ciChanged || files.some((file) => /^(?:Cargo\.(?:toml|lock)$|rust-toolchain|\.cargo\/|vendor\/)/.test(file) || /^(?:crates\/[^/]+|src-tauri)\/Cargo\.toml$/.test(file));
  const affected = new Set();
  let unknownRust = false;
  for (const file of files) {
    const owner = packagePaths.find(([, directory]) => file.startsWith(directory));
    if (owner) affected.add(owner[0]);
    else if (/^(?:crates|src-tauri)\//.test(file)) unknownRust = true;
    if (file.startsWith("plugins/connection-types/")) affected.add("dataz-types");
    if (file.startsWith("plugins/dialects/")) affected.add("dataz-sql-dialect");
  }
  const knownGroups = new Set(Object.values(rustGroups).flat());
  const unknownMember = packages.length !== knownGroups.size || packages.some((pkg) => !knownGroups.has(pkg.name));
  const rust = rustChanged || sharedRust || unknownRust || affected.size > 0 || files.includes("scripts/core-architecture.test.mjs");
  const full = rust && (eventName !== "pull_request" || sharedRust || unknownRust || unknownMember || affected.size === 0);
  const windowsAffected = new Set(affected);
  expandAffectedPackages(packages, members, windowsAffected);
  if (full) for (const pkg of packages) affected.add(pkg.name);
  expandAffectedPackages(packages, members, affected);
  const windowsInfrastructureChanged = unknownDiff || files.some((file) => windowsInfrastructureFiles.has(file) || windowsInfrastructurePrefixes.some((prefix) => file.startsWith(prefix)) || /^src-tauri\/tauri.*\.json$/.test(file));
  const windowsDependencyChanged = files.includes("Cargo.toml") || files.includes("Cargo.lock") || files.some((file) => /^(?:crates\/[^/]+|src-tauri)\/Cargo\.toml$/.test(file));
  const windowsStandardReasons = {
    infrastructure: windowsInfrastructureChanged,
    dependency_input: windowsDependencyChanged,
    desktop_dependency: windowsAffected.has("dataz"),
    unknown_rust: unknownRust,
    unknown_member: rust && unknownMember,
  };
  const windowsDesktopAffected = Object.values(windowsStandardReasons).some(Boolean);
  const rustMatrix = !rust
    ? []
    : unknownMember
      ? [{ group: "workspace" }]
      : Object.entries(rustGroups)
          // Full builds use all three runners so each links only its own test binaries.
          .filter(([, names]) => full || names.some((name) => affected.has(name)))
          .map(([group]) => ({ group }));
  const nativeDrivers = [...goAgents.map((agent) => agent.driver), ...rustAgents];
  const jdbcDrivers = javaDrivers ?? knownJavaDrivers(root, nativeDrivers);
  const nativeChanges = new Set(nativeDrivers.filter((driver) => files.some((file) => file.startsWith(`agents/drivers/${driver}/`))));
  const javaDriverChanges = jdbcDrivers.some((driver) => files.some((file) => file.startsWith(`agents/drivers/${driver}/`)));
  // Driver-scoped JDBC/Go/Rust trees are not "shared Agent inputs". Unknown
  // agents/drivers/<name>/ paths still fail open to full coverage below.
  const sharedAgents =
    ciChanged ||
    sharedRust ||
    files.some((file) => file.startsWith("agents/") && !nativeDrivers.some((driver) => file.startsWith(`agents/drivers/${driver}/`)) && !jdbcDrivers.some((driver) => file.startsWith(`agents/drivers/${driver}/`))) ||
    files.some((file) => file.startsWith(".github/scripts/bump-agent-versions.") || file === ".github/workflows/agents-release.yml" || file === "crates/dataz-driver-agent/assets/agent-protocol-v2.json");
  const allAgents = sharedAgents || (agentsChanged && nativeChanges.size === 0 && !javaDriverChanges);
  if (allAgents) {
    for (const driver of nativeDrivers) nativeChanges.add(driver);
  }
  if (affected.has("dataz-core")) {
    nativeChanges.add("duckdb");
    nativeChanges.add("duckdb-2");
  }
  const goMatrix = goAgents.filter((agent) => nativeChanges.has(agent.driver));
  const nativeRustMatrix = rustAgents.filter((driver) => nativeChanges.has(driver)).map((driver) => ({ driver }));
  const liveMatrix = integrationCases.filter((entry) => nativeChanges.has(entry.driver));
  const java = allAgents || javaDriverChanges;
  const agents = agentsChanged || sharedAgents || nativeChanges.size > 0 || javaDriverChanges;
  return {
    contributor_snapshot_only: files.length > 0 && files.every((file) => file === "docs/data/contributors.json"),
    rust,
    rust_full: full,
    rust_matrix: { include: rustMatrix },
    rust_groups_known: !unknownMember,
    affected_packages: [...affected].sort(),
    agents,
    agent_java: java,
    agent_go: { include: goMatrix },
    agent_rust: { include: nativeRustMatrix },
    agent_integration: { include: liveMatrix },
    agent_go_changed: goMatrix.length > 0,
    agent_rust_changed: nativeRustMatrix.length > 0,
    agent_integration_changed: liveMatrix.length > 0,
    duckdb_changed: nativeChanges.has("duckdb") || nativeChanges.has("duckdb-2"),
    duckdb_windows: sharedRust || files.some((file) => file.startsWith("agents/drivers/duckdb/")),
    windows_standard: windowsDesktopAffected || files.some((file) => file === "docs/public/install-mcp.cmd" || file === ".github/scripts/install-mcp-cmd.test.mjs" || file === ".github/scripts/assert-windows-stack-reserve.test.ps1" || file === ".github/scripts/test-windows-stack-reserve.ps1"),
    windows_standard_affected_packages: [...windowsAffected].sort(),
    windows_standard_reasons: windowsStandardReasons,
    fast: rust || agents || ciChanged,
  };
}

// Keep the dependency graph available for formatting and lockfile validation.
export function selectChecks(plan, eventName) {
  const build = eventName === "push";
  return {
    ...plan,
    rust_build: build && plan.rust,
    agent_java: build && plan.agent_java,
    agent_go_changed: build && plan.agent_go_changed,
    agent_rust_changed: build && plan.agent_rust_changed,
    agent_integration_changed: build && plan.agent_integration_changed,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = process.cwd();
  const metadata = cargoMetadata(root);
  const affected = planCi({
    files: changedPaths(process.env.BASE_SHA, root),
    metadata,
    root,
    eventName: process.env.GITHUB_EVENT_NAME,
    rustChanged: process.env.RUST_CHANGED === "true",
    agentsChanged: process.env.AGENTS_CHANGED === "true",
  });
  const plan = selectChecks(affected, process.env.GITHUB_EVENT_NAME);
  if (process.env.GITHUB_OUTPUT) {
    const outputs = { ...plan, plan };
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(outputs)
        .map(([name, value]) => `${name}=${JSON.stringify(value)}\n`)
        .join(""),
    );
  }
  console.log(JSON.stringify(plan, null, 2));
}
