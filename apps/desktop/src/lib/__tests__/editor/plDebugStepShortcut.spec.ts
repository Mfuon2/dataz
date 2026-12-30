// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { createI18n } from "vue-i18n";
import en from "@/i18n/locales/en";
import { isQuickOpenShortcut, isToggleAiPanelShortcut, matchesShortcut, type ShortcutLikeEvent } from "@/lib/editor/keyboardShortcuts";
import { dispatchPlDebugStepShortcut, resolvePlDebugStepShortcut, isPlDebugEditableTarget, type PlDebugStepCommand } from "@/lib/editor/plDebugStepShortcut";
import { DEFAULT_SHORTCUT_SETTINGS, findCrossScopeShortcutConflicts, findShortcutConflict, normalizeShortcutSettings, SHORTCUT_DEFINITIONS } from "@/lib/editor/shortcutRegistry";

/**
 * D1: PL/SQL debugger step shortcuts (Ctrl/Cmd+I into / O out / P over).
 *
 * This file pins two things that easily break silently in refactors:
 *  1. **Semantics**: the three keys come from the ODC client source rather than guesswork, mapped to the store's
 *     stepIn / stepOut / stepOver.
 *  2. **Boundaries**: they're claimed only on a debug tab, and only when focus isn't in a dialog/editable element.
 *     Outside the debug page `Mod+P` must still be quickOpen, and `Mod+I` / `Mod+O` must trigger nothing.
 *
 * #9 (stricter focus gating) extended point 2 from "dialogs" to "dialogs + inputs": with focus in
 * INPUT/TEXTAREA/SELECT/contenteditable it also returns null and the key goes back to the input; the debug source
 * editor is unaffected, since its keys are handled by CodeMirror's own bindings (see the wiring contract at the end of this file).
 */

const DEBUG_STEP_DEFAULTS: Array<[PlDebugStepCommand, string, string]> = [
  ["stepInto", "Mod+I", "plDebug.toolbar.stepIn"],
  ["stepOut", "Mod+O", "plDebug.toolbar.stepOut"],
  ["stepOver", "Mod+P", "plDebug.toolbar.stepOver"],
];

function isMac(platform: string): boolean {
  return platform.toLowerCase().includes("mac");
}

/** A `Mod+<letter>` key event: ⌘ on macOS, Ctrl on Windows/Linux. */
function modKeyEvent(key: string, platform: string, extra: Partial<ShortcutLikeEvent> = {}): ShortcutLikeEvent {
  return isMac(platform) ? { key, metaKey: true, ...extra } : { key, ctrlKey: true, ...extra };
}

/** All registry actions that match this event on this platform, in registration order. */
function actionOwners(event: ShortcutLikeEvent, platform: string): string[] {
  const shortcuts = normalizeShortcutSettings(undefined, platform);
  return SHORTCUT_DEFINITIONS.filter((definition) => matchesShortcut(event, shortcuts[definition.id], platform)).map((definition) => definition.id);
}

describe("shortcutRegistry debug scope", () => {
  it("registers the three ODC step actions in their own debug scope", () => {
    for (const [actionId, defaultShortcut, labelKey] of DEBUG_STEP_DEFAULTS) {
      expect(SHORTCUT_DEFINITIONS.find((item) => item.id === actionId)).toMatchObject({
        id: actionId,
        labelKey,
        scope: "debug",
        defaultShortcut,
      });
      expect(DEFAULT_SHORTCUT_SETTINGS[actionId]).toBe(defaultShortcut);
    }
  });

  it("keeps the three step keys free of same-scope duplicates", () => {
    for (const [actionId] of DEBUG_STEP_DEFAULTS) {
      expect(findShortcutConflict(actionId, DEFAULT_SHORTCUT_SETTINGS[actionId], DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
    }
  });

  it("reports the Mod+P overlap with quickOpen as a cross-scope notice, never a blocking conflict", () => {
    // Step over sharing Mod+P with quickOpen is deliberate: the debug context routes it. Cross-scope only warns,
    // it doesn't block (only same-scope conflicts block Apply).
    expect(findCrossScopeShortcutConflicts(DEFAULT_SHORTCUT_SETTINGS).stepOver).toContain("quickOpen");
    expect(findCrossScopeShortcutConflicts(DEFAULT_SHORTCUT_SETTINGS).quickOpen).toContain("stepOver");
    expect(findShortcutConflict("stepOver", DEFAULT_SHORTCUT_SETTINGS.stepOver, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
  });
});

describe("resolvePlDebugStepShortcut", () => {
  it.each(["Win32", "MacIntel"])("maps Ctrl/Cmd+I, O, P to the ODC step commands on %s", (platform) => {
    const context = { isDebugTab: true, canStep: true, platform };

    expect(resolvePlDebugStepShortcut(modKeyEvent("i", platform), context)).toBe("stepInto");
    expect(resolvePlDebugStepShortcut(modKeyEvent("o", platform), context)).toBe("stepOut");
    expect(resolvePlDebugStepShortcut(modKeyEvent("p", platform), context)).toBe("stepOver");
  });

  it("claims nothing at all outside a debug tab", () => {
    // This is the only behaviour boundary of this change: outside debugging all three keys must pass through unchanged.
    for (const platform of ["Win32", "MacIntel"]) {
      const context = { isDebugTab: false, canStep: true, platform };
      for (const key of ["i", "o", "p"]) {
        expect(resolvePlDebugStepShortcut(modKeyEvent(key, platform), context)).toBeNull();
      }
    }
  });

  it("yields the key while a dialog owns the focus", () => {
    // Dialogs own their keys: when settings (or any dialog) floats over a debug tab, Mod+I/O/P must
    // go to their original branches instead of stepping. The check is provided by App.vue, which has the event target and follows
    // the repository's existing `closest('[role="dialog"], [role="alertdialog"]')` convention.
    const context = { isDebugTab: true, canStep: true, platform: "Win32", insideDialog: true };
    for (const key of ["i", "o", "p"]) {
      expect(resolvePlDebugStepShortcut(modKeyEvent(key, "Win32"), context)).toBeNull();
    }
  });

  it("still claims the key when no dialog is open", () => {
    const context = { isDebugTab: true, canStep: true, platform: "Win32", insideDialog: false };
    expect(resolvePlDebugStepShortcut(modKeyEvent("i", "Win32"), context)).toBe("stepInto");
    expect(resolvePlDebugStepShortcut(modKeyEvent("p", "Win32"), context)).toBe("stepOver");
  });

  it("yields the key while the focus is in an editable element", () => {
    // Inline inputs (variable panel filter/edit value, breakpoint panel condition/hit count) own their keys:
    // with focus in them all three keys yield instead of stepping.
    const context = { isDebugTab: true, canStep: true, platform: "Win32", insideEditable: true };
    for (const key of ["i", "o", "p"]) {
      expect(resolvePlDebugStepShortcut(modKeyEvent(key, "Win32"), context)).toBeNull();
    }
    // After yielding, the event continues and the existing global branches apply: Mod+P is still quickOpen (same as outside the debug page).
    expect(matchesShortcut(modKeyEvent("p", "Win32"), DEFAULT_SHORTCUT_SETTINGS.quickOpen, "Win32")).toBe(true);
  });

  it("still claims the key when the target is not editable", () => {
    const context = { isDebugTab: true, canStep: true, platform: "Win32", insideEditable: false };
    expect(resolvePlDebugStepShortcut(modKeyEvent("i", "Win32"), context)).toBe("stepInto");
    expect(resolvePlDebugStepShortcut(modKeyEvent("p", "Win32"), context)).toBe("stepOver");
  });

  it("names the editable elements by tag or contenteditable, and nothing else", () => {
    // The check itself: tag names match in either case; contenteditable hosts match (including focus on a node inside
    // contenteditable, recognized via the ancestor chain); buttons, plain containers and non-element targets never match.
    for (const tagName of ["INPUT", "input", "TEXTAREA", "SELECT"]) {
      expect(isPlDebugEditableTarget({ tagName })).toBe(true);
    }
    expect(isPlDebugEditableTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isPlDebugEditableTarget({ tagName: "SPAN", closest: (selector: string) => (selector.includes("contenteditable") ? {} : null) })).toBe(true);
    expect(isPlDebugEditableTarget({ tagName: "DIV", isContentEditable: false, closest: () => null })).toBe(false);
    expect(isPlDebugEditableTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isPlDebugEditableTarget(null)).toBe(false);
    expect(isPlDebugEditableTarget(undefined)).toBe(false);
    expect(isPlDebugEditableTarget("body")).toBe(false);
  });

  it("dispatches actual DOM key events and yields dialogs, editable targets and inactive contexts", () => {
    const run = vi.fn();
    const quickOpen = vi.fn();
    const context = { isDebugTab: true, canStep: true, platform: "Win32", run };
    const listener = (event: KeyboardEvent) => {
      if (dispatchPlDebugStepShortcut(event, context)) return;
      if (isQuickOpenShortcut(event, DEFAULT_SHORTCUT_SETTINGS)) quickOpen();
    };
    const root = document.createElement("div");
    root.innerHTML = '<button>Step target</button><input /><textarea></textarea><select></select><div contenteditable="true"><span>Editable child</span></div><div role="dialog"><button>Dialog action</button></div>';
    document.body.append(root);
    window.addEventListener("keydown", listener);
    const press = (target: Element, key = "p") => {
      const event = new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event;
    };
    try {
      for (const key of ["i", "o", "p"]) expect(press(root.querySelector("button")!, key).defaultPrevented).toBe(true);
      expect(run.mock.calls.map(([command]) => command)).toEqual(["stepInto", "stepOut", "stepOver"]);
      expect(quickOpen).not.toHaveBeenCalled();
      for (const target of root.querySelectorAll('input, textarea, select, span, [role="dialog"] button')) expect(press(target).defaultPrevented).toBe(false);
      expect(run).toHaveBeenCalledTimes(3);
      expect(quickOpen).toHaveBeenCalledTimes(5);
      context.isDebugTab = false;
      press(root.querySelector("button")!);
      context.isDebugTab = true;
      context.canStep = false;
      press(root.querySelector("button")!);
      expect(run).toHaveBeenCalledTimes(3);
      expect(quickOpen).toHaveBeenCalledTimes(7);
    } finally {
      window.removeEventListener("keydown", listener);
      root.remove();
    }
  });

  it("claims nothing while the session cannot accept a step", () => {
    // Same source as the toolbar buttons' disabled condition: don't grab keys when no session is paused (or a resume is in flight).
    for (const platform of ["Win32", "MacIntel"]) {
      expect(resolvePlDebugStepShortcut(modKeyEvent("p", platform), { isDebugTab: true, canStep: false, platform })).toBeNull();
    }
  });

  it("ignores IME composition, unmodified keys and extra chords", () => {
    const context = { isDebugTab: true, canStep: true, platform: "Win32" };

    expect(resolvePlDebugStepShortcut({ key: "i", ctrlKey: true, isComposing: true }, context)).toBeNull();
    expect(resolvePlDebugStepShortcut({ key: "i" }, context)).toBeNull();
    expect(resolvePlDebugStepShortcut({ key: "p", ctrlKey: true, shiftKey: true }, context)).toBeNull();
    expect(resolvePlDebugStepShortcut({ key: "p", ctrlKey: true, altKey: true }, context)).toBeNull();
  });

  it("keeps plain Mod+I distinct from the AI panel chords that share the letter", () => {
    // ⌃⌘I (macOS) / Ctrl+Alt+I (Windows) is toggleAiPanel and must never be merged into Step into.
    const macAiPanel = { key: "i", metaKey: true, ctrlKey: true };
    const windowsAiPanel = { key: "i", ctrlKey: true, altKey: true };
    const stepContext = { isDebugTab: true, canStep: true };
    const defaults = DEFAULT_SHORTCUT_SETTINGS;

    expect(isToggleAiPanelShortcut(macAiPanel, defaults, "MacIntel")).toBe(true);
    expect(isToggleAiPanelShortcut(windowsAiPanel, defaults, "Win32")).toBe(true);
    expect(resolvePlDebugStepShortcut(macAiPanel, { ...stepContext, platform: "MacIntel" })).toBeNull();
    expect(resolvePlDebugStepShortcut(windowsAiPanel, { ...stepContext, platform: "Win32" })).toBeNull();
  });

  it("honours a user rebind and stops claiming the default it replaced", () => {
    const shortcuts = { stepOver: "Ctrl+Alt+O" };
    const context = { isDebugTab: true, canStep: true, shortcuts, platform: "Win32" };

    expect(resolvePlDebugStepShortcut({ key: "o", ctrlKey: true, altKey: true }, context)).toBe("stepOver");
    expect(resolvePlDebugStepShortcut(modKeyEvent("p", "Win32"), context)).toBeNull();
  });
});

describe("outside the debugger the three keys keep their existing meaning", () => {
  it("binds Ctrl/Cmd+I and Ctrl/Cmd+O to nothing but the debugger", () => {
    // Outside debugging these two keys must "trigger nothing", so prove no other registry action claims them.
    for (const platform of ["Win32", "MacIntel"]) {
      expect(actionOwners(modKeyEvent("i", platform), platform)).toEqual(["stepInto"]);
      expect(actionOwners(modKeyEvent("o", platform), platform)).toEqual(["stepOut"]);
    }
  });

  it("keeps Mod+P owned by quickOpen as well, so the fall-through still opens it", () => {
    for (const platform of ["Win32", "MacIntel"]) {
      const event = modKeyEvent("p", platform);
      // Ctrl+P on Windows is also registered for editor completion navigation; quick open still takes priority.
      const owners = platform === "Win32" ? ["previousCompletion", "quickOpen", "stepOver"] : ["quickOpen", "stepOver"];
      expect(actionOwners(event, platform).sort()).toEqual(owners);
      expect(matchesShortcut(event, DEFAULT_SHORTCUT_SETTINGS.quickOpen, platform)).toBe(true);
    }
    // On non-mac hosts isQuickOpenShortcut (without a platform argument) must also accept Ctrl+P.
    expect(isQuickOpenShortcut({ key: "p", ctrlKey: true }, DEFAULT_SHORTCUT_SETTINGS)).toBe(true);
  });

  it("routes Mod+P to stepOver inside a debug tab and to quickOpen everywhere else", () => {
    // Mirrors App.vue's branch order: ask the debug context first, and only if it doesn't match fall through to quickOpen.
    // This only verifies shortcut parsing and the existing quickOpen scope; it isn't evidence of App wiring.
    const platform = "Win32";
    const event = modKeyEvent("p", platform);
    const route = (isDebugTab: boolean) => {
      const step = resolvePlDebugStepShortcut(event, { isDebugTab, canStep: true, platform });
      if (step) return step;
      return matchesShortcut(event, DEFAULT_SHORTCUT_SETTINGS.quickOpen, platform) ? "quickOpen" : null;
    };

    expect(route(true)).toBe("stepOver");
    expect(route(false)).toBe("quickOpen");
  });
});

describe("debug scope translations", () => {
  it("resolves the real scope and action labels using the established locale fallback", async () => {
    const modules = import.meta.glob("../../../i18n/locales/*.ts");
    for (const locale of ["az", "en", "es", "id", "it", "ja", "ko", "pt-BR", "pl", "ru", "th", "tr"]) {
      const loaded = (await modules[`../../../i18n/locales/${locale}.ts`]()) as { default: { plDebug?: typeof en.plDebug } };
      const translator = createI18n({ legacy: false, locale, fallbackLocale: "en", fallbackWarn: false, missingWarn: false, messages: { en: { plDebug: en.plDebug }, [locale]: { plDebug: loaded.default.plDebug ?? {} } } });
      for (const key of ["plDebug.start.title", "plDebug.shortcutsHint", ...DEBUG_STEP_DEFAULTS.map(([, , label]) => label)]) expect(translator.global.t(key), `${locale}:${key}`).not.toBe(key);
    }
  });
});
