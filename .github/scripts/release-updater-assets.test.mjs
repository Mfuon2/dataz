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
    "dataz_0.6.81_arm64-setup.exe",
    "dataz_0.6.81_x64-setup.exe",
  ].sort());
});
