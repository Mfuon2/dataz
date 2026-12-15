import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { signFile, verifyUpdaterSignature } from "./tauri-sign-file.mjs";

const [command, tag, directory, target] = process.argv.slice(2);
if (!["stage", "sign"].includes(command) || !/^v\d+\.\d+\.\d+(?:-beta\.\d{8}\.\d+)?$/.test(tag ?? "") || !directory) {
  throw new Error("Usage: release-updater-assets.mjs <stage|sign> <release tag> <asset directory> [target]");
}
const version = tag.slice(1);
const baseVersion = version.split("-")[0];
const assets = resolve(directory);

const updaterAssets = {
  "darwin-x86_64": { app: "dataz_x64.app.tar.gz" },
  "darwin-aarch64": { app: `dataz_${version}_arm64.app.tar.gz` },
  "linux-x86_64": {
    appimage: `dataz_${version}_amd64.AppImage`,
    deb: `dataz_${version}_amd64.deb`,
    rpm: `dataz-${version}-1.x86_64.rpm`,
  },
  "linux-aarch64": {
    appimage: `dataz_${version}_arm64.AppImage`,
    deb: `dataz_${version}_arm64.deb`,
    rpm: `dataz_${version}_arm64.rpm`,
  },
  "windows-x86_64": { msi: `dataz_${version}_x64_en-US.msi`, nsis: `dataz_${version}_x64-setup.exe` },
  "windows-aarch64": { msi: `dataz_${version}_arm64_en-US.msi`, nsis: `dataz_${version}_arm64-setup.exe` },
};

const config = JSON.parse(readFileSync(new URL("../../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
const productName = config.productName;
const macInstallers = { "darwin-x86_64": `dataz_${version}_x64.dmg`, "darwin-aarch64": `dataz_${version}_arm64.dmg` };
const windows = command === "stage" || process.env.DATAZ_WINDOWS_SIGNING === "true";
if (!windows) {
  delete updaterAssets["windows-x86_64"];
  delete updaterAssets["windows-aarch64"];
}
const portableAssets = windows ? ["x64", "arm64"].map((arch) => `dataz_${baseVersion}_${arch}-portable.zip`) : [];
const offlineAssets = windows ? [`dataz_${baseVersion}_x64-offline-setup.exe`] : [];
const signedAssets = [...Object.values(updaterAssets).flatMap(Object.values), ...portableAssets, ...offlineAssets];
const jdbcAsset = "dataz-jdbc-plugin-latest.zip";
const expectedAssets = [...signedAssets, ...Object.values(macInstallers), jdbcAsset];

if (command === "stage") {
  const targets = {
    "x86_64-apple-darwin": "darwin-x86_64",
    "aarch64-apple-darwin": "darwin-aarch64",
    "x86_64-unknown-linux-gnu": "linux-x86_64",
    "aarch64-unknown-linux-gnu": "linux-aarch64",
    "x86_64-pc-windows-msvc": "windows-x86_64",
    "aarch64-pc-windows-msvc": "windows-aarch64",
  };
  const platform = targets[target];
  if (!platform) throw new Error(`Unsupported updater target: ${target}`);
  const bundle = join("target", target, "release", "bundle");
  mkdirSync(assets, { recursive: true });
  const packages = { ...updaterAssets[platform] };
  if (macInstallers[platform]) packages.dmg = macInstallers[platform];
  for (const [kind, name] of Object.entries(packages)) {
    if (kind === "app") {
      execFileSync("tar", ["-czf", join(assets, name), "-C", join(bundle, "macos"), `${productName}.app`], { stdio: "inherit" });
    } else {
      const source = join(bundle, kind);
      const suffix = { appimage: ".AppImage", deb: ".deb", rpm: ".rpm", dmg: ".dmg", msi: ".msi", nsis: "-setup.exe" }[kind];
      const candidates = readdirSync(source).filter((file) => file.endsWith(suffix));
      if (candidates.length !== 1) throw new Error(`Expected one ${kind} package for ${target}, found ${candidates.join(", ")}`);
      copyFileSync(join(source, candidates[0]), join(assets, name));
    }
  }
} else {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  if (repository !== "Mfuon2/dataz") throw new Error("Unexpected release repository");
  const staged = readdirSync(assets, { withFileTypes: true });
  if (staged.length !== expectedAssets.length || staged.some((file) => !file.isFile() || !expectedAssets.includes(file.name))) {
    throw new Error("Staged files do not match the expected desktop updater assets");
  }
  const signatures = new Map();
  for (const name of expectedAssets) {
    const file = join(assets, name);
    const signature = signFile(file);
    verifyUpdaterSignature(file, signature, config.plugins.updater.pubkey);
    signatures.set(name, signature);
  }
  const platforms = {};
  for (const [platform, formats] of Object.entries(updaterAssets)) {
    for (const [format, name] of Object.entries(formats)) {
      const entry = {
        signature: signatures.get(name),
        url: `https://github.com/${repository}/releases/download/${tag}/${name}`,
      };
      platforms[`${platform}-${format}`] = entry;
      platforms[platform] ??= entry;
    }
  }
  const jdbc = JSON.parse(readFileSync(new URL("../../plugins/jdbc/manifest.json", import.meta.url), "utf8"));
  const jdbc_plugin = {
    version: jdbc.version,
    protocol_version: jdbc.protocol_version,
    url: `https://github.com/${repository}/releases/download/${tag}/${jdbcAsset}`,
    signature: signatures.get(jdbcAsset),
  };
  writeFileSync(join(assets, "latest.json"), JSON.stringify({ version, platforms, jdbc_plugin }, null, 2) + "\n");
}
