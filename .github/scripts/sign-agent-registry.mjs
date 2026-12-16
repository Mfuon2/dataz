import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signFile, verifyUpdaterSignature } from "./tauri-sign-file.mjs";

const [input, output, publishedAssetsPath] = process.argv.slice(2);
if (!input || !output) throw new Error("Usage: sign-agent-registry.mjs <agent-registry.json> <agent-registry.signed.json>");

const registry = readFileSync(input);
const { drivers, jres } = JSON.parse(registry);
if (!Object.keys(drivers).length || !Object.keys(jres).length) throw new Error("Driver registry has no drivers or runtimes");
const published = publishedAssetsPath ? new Map(JSON.parse(readFileSync(publishedAssetsPath, "utf8")).map((asset) => [asset.name, asset])) : null;
const releaseBase = `https://github.com/${process.env.GITHUB_REPOSITORY}/releases/download/${process.env.GITHUB_REF_NAME}/`;
for (const [driverId, driver] of Object.entries(drivers)) {
  if (!driver.jar?.size && !Object.keys(driver.native ?? {}).length) throw new Error(`No installable package for ${driverId}`);
}
const artifacts = [
  ...Object.values(drivers).flatMap((driver) => [
    ...Object.values(driver.native ?? {}),
    ...(driver.jar?.size > 0 ? [driver.jar] : []),
  ]),
  ...Object.values(jres).flatMap((jre) => Object.values(jre.platforms)),
];
for (const artifact of artifacts) {
  for (const item of [artifact, ...(artifact.delta ? [artifact.delta] : [])]) {
    if (!Number.isSafeInteger(item.size) || item.size <= 0 || !/^[a-fA-F0-9]{64}$/.test(item.sha256 ?? "")) {
      throw new Error(`Missing size or SHA-256 for agent registry artifact ${item.url}`);
    }
    if (published) {
      const name = item.url.startsWith(releaseBase) ? item.url.slice(releaseBase.length) : "";
      const asset = published.get(name);
      if (!asset || asset.state !== "uploaded" || asset.size !== item.size || asset.digest !== `sha256:${item.sha256.toLowerCase()}`) {
        throw new Error(`Published driver artifact does not match the registry: ${item.url}`);
      }
    }
  }
}

const temp = mkdtempSync(join(tmpdir(), "dbx-agent-registry-"));
try {
  const file = join(temp, "registry");
  const payload = Buffer.concat([Buffer.from("dbx-agent-registry-v1\n"), registry]);
  writeFileSync(file, payload);
  const signature = signFile(file);
  const configuration = JSON.parse(readFileSync(new URL("../../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  verifyUpdaterSignature(file, signature, configuration.plugins.updater.pubkey);
  writeFileSync(output, JSON.stringify({ payload: payload.toString("base64"), signature }) + "\n");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
