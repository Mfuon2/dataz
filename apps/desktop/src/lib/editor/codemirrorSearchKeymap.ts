import type { KeyBinding } from "@codemirror/view";

/**
 * `searchKeymap` in `@codemirror/search` hard-codes `Mod-d` = `selectNextOccurrence`
 * (select the next match with multiple cursors), which conflicts with Dataz's configurable shortcuts:
 *
 * - In Dataz, `Mod+D` defaults to user-configurable actions such as "Duplicate line / Copy current row" (see shortcutRegistry.ts);
 *   once the user assigns `Mod+D` to another action (e.g. changes "New query" to Ctrl+D), searchKeymap's
 *   `Mod-d` matches first in the editor and calls `preventDefault`, so when the event bubbles to window
 *   `defaultPrevented=true`, App.vue's global handleKeydown returns early, and the user's shortcut never fires.
 *
 * So the `Mod-d` binding is removed, letting user-configurable shortcuts take precedence over CodeMirror's hard-coded keys
 * (same approach as the #4544 fix for the Mod+F / Mod+H conflict).
 */
/**
 * #14623: the built-in `Mod-f` = `openSearchPanel` in `searchKeymap` likewise shadows the user-configurable
 * Find shortcut — with Find cleared, the editor still opens the search panel and swallows the event, so the global
 * Focus search can't fire. The filter now works on a set of keys.
 */
export function searchKeymapWithoutModD(searchKeymap: readonly KeyBinding[]): KeyBinding[] {
  return stripKeys(searchKeymap, ["Mod-d", "Mod-f"]);
}

function stripKeys(searchKeymap: readonly KeyBinding[], keys: readonly string[]): KeyBinding[] {
  return searchKeymap.filter((binding) => binding.key === undefined || !keys.includes(binding.key));
}
