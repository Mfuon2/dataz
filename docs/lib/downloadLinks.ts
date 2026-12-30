import type { DocsLang } from "./i18n";

export type InstallLang = DocsLang;
export type LinuxArch = "x64" | "arm64";

export type LinuxDownload = {
  arch: LinuxArch;
  href: string;
};

export type InstallOption = {
  id: string;
  iconId: string;
  label: string;
  description?: string;
  driverLinkLabel?: string;
  descriptionSuffix?: string;
  badge?: string;
  href: string;
  action?: "download" | "instructions";
  linuxDownloads?: LinuxDownload[];
};

type DownloadArtifact = {
  id: string;
  iconId: string;
  labels: Record<InstallLang, string>;
  descriptions?: Record<InstallLang, string>;
  driverLinkLabels?: Record<InstallLang, string>;
  descriptionSuffixes?: Record<InstallLang, string>;
  badges?: Record<InstallLang, string>;
  suffix: string;
  action?: "download" | "instructions";
  linuxSuffixes?: Record<LinuxArch, string>;
};

const DOWNLOAD_BASE_URL = "https://github.com/Mfuon2/dataz/releases/download";

const downloadArtifacts: DownloadArtifact[] = [
  {
    id: "macos-arm",
    iconId: "macos-arm",
    labels: { en: "For macOS (Apple Silicon)", },
    suffix: "arm64.dmg",
  },
  {
    id: "macos-intel",
    iconId: "macos-intel",
    labels: { en: "For macOS (Intel)", },
    suffix: "x64.dmg",
  },
  {
    id: "windows",
    iconId: "windows",
    labels: { en: "Windows 10/11 (x64)", },
    descriptions: { en: "Standard online installer", },
    badges: { en: "Recommended", },
    suffix: "x64-setup.exe",
  },
  {
    id: "windows-offline",
    iconId: "windows",
    labels: { en: "Windows 10 intranet environment installer", },
    descriptions: { en: "Includes WebView2 offline runtime · Does not include", },
    driverLinkLabels: { en: "offline database drivers", },
    badges: { en: "Intranet", },
    suffix: "x64-offline-setup.exe",
  },
  {
    id: "windows-7-offline",
    iconId: "windows-legacy",
    labels: {
      en: "Windows 7 / Server\u00a02008\u00a0R2+",
    },
    descriptions: { en: "Includes WebView2 offline runtime · Does not include", },
    driverLinkLabels: { en: "offline database drivers", },
    badges: { en: "Legacy", },
    suffix: "x64-win7-server2008r2-offline-setup.exe",
  },
  {
    id: "linux",
    iconId: "linux",
    labels: { en: "For Linux x64", },
    suffix: "amd64.AppImage",
  },
  {
    id: "linux-arm",
    iconId: "linux-arm",
    labels: { en: "For Linux ARM64", },
    suffix: "arm64.AppImage",
  },
  {
    id: "linux-deb",
    iconId: "linux",
    labels: { en: "Linux DEB · Kylin / UOS" },
    descriptions: { en: "Standard or compatibility build (glibc ≥ 2.28)" },
    suffix: "amd64.deb",
    action: "instructions",
    linuxSuffixes: { x64: "amd64.deb", arm64: "arm64.deb" },
  },

  {
    id: "linux-browser",
    iconId: "linux",
    labels: { en: "Linux browser package", },
    descriptions: { en: "For Kylin, UnionTech UOS, and other Linux distributions", },
    badges: { en: "Guide", },
    suffix: "x64-browser-static.tar.gz",
    action: "instructions",
    linuxSuffixes: {
      x64: "x64-browser-static.tar.gz",
      arm64: "arm64-browser-static.tar.gz",
    },
  },
];

const RELEASE_TAG_PATTERN = /^v\d+\.\d+\.\d+(-beta\.\d{8}\.\d+)?$/;

function releaseDirectory(version: string, releaseTag?: string) {
  return releaseTag && RELEASE_TAG_PATTERN.test(releaseTag) ? releaseTag : `v${version}`;
}

export function createInstallOptions(lang: InstallLang, version: string, releaseTag?: string): InstallOption[] {
  const directory = releaseDirectory(version, releaseTag);
  // Earlier releases use the original AppImage suffix and Windows installer set.
  const [major, minor, patch] = directory.slice(1).split("-")[0].split(".").map(Number);
  const modern = major > 0 || minor > 6 || (minor === 6 && patch >= 81);
  const fileVersion = modern ? directory.slice(1) : version;
  const artifacts = modern
    ? downloadArtifacts.filter(({ id }) => id !== "windows-offline" && id !== "windows-7-offline")
    : downloadArtifacts;
  if (modern) {
    artifacts.splice(artifacts.findIndex(({ id }) => id === "windows") + 1, 0, {
      id: "windows-arm64",
      iconId: "windows",
      labels: { en: "Windows 10/11 (ARM64)" },
      suffix: "arm64-setup.exe",
    });
  }
  const releaseSuffixes: Record<string, string> = {
    "macos-arm": "arm64-macOS-apple-silicon.dmg",
    "macos-intel": "x64-macOS-intel.dmg",
    windows: "x64-windows-setup.exe",
    "windows-arm64": "arm64-windows-setup.exe",
    linux: "amd64-linux.AppImage",
    "linux-arm": "arm64-linux.AppImage",
  };
  return artifacts.map((artifact) => ({
    id: artifact.id,
    iconId: artifact.iconId,
    label: artifact.labels[lang],
    description: artifact.descriptions?.[lang],
    driverLinkLabel: artifact.driverLinkLabels?.[lang],
    descriptionSuffix: artifact.descriptionSuffixes?.[lang],
    badge: artifact.badges?.[lang],
    href: `${DOWNLOAD_BASE_URL}/${directory}/dataz_${fileVersion}_${modern ? releaseSuffixes[artifact.id] ?? artifact.suffix : artifact.suffix}?v=${version}`,
    action: artifact.action ?? "download",
    linuxDownloads: artifact.linuxSuffixes
      ? Object.entries(artifact.linuxSuffixes).map(([arch, suffix]) => ({
          arch: arch as LinuxArch,
          href: `${DOWNLOAD_BASE_URL}/${directory}/dataz_${version}_${suffix}?v=${version}`,
        }))
      : undefined,
  }));
}
