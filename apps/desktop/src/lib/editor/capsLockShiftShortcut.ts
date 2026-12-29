import { matchesShortcut } from "@/lib/editor/keyboardShortcuts";
import { parseShortcutParts } from "@/lib/editor/shortcutDisplay";
// pi-lens-ignore: typescript:2307
import type { EditorView } from "@codemirror/view";

const LETTER_KEY_RE = /^[A-Za-z]$/;

/**
 * Shift + single-letter shortcuts stop working when Caps Lock is on (#16559).
 *
 * Caps Lock inverts Shift's effect on letter case: the `event.key` of Shift+F changes from "F" to "f".
 * CodeMirror's keymap first probes character keys by their name **without Shift**
 * (`modifiers(name, event, !isChar)` → "Ctrl-f"), and lower-case f matches the same-named binding without Shift
 * (Mod+F find), so find swallows the key press and the "Shift-Ctrl-f" format binding never gets a chance.
 *
 * Such combinations are instead dispatched by {@link createCapsLockShiftShortcutHandler} before the keymap, by key
 * semantics: `matchesShortcut` normalizes case and checks shiftKey explicitly, independent of the case of `event.key`.
 */
export function needsCapsLockShiftGuard(shortcut: string): boolean {
  const trimmed = shortcut.trim();
  // Multi-stroke combinations handle one stroke at a time; leave them to the keymap: otherwise "Shift+K Ctrl+S" would be split into
  // ["Shift", "K Ctrl", "S"], and pressing Shift+S alone would match.
  if (!trimmed || /\s/.test(trimmed)) return false;
  const parts = parseShortcutParts(trimmed);
  if (parts.length < 2) return false;
  if (!LETTER_KEY_RE.test(parts[parts.length - 1] ?? "")) return false;
  return parts.slice(0, -1).includes("Shift");
}

export interface CapsLockShiftShortcutBinding {
  shortcut: string;
  run: (view: EditorView) => boolean;
  /** Same as the keymap binding's `preventDefault`: whether to swallow the key when the command declines to run. */
  preventDefault: boolean;
}

/** Runs Shift+letter bindings before CodeMirror's keymap resolution, so same-named bindings without Shift don't take over under Caps Lock. */
export function createCapsLockShiftShortcutHandler(bindings: readonly CapsLockShiftShortcutBinding[], platform = globalThis.navigator?.platform || ""): (event: KeyboardEvent, view: EditorView) => boolean {
  return (event, view) => {
    if (!event.shiftKey || event.defaultPrevented || event.isComposing) return false;
    for (const binding of bindings) {
      if (!matchesShortcut(event, binding.shortcut, platform)) continue;
      if (binding.run(view)) {
        event.preventDefault();
        return true;
      }
      // With Caps Lock on, a letter key's `event.key` is lower case. If we let it through when the command declines, the event falls back to
      // the keymap's "without Shift" name probe and is taken by the same-named binding without Shift (Shift+Mod+Z → Mod+Z undo).
      // Swallow the key here, matching the keymap's `preventDefault: true` behaviour when Caps Lock is off.
      if (binding.preventDefault && /^[a-z]$/.test(event.key)) {
        event.preventDefault();
        return true;
      }
      return false;
    }
    return false;
  };
}
