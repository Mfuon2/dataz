import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signFile } from "./tauri-sign-file.mjs";

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error("Usage: sign-agent-registry.mjs <agent-registry.json> <agent-registry.signed.json>");

const registry = readFileSync(input);
const { drivers, jres } = JSON.parse(registry);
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
  }
}

const temp = mkdtempSync(join(tmpdir(), "dbx-agent-registry-"));
try {
  const file = join(temp, "registry");
  const payload = Buffer.concat([Buffer.from("dbx-agent-registry-v1\n"), registry]);
  writeFileSync(file, payload);
  const signature = signFile(file);
  writeFileSync(output, JSON.stringify({ payload: payload.toString("base64"), signature }) + "\n");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
