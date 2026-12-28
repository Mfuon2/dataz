import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { shouldAbortWindowsWebView2RuntimeFallback } from "@/lib/app/windowsWebView2RuntimePolicy";

const template = readFileSync(resolve(process.cwd(), "src-tauri/windows/nsis/installer.nsi"), "utf8");
const win7Config = JSON.parse(readFileSync(resolve(process.cwd(), "src-tauri/tauri.webview2-win7-fixed.conf.json"), "utf8"));
const appCargoToml = readFileSync(resolve(process.cwd(), "src-tauri/Cargo.toml"), "utf8");
const workspaceCargoToml = readFileSync(resolve(process.cwd(), "Cargo.toml"), "utf8");
const appBuildScript = readFileSync(resolve(process.cwd(), "src-tauri/build.rs"), "utf8");
const wryWebView2Source = readFileSync(resolve(process.cwd(), "vendor/wry/src/webview2/mod.rs"), "utf8");
const releaseWorkflow = readFileSync(resolve(process.cwd(), ".github/workflows/release.yml"), "utf8");
const fixedRuntimeConfig = JSON.parse(readFileSync(resolve(process.cwd(), "src-tauri/tauri.webview2-win7-fixed.conf.json"), "utf8"));
const clientConfig = JSON.parse(readFileSync(resolve(process.cwd(), "src-tauri/tauri.conf.json"), "utf8"));

describe("Windows offline installer template", () => {
  it("routes supported legacy Windows users from generic installers to the fixed-runtime package", () => {
    expect(template).toContain("ManifestSupportedOS all");
    expect(template).toContain("!include WinVer.nsh");
    // Tauri 2.11 renders fixedRuntime as an empty NSIS install mode instead of
    // the literal "fixedRuntime" string.
    expect(template).toContain('!if "${INSTALLWEBVIEW2MODE}" != ""');
    expect(template).not.toContain('!if "${INSTALLWEBVIEW2MODE}" != "fixedRuntime"');
    expect(template).toContain("${If} ${IsWin7}");
    expect(template).toContain("${OrIf} ${IsWin2008R2}");
    expect(template).toContain("${OrIf} ${IsWin2012R2}");
    expect(template).toContain('MessageBox MB_ICONSTOP|MB_YESNO|MB_DEFBUTTON1 "$(dbxWin7InstallerRequired)" IDYES dbx_open_win7_installer');
    expect(template).toContain("https://github.com/Mfuon2/dataz/releases/download/");
    // The fixed-runtime build says which systems it targets in the installer
    // title; productName must stay path-safe ("/" is rejected by Tauri).
    expect(template).toContain('!define DBX_WINDOW_TITLE "${PRODUCTNAME} - Windows 7 / Server 2008 R2+"');
    expect(clientConfig.productName).toBe("dataz");
    expect(fixedRuntimeConfig.productName).toBeUndefined();
    expect(clientConfig.identifier).toBe("com.dataz.app");
    expect(clientConfig.bundle.windows.wix.upgradeCode).toBe("d5bcd8b2-ee99-5d4e-b9f5-10935a28030f");
    expect(template).toContain('!define INSTALLIDENTITY "dataz"');
    expect(template).toContain("dataz_${VERSION}_x64-win7-server2008r2-offline-setup.exe?from=${VERSION}");
    expect(template).not.toContain("win7-server2012r2-offline-setup.exe");
    expect(template).toContain("SetErrorLevel 1633");
    expect(template).toContain("${OrIf} $PassiveMode = 1");
  });

  it("localizes the Windows 7 package guidance in every installer language", () => {
    expect(template.match(/LangString dbxWin7InstallerRequired/g)).toHaveLength(3);
    expect(template).toContain("For Windows 7 or Windows Server 2008 R2 and later, use the dedicated Windows 7 / Server 2008 R2+ package.");
    expect(template).toContain("Windows 7 与 Windows Server 2008 R2 及以上请使用 Windows 7 / Server 2008 R2+ 专用包。");
    expect(template).toContain("Windows 7 與 Windows Server 2008 R2 及以上請改用 Windows 7 / Server 2008 R2+ 專用套件。");
  });

  it.each([
    {
      name: "continues after installer failure when a compatible Runtime remains",
      input: { installerExitCode: 1, runtimeDetected: true, runtimeMeetsMinimum: true },
      expected: false,
    },
    {
      name: "aborts after installer failure when the Runtime is missing",
      input: { installerExitCode: 1, runtimeDetected: false, runtimeMeetsMinimum: false },
      expected: true,
    },
    {
      name: "aborts after installer failure when the Runtime is below the minimum",
      input: { installerExitCode: 1, runtimeDetected: true, runtimeMeetsMinimum: false },
      expected: true,
    },
    {
      name: "continues after a successful installer even before the registry refresh",
      input: { installerExitCode: 0, runtimeDetected: false, runtimeMeetsMinimum: false },
      expected: false,
    },
  ])("$name", ({ input, expected }) => {
    expect(shouldAbortWindowsWebView2RuntimeFallback(input)).toBe(expected);
  });

  it("binds the tested fallback inputs to the NSIS Runtime recheck contract", () => {
    expect(template).toContain(`!macro ShouldAbortWebView2OfflineInstall INSTALL_RESULT RUNTIME_VERSION MINIMUM_COMPARISON RESULT
  StrCpy \${RESULT} 0
  \${If} \${INSTALL_RESULT} <> 0
    \${If} \${RUNTIME_VERSION} == ""
      StrCpy \${RESULT} 1
    \${ElseIf} \${MINIMUM_COMPARISON} = 1
      StrCpy \${RESULT} 1
    \${EndIf}
  \${EndIf}
!macroend`);
    expect(template).toContain(`!insertmacro ReadWebView2RuntimeVersion $4
      \${If} $4 != ""
        !if "\${MINIMUMWEBVIEW2VERSION}" != ""
          \${VersionCompare} "\${MINIMUMWEBVIEW2VERSION}" "$4" $R0
        !endif
      \${EndIf}
    \${EndIf}
    !insertmacro ShouldAbortWebView2OfflineInstall $1 $4 $R0 $R1
    \${If} $R1 = 1
      Abort "$(webview2AbortError)"
    \${EndIf}`);
  });

  it("uses the same registry detection before and after Runtime installation", () => {
    const runtimeChecks = template.match(/!insertmacro ReadWebView2RuntimeVersion \$4/g) ?? [];

    expect(runtimeChecks).toHaveLength(2);
    expect(template).toContain('ReadRegStr ${RESULT} HKLM "SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2APPGUID}" "pv"');
    expect(template).toContain('ReadRegStr ${RESULT} HKCU "SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2APPGUID}" "pv"');
  });
});

describe("Windows desktop release and fixed WebView2 runtime", () => {
  it("bundles a fixed runtime instead of invoking a system Runtime installer", () => {
    expect(win7Config.bundle.windows.webviewInstallMode).toEqual({
      type: "fixedRuntime",
      path: "webview2-fixed-runtime",
    });
  });

  it("publishes Windows installers independently of optional Store certification", () => {
    expect(releaseWorkflow).not.toContain("x86_64-win7-windows-msvc");
    const windows = releaseWorkflow.slice(releaseWorkflow.indexOf("  build-windows:"), releaseWorkflow.indexOf("  store-bundle:"));
    const desktop = windows.split("      - name: Build Store-managed desktop app")[0];
    expect(desktop).toContain("needs: release-ready");
    expect(desktop).not.toContain("vars.STORE_");
    expect(desktop).toContain("x86_64-pc-windows-msvc");
    expect(desktop).toContain("aarch64-pc-windows-msvc");
    expect(desktop).toContain("tauri build --bundles nsis");
    expect(desktop).toContain("name: updater-${{ matrix.target }}");
    expect(releaseWorkflow).toContain("needs: [build, build-windows, jdbc-plugin]");
    expect(releaseWorkflow).toContain("make-store-package.ps1 -Arch bundle");
    expect(releaseWorkflow).toContain("vars.STORE_SUBMIT == 'true'");
    expect(releaseWorkflow).toContain("!contains(github.ref_name, '-beta.')");
    expect(releaseWorkflow).toContain("msstore publish ./dataz.msixbundle");
    expect(releaseWorkflow).toContain("pattern: updater-*");
    expect(releaseWorkflow).not.toContain("tauri.vsign.conf.json");
    expect(releaseWorkflow).toContain("./.github/scripts/assert-windows-stack-reserve.ps1");
  });

  it("passes the configured fixed-runtime folder to WebView2 discovery and creation", () => {
    expect(workspaceCargoToml).toContain('wry = { path = "vendor/wry" }');
    expect(wryWebView2Source).toContain('std::env::var_os("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER")');
    // The webview2_com crate indents this with 8 spaces; assert on the two
    // adjacent lines loosely so a formatter's re-indent doesn't break the test.
    expect(wryWebView2Source).toContain("CreateCoreWebView2EnvironmentWithOptions(");
    expect(wryWebView2Source).toContain("browser_executable_folder_ptr,");
    expect(wryWebView2Source).toContain("GetAvailableCoreWebView2BrowserVersionString(browser_executable_folder_ptr, &mut versioninfo)");
  });

  it("builds the desktop executable with the production custom protocol", () => {
    expect(appCargoToml).toContain('custom-protocol = ["tauri/custom-protocol"]');
    expect(appBuildScript).toContain("CARGO_FEATURE_CUSTOM_PROTOCOL");
    expect(appBuildScript).toContain("CARGO_CFG_TARGET_VENDOR");
  });
});
