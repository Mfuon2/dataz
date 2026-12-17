#!/usr/bin/env node

// A promoted beta keeps its beta-versioned packages, because latest.json and the
// updater point at them, and also publishes the stable file names that the
// website, Homebrew and Scoop build from the plain version.
//
//   stable-asset-aliases.mjs pairs <tag>          print "<source> <target>" lines
//   stable-asset-aliases.mjs apply <tag> <dir>    copy sources to targets inside <dir>

import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const betaTag = /^v(\d+\.\d+\.\d+)(-beta\.\d{8}\.\d+)$/;
const packageSuffixes = [
  "arm64.dmg",
  "x64.dmg",
  "x64-setup.exe",
  "arm64-setup.exe",
  "x64_en-US.msi",
  "arm64_en-US.msi",
  "amd64.AppImage",
  "arm64.AppImage",
  "amd64.deb",
  "arm64.deb",
  "arm64.rpm",
];

export function stableAliasPairs(tag) {
  const match = betaTag.exec(tag);
  if (!match) return [];
  const [, baseVersion, betaSuffix] = match;
  const betaVersion = `${baseVersion}${betaSuffix}`;
  const [major, minor, patch] = baseVersion.split(".").map(Number);
  if (major > 0 || minor > 6 || (minor === 6 && patch >= 81)) {
    const suffixes = [
      "arm64-macOS-apple-silicon.dmg", "x64-macOS-intel.dmg",
      "x64-windows-setup.exe", "arm64-windows-setup.exe",
      "amd64-linux.AppImage", "arm64-linux.AppImage",
      "amd64-debian-ubuntu.deb", "arm64-debian-ubuntu.deb",
    ];
    const files = suffixes.map((suffix) => `dataz_${betaVersion}_${suffix}`);
    for (const arch of ["x86_64", "aarch64"]) {
      files.push(`dataz-${betaVersion}-1.${arch}-fedora-rhel.rpm`);
    }
    return files.map((name) => [name, name.replace(betaVersion, baseVersion)]);
  }
  return [
    ...packageSuffixes.map((suffix) => [`dataz_${betaVersion}_${suffix}`, `dataz_${baseVersion}_${suffix}`]),
    // The x86_64 rpm is named by rpmbuild rather than by the Tauri bundler.
    [`dataz-${betaVersion}-1.x86_64.rpm`, `dataz-${baseVersion}-1.x86_64.rpm`],
  ];
}

export function applyStableAliases(tag, directory) {
  const created = [];
  for (const [source, target] of stableAliasPairs(tag)) {
    if (existsSync(join(directory, target))) continue;
    if (!existsSync(join(directory, source))) throw new Error(`Missing beta package asset ${source}.`);
    copyFileSync(join(directory, source), join(directory, target));
    created.push(target);
  }
  return created;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, tag, directory] = process.argv.slice(2);
  try {
    if (command === "pairs" && tag) {
      for (const [source, target] of stableAliasPairs(tag)) console.log(`${source} ${target}`);
    } else if (command === "apply" && tag && directory) {
      const created = applyStableAliases(tag, directory);
      console.log(created.length ? `Created stable aliases: ${created.join(", ")}` : "No stable aliases to create.");
    } else {
      console.error("Usage: stable-asset-aliases.mjs pairs <tag> | apply <tag> <directory>");
      process.exit(1);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
