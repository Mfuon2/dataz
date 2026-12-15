import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { rustGroups } from "./ci-config.mjs";

export function rustCommand(action, group, mode) {
  if (!["test", "doctest", "clippy", "tree"].includes(action) || !["full", "fast"].includes(mode) || (group !== "workspace" && !Object.hasOwn(rustGroups, group)) || (action === "clippy" && group !== "workspace")) {
    throw new Error(`Unknown Rust CI configuration: ${action}/${group}/${mode}`);
  }
  const capabilityFeatures = ["duckdb-sidecar", "dynamodb", "mq-admin", "sqlite-sqlcipher", "sqlserver-native-attention"];
  if (mode === "full") capabilityFeatures.push("system-fonts");
  const appFeatures = ["dataz", "dataz-core", "dataz-web"].flatMap((name) => capabilityFeatures.map((feature) => `${name}/${feature}`));
  const foundationFeatures = [
    "dataz-types/mq-admin",
    "dataz-types/openapi",
    "dataz-sql/duckdb-sidecar",
    "dataz-sql/openapi",
    "dataz-sql-data/openapi",
    "dataz-sql-schema/duckdb-sidecar",
    "dataz-platform/downloads",
    "dataz-platform/host-prompts",
    "dataz-platform/test-support",
    "dataz-plugin-runtime/default",
    "dataz-plugin-runtime/test-support",
  ];
  const features =
    group === "foundation"
      ? foundationFeatures
      : group === "drivers"
        ? [
            ...["duckdb-sidecar", "dynamodb", "mq-admin", "sqlite-bundled", "sqlite-sqlcipher", "sqlserver-native-attention", "test-support"].map((feature) => `dataz-drivers/${feature}`),
            "dataz-driver-agent/test-support",
            "dataz-driver-mysql/test-support",
            "dataz-driver-redis/test-support",
            "dataz-driver-support/test-support",
            "dataz-sqlite-worker/runtime",
            "dataz-types/openapi",
            "dataz-sql-data/openapi",
          ]
        : appFeatures;
  const packages = group === "workspace" ? ["--workspace"] : rustGroups[group].flatMap((name) => ["--package", name]);
  const command = action === "test" ? ["nextest", "run", "--no-fail-fast"] : action === "doctest" ? ["test", "--doc"] : [action];
  return [...command, ...packages, "--locked", ...(["test", "clippy"].includes(action) ? ["--timings"] : []), ...(action === "clippy" ? ["--all-targets"] : []), "--no-default-features", "--features", features.join(","), ...(action === "clippy" ? ["--", "-D", "warnings"] : [])];
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = rustCommand(...process.argv.slice(2, 5));
  console.log(`cargo ${args.join(" ")}`);
  const result = spawnSync("cargo", args, { stdio: "inherit" });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
