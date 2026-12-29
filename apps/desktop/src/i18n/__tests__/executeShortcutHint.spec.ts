import { describe, expect, it } from "vitest";
import i18n, { setLocale } from "@/i18n";
import { formatShortcutDisplay } from "@/lib/editor/shortcutDisplay";

// https://github.com/Mfuon2/dataz/issues/6199
// "Set to Windows but the editor hint still shows Mac": the toolbar's Execute-button tooltip and the
// Editor Settings "Execute Mode" label hardcode "(Cmd+Enter)" in every locale, including
// English, so the hints can disagree with both the current platform and a customized binding.

describe("execute-shortcut hints reflect the configured binding", () => {
  it.each([
    ["MacIntel", "Mod+Enter", "⌘ ↵"],
    ["Win32", "Mod+Enter", "Ctrl + ↵"],
    ["Linux x86_64", "Mod+Enter", "Ctrl + ↵"],
    ["Win32", "Shift+Mod+Enter", "Ctrl + Shift + ↵"],
  ])("formats %s shortcuts for the active platform", (platform, shortcut, expected) => {
    expect(formatShortcutDisplay(shortcut, platform)).toBe(expected);
  });

  it("interpolates the formatted shortcut into the toolbar label and settings description", async () => {
    const shortcut = formatShortcutDisplay("Shift+Mod+Enter", "Win32");

    await setLocale("en");
    expect(i18n.global.t("toolbar.executeShortcut", { shortcut })).toBe("Execute selection/query (Ctrl + Shift + ↵)");
    expect(i18n.global.t("settings.executeMode")).toBe("Execute mode");
    expect(i18n.global.t("settings.executeModeDescription", { shortcut })).toBe("Run SQL shortcut: Ctrl + Shift + ↵. Controls whether it executes all SQL or the statement at the cursor by default.");

    // Translations interpolate the same formatted shortcut instead of a hardcoded "(Cmd+Enter)".
    await setLocale("ja");
    expect(i18n.global.t("toolbar.executeShortcut", { shortcut })).toContain("Ctrl + Shift + ↵");
    expect(i18n.global.t("settings.executeModeDescription", { shortcut })).toContain("Ctrl + Shift + ↵");
    await setLocale("en");
  });
});
