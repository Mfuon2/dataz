import { formatShortcutDisplay } from "./shortcutDisplay";
import { eventToShortcut, type ShortcutLikeEvent } from "./keyboardShortcuts";

/**
 * Key translation for "Record Keys" on the shortcuts tab (#11787, modelled on VS Code Keyboard Shortcuts'
 * Record Keys): translates one key press in recording mode into an action on the search box.
 *
 * `null` means the key press is not yet a complete combination — pressing a modifier alone (Ctrl/Shift/Alt/⌘) is a
 * required intermediate state while recording, so keep waiting; during IME composition (isComposing) eventToShortcut
 * already blocks the event internally, which also yields null.
 */
export type ShortcutRecorderAction = { type: "exit" } | { type: "clear" } | { type: "record"; query: string };

/**
 * The three surfaces that "own keyboard input": each row's shortcut recorder, the SQL shortcut recorder, and #11787's
 * tab-level record button. Global capture-phase shortcut handlers (App.vue's Quick Open / global search /
 * double-tap modifier) must yield on these surfaces — capture runs before the target element's handlers, so the check
 * can only use the **focused element**; the event's defaultPrevented comes too late.
 */
export const SHORTCUT_EDITING_TARGET_SELECTOR = "[data-shortcut-input], [data-sql-shortcut-input], [data-shortcut-recorder]";

export function isShortcutEditingTarget(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest(SHORTCUT_EDITING_TARGET_SELECTOR);
}

/**
 * Whether the key event happened on a shortcut recording surface. Capture-phase global shortcut handlers receive the
 * event itself; when the event carries no focused element, fall back to `document.activeElement` — the same way they
 * each resolved the target before.
 */
export function isShortcutEditingKeydown(event: KeyboardEvent): boolean {
  const target = event.target instanceof Element ? event.target : document.activeElement;
  return isShortcutEditingTarget(target);
}

export function shortcutRecorderAction(event: ShortcutLikeEvent, platform = globalThis.navigator?.platform || ""): ShortcutRecorderAction | null {
  // Esc / Backspace are control keys in recording mode and are not recorded (as in VS Code): otherwise "exit recording"
  // and "clear recorded keys" would have no keys left. The cost is that **bare Esc / Backspace bindings can't be recorded** —
  // combinations with modifiers (Mod+Esc etc.) record normally, and bare keys can still be found by text search (e.g.
  // cancelSearch's default Escape). The check deliberately ignores modifier state: Esc must always exit recording mode.
  if (event.key === "Escape") return { type: "exit" };
  if (event.key === "Backspace") return { type: "clear" };

  const shortcut = eventToShortcut(event, platform);
  if (!shortcut) return null;

  // What goes into the search box is the **display string** (⌘ ⇧ W / Ctrl + Shift + W), not the canonical string
  // (Shift+Mod+W): the filter pipeline compares each row's display string (see EditorSettingsDialog's
  // filteredShortcutDefinitions and shortcutDisplay's normalization), so a canonical string would never match
  // any row on macOS.
  return { type: "record", query: formatShortcutDisplay(shortcut, platform) };
}
