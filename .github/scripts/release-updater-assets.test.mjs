import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./release-updater-assets.mjs", import.meta.url));

test("stage both Linux families and Windows installers for signing", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "dataz-installers-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const arch of ["x86_64", "aarch64"]) {
    for (const os of ["unknown-linux-gnu", "pc-windows-msvc"]) {
      const target = `${arch}-${os}`;
      const files = os === "pc-windows-msvc"
        ? { nsis: "dataz-setup.exe" }
        : { rpm: "dataz.rpm", deb: "dataz.deb", appimage: "dataz.AppImage" };
      for (const [format, name] of Object.entries(files)) {
        const dir = join(cwd, "target", target, "release", "bundle", format);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, name), target);
      }
      execFileSync(process.execPath, [script, "stage", "v0.6.81", "assets", target], { cwd });
    }
  }
  assert.deepEqual(readdirSync(join(cwd, "assets")).sort(), [
    "dataz-0.6.81-1.aarch64-fedora-rhel.rpm",
    "dataz-0.6.81-1.x86_64-fedora-rhel.rpm",
    "dataz_0.6.81_amd64-debian-ubuntu.deb",
    "dataz_0.6.81_amd64-linux.AppImage",
    "dataz_0.6.81_arm64-debian-ubuntu.deb",
    "dataz_0.6.81_arm64-linux.AppImage",
    "dataz_0.6.81_arm64-windows-setup.exe",
    "dataz_0.6.81_x64-windows-setup.exe",
  ].sort());
});

test("macOS updater archives and Homebrew use the matching processor labels", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "dataz-mac-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const [target, label] of [["x86_64", "x64-macOS-intel"], ["aarch64", "arm64-macOS-apple-silicon"]]) {
    const triple = `${target}-apple-darwin`;
    const bundle = join(cwd, "target", triple, "release", "bundle");
    mkdirSync(join(bundle, "macos", "dataz.app"), { recursive: true });
    mkdirSync(join(bundle, "dmg"));
    writeFileSync(join(bundle, "dmg", "dataz.dmg"), target);
    execFileSync(process.execPath, [script, "stage", "v0.6.81", "assets", triple], { cwd });
    const files = readdirSync(join(cwd, "assets"));
    assert.ok(files.includes(`dataz_0.6.81_${label}.app.tar.gz`));
    assert.ok(files.includes(`dataz_0.6.81_${label}.dmg`));
  }
  const cask = fileURLToPath(new URL("./homebrew-cask.mjs", import.meta.url));
  execFileSync(process.execPath, [cask, "v0.6.81", "assets"], { cwd });
});
