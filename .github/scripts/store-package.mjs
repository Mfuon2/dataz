import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function storeVersion(tag) {
  const match = /^v(\d+)\.(\d+)\.(\d+)(?:-beta\.\d{8}\.\d+)?$/.exec(tag);
  if (!match) throw new Error("Invalid Dataz tag");
  const parts = match.slice(1).map(Number);
  parts[0] += 1;
  if (parts.some((n) => n > 65535)) throw new Error("Version exceeds Store limits");
  return [...parts, 0].join(".");
}

export function manifest(env, arch) {
  const { STORE_NAME: name, STORE_PUBLISHER: publisher, STORE_DISPLAY: display, RELEASE_TAG: tag } = env;
  if (!["arm64", "x64"].includes(arch) || !/^[A-Za-z0-9.-]{3,50}$/.test(name || "") ||
      !publisher?.startsWith("CN=") || !display?.trim()) throw new Error("Invalid Store identity or architecture");
  const xml = (value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll(">", "&gt;");
  return `<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
 xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
 xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
 IgnorableNamespaces="uap rescap">
 <Identity Name="${name}" Publisher="${xml(publisher)}" Version="${storeVersion(tag)}" ProcessorArchitecture="${arch}"/>
 <Properties>
  <DisplayName>Dataz</DisplayName>
  <PublisherDisplayName>${xml(display)}</PublisherDisplayName>
  <Logo>Assets/StoreLogo.png</Logo>
 </Properties>
 <Dependencies><TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.26100.0"/></Dependencies>
 <Resources><Resource Language="en-US"/></Resources>
 <Applications>
  <Application Id="Dataz" Executable="dataz.exe" EntryPoint="Windows.FullTrustApplication">
   <uap:VisualElements DisplayName="Dataz" Description="Database IDE and SQL editor"
    BackgroundColor="transparent" Square150x150Logo="Assets/Square150x150Logo.png" Square44x44Logo="Assets/Square44x44Logo.png"/>
   <Extensions><uap:Extension Category="windows.protocol"><uap:Protocol Name="dataz"/></uap:Extension></Extensions>
  </Application>
 </Applications>
 <Capabilities><rescap:Capability Name="runFullTrust"/></Capabilities>
</Package>`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , arch, exe] = process.argv;
  const contents = manifest(process.env, arch);
  mkdirSync("layout/Assets", { recursive: true });
  for (const icon of ["StoreLogo", "Square150x150Logo", "Square44x44Logo"]) {
    copyFileSync(`src-tauri/icons/${icon}.png`, `layout/Assets/${icon}.png`);
  }
  copyFileSync(exe, "layout/dataz.exe");
  writeFileSync("layout/AppxManifest.xml", contents);
  console.log(storeVersion(process.env.RELEASE_TAG));
}
