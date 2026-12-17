import assert from "node:assert/strict";
import { test } from "vitest";

import { createInstallOptions } from "./downloadLinks";

test("Windows downloads include standard, offline, and Windows 7 installers", () => {
  const windowsOptions = createInstallOptions("en", "0.5.82").filter((option) => option.id.startsWith("windows"));

  assert.deepEqual(
    windowsOptions.map(({ id, iconId, label, description, driverLinkLabel, descriptionSuffix, badge, href }) => ({
      id,
      iconId,
      label,
      description,
      driverLinkLabel,
      descriptionSuffix,
      badge,
      href,
    })),
    [
      {
        id: "windows",
        iconId: "windows",
        label: "Windows 10/11 (x64)",
        description: "Standard online installer",
        driverLinkLabel: undefined,
        descriptionSuffix: undefined,
        badge: "Recommended",
        href: "https://github.com/Mfuon2/dataz/releases/download/v0.5.82/dataz_0.5.82_x64-setup.exe?v=0.5.82",
      },
      {
        id: "windows-offline",
        iconId: "windows",
        label: "Windows 10 intranet environment installer",
        description: "Includes WebView2 offline runtime · Does not include",
        driverLinkLabel: "offline database drivers",
        descriptionSuffix: undefined,
        badge: "Intranet",
        href: "https://github.com/Mfuon2/dataz/releases/download/v0.5.82/dataz_0.5.82_x64-offline-setup.exe?v=0.5.82",
      },
      {
        id: "windows-7-offline",
        iconId: "windows-legacy",
        label: "Windows 7 / Server\u00a02008\u00a0R2+",
        description: "Includes WebView2 offline runtime · Does not include",
        driverLinkLabel: "offline database drivers",
        descriptionSuffix: undefined,
        badge: "Legacy",
        href: "https://github.com/Mfuon2/dataz/releases/download/v0.5.82/dataz_0.5.82_x64-win7-server2008r2-offline-setup.exe?v=0.5.82",
      },
    ],
  );
});

test("all downloads use immutable versioned release paths", () => {
  const options = createInstallOptions("en", "0.5.82");

  assert.equal(options.length, 8);
  assert.ok(options.every((option) => option.href.startsWith("https://github.com/Mfuon2/dataz/releases/download/v0.5.82/dataz_0.5.82_")));
  assert.ok(options.every((option) => !option.href.includes("/releases/latest/")));
});

test("browser static package opens one guide with both architecture downloads", () => {
  const options = createInstallOptions("en", "0.6.0").filter((option) => option.action === "instructions");

  assert.deepEqual(
    options.map(({ id, iconId, label, href, browserStaticDownloads }) => ({ id, iconId, label, href, browserStaticDownloads })),
    [
      {
        id: "linux-browser",
        iconId: "linux",
        label: "Linux browser package",
        href: "https://github.com/Mfuon2/dataz/releases/download/v0.6.0/dataz_0.6.0_x64-browser-static.tar.gz?v=0.6.0",
        browserStaticDownloads: [
          {
            arch: "x64",
            href: "https://github.com/Mfuon2/dataz/releases/download/v0.6.0/dataz_0.6.0_x64-browser-static.tar.gz?v=0.6.0",
          },
          {
            arch: "arm64",
            href: "https://github.com/Mfuon2/dataz/releases/download/v0.6.0/dataz_0.6.0_arm64-browser-static.tar.gz?v=0.6.0",
          },
        ],
      },
    ],
  );
});

test("channel releases link into their immutable stable directory by release tag", () => {
  const options = createInstallOptions("en", "0.6.63", "v0.6.63-beta.20261101.3");

  assert.ok(options.every((option) => option.href.startsWith("https://github.com/Mfuon2/dataz/releases/download/v0.6.63-beta.20261101.3/dataz_0.6.63_")));
  assert.equal(options.find((option) => option.id === "linux")?.href, "https://github.com/Mfuon2/dataz/releases/download/v0.6.63-beta.20261101.3/dataz_0.6.63_amd64.AppImage?v=0.6.63");
});

test("a release tag outside the published tag formats falls back to the versioned directory", () => {
  const options = createInstallOptions("en", "0.6.63", "../latest");

  assert.ok(options.every((option) => option.href.startsWith("https://github.com/Mfuon2/dataz/releases/download/v0.6.63/dataz_0.6.63_")));
});

test("release links use the published architecture and Linux family suffixes", () => {
  const options = createInstallOptions("en", "0.6.81");
  const links = new Map(options.map(({ id, href }) => [id, href.split("?")[0].split("/").at(-1)]));
  assert.equal(links.get("macos-arm"), "dataz_0.6.81_arm64-macOS-apple-silicon.dmg");
  assert.equal(links.get("macos-intel"), "dataz_0.6.81_x64-macOS-intel.dmg");
  assert.equal(links.get("windows"), "dataz_0.6.81_x64-windows-setup.exe");
  assert.equal(links.get("windows-arm64"), "dataz_0.6.81_arm64-windows-setup.exe");
  assert.equal(links.get("linux"), "dataz_0.6.81_amd64-linux.AppImage");
  assert.equal(links.get("linux-arm"), "dataz_0.6.81_arm64-linux.AppImage");
});
