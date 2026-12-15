import { execFileSync } from "node:child_process";
import { createHash, verify } from "node:crypto";
import { closeSync, openSync, readFileSync, readSync } from "node:fs";

export function signFile(file) {
  const key = process.env.UPDATER_SIGNING_KEY_BASE64?.replace(/\s/g, "");
  if (!key) throw new Error("Missing updater signing key");
  const password = process.env.UPDATER_SIGNING_KEY_PASSWORD ?? "";
  const args = ["node_modules/@tauri-apps/cli/tauri.js", "signer", "sign"];
  if (!password) args.push("--password=");
  execFileSync(process.execPath, [...args, file], {
    env: {
      PATH: process.env.PATH,
      TAURI_SIGNING_PRIVATE_KEY: key,
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password,
    },
    stdio: "inherit",
  });
  const signature = readFileSync(`${file}.sig`, "utf8").trim();
  if (!signature) throw new Error(`Missing signature for ${file}`);
  return signature;
}

// Tauri emits base64-encoded Minisign packets. Reject a valid signature from
// the wrong account before publishing an update the installed app cannot use.
export function verifyUpdaterSignature(file, signature, publicKey) {
  const decode = (text) => Buffer.from(text, "base64").toString("utf8").split("\n");
  const key = Buffer.from(decode(publicKey)[1], "base64");
  const [, encoded, comment, global] = decode(signature);
  const packet = Buffer.from(encoded, "base64");
  if (packet.length !== 74 || key.length !== 42 || !packet.subarray(2, 10).equals(key.subarray(2, 10)) ||
      packet.toString("ascii", 0, 2) !== "ED" || !comment.startsWith("trusted comment: ")) {
    throw new Error("Updater signing identity does not match the application");
  }
  const publicKeyInfo = {
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key.subarray(10)]),
    format: "der",
    type: "spki",
  };
  const digest = createHash("blake2b512");
  const fd = openSync(file, "r");
  try {
    const block = Buffer.alloc(1024 * 1024);
    let bytes;
    while ((bytes = readSync(fd, block)) > 0) digest.update(block.subarray(0, bytes));
  } finally {
    closeSync(fd);
  }
  const raw = packet.subarray(10);
  const metadata = Buffer.concat([raw, Buffer.from(comment.slice("trusted comment: ".length))]);
  if (!verify(null, digest.digest(), publicKeyInfo, raw) || !verify(null, metadata, publicKeyInfo, Buffer.from(global, "base64"))) {
    throw new Error("Updater signature verification failed");
  }
}
