import { matchesShortcut, type ShortcutLikeEvent } from "@/lib/editor/keyboardShortcuts";
import { normalizeShortcutSettings, shortcutToCodeMirrorKey, type ShortcutActionId, type ShortcutSettings } from "@/lib/editor/shortcutRegistry";
import type { KeyBinding } from "@codemirror/view";

/**
 * Step shortcut matching for the PL/SQL debugger.
 *
 * The bindings themselves are registered in the `debug` scope of `shortcutRegistry` (`stepInto` / `stepOut` /
 * `stepOver`, defaulting to `Mod+I` / `Mod+O` / `Mod+P`), and users can rebind them in settings. This module only decides
 * **in which context and which key maps to which command**, pulling that logic out of `App.vue` (5k+ lines, not
 * unit-testable) so it becomes an assertable invariant.
 *
 * Why context matching is needed instead of registering the three keys as global shortcuts:
 * `Mod+P` is already the global `quickOpen` (the quickOpen branch in `App.vue` runs at
 * window level regardless of focus). ODC likewise **only honours these three keys while debugging**
 * (`odc-client-ref/src/page/Workspace/components/PLPage/index.tsx:375-395`,
 * all three `run`s are guarded by `this.debugMode.get()`), so Dataz must also yield by context:
 * outside the debug tab these three keys behave **exactly as before**.
 */
export type PlDebugStepCommand = "stepInto" | "stepOut" | "stepOver";

/** Command → registry action id. They share names, but the explicit map keeps a future rename from silently breaking the match. */
export const PL_DEBUG_STEP_ACTION_IDS: Record<PlDebugStepCommand, ShortcutActionId> = {
  stepInto: "stepInto",
  stepOut: "stepOut",
  stepOver: "stepOver",
};

/**
 * Same declaration order as ODC's `addAction`: `KeyI` → step into, `KeyO` → step out, `KeyP` → step over.
 * Order only matters when one event matches several bindings (which can't happen in a normal setup, since the three
 * are mutually exclusive keys in the same scope and `findShortcutConflict` blocks duplicate bindings).
 */
const PL_DEBUG_STEP_COMMANDS: PlDebugStepCommand[] = ["stepInto", "stepOut", "stepOver"];

export interface PlDebugStepContext {
  /**
   * The foreground tab is the PL/SQL debugger (`activeTab.mode === "pl-debug"`). When false,
   * this module returns null for **every** key — this is the single switch for "no global hijacking".
   */
  isDebugTab: boolean;
  /**
   * The session can accept a step: a live debug session exists and no resume is in flight. Mirrors the toolbar buttons'
   * `disabled` condition (`store.busy || store.terminated || !store.hasSession`);
   * keyboard and buttons must agree on availability, or a queued second `continue` makes the two sides diverge.
   */
  canStep: boolean;
  /**
   * The event happened inside an open dialog/alert dialog. When true this module yields — otherwise, with a settings
   * page floating over the debug tab, `Mod+P` would step instead of taking its usual branch. Callers check it the repo's usual way:
   * `target?.closest('[role="dialog"], [role="alertdialog"]')`.
   */
  insideDialog?: boolean;
  /**
   * The event target is an editable element (input/textarea/select, or a contenteditable host). When true
   * this module yields: letter keys in those elements belong to the input, and the debugger must not treat `Mod+I/O/P` as steps.
   * Checked with `isPlDebugEditableTarget(e.target)` (exported here for unit tests and reuse).
   */
  insideEditable?: boolean;
  shortcuts?: Partial<ShortcutSettings>;
  platform?: string;
}

/**
 * Whether the event target is editable — the "key belongs to an input" check.
 *
 * Uses duck typing instead of `instanceof HTMLInputElement`: this module is asserted directly in node-environment
 * unit tests, and the check only needs the tag name and `isContentEditable`. The ancestor chain is also matched against
 * `[contenteditable='true'], [role='textbox']`, covering focus on inner nodes of a contenteditable host
 * (the contentDOM of rich-text/code editors), following the repo's existing dialog/selection helpers.
 */
export function isPlDebugEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as { tagName?: unknown; isContentEditable?: unknown; closest?: unknown };
  const tag = typeof element.tagName === "string" ? element.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (element.isContentEditable === true) return true;
  if (typeof element.closest !== "function") return false;
  return !!(element as Element).closest("[contenteditable='true'], [role='textbox']");
}

/**
 * The debug step command an event maps to; null outside the debug context or when no binding matches.
 *
 * null means "hand back to the following branches": `App.vue` still runs existing branches such as
 * `isQuickOpenShortcut` after this check, so `Mod+P` outside the debug tab still opens Quick Open.
 */
export function resolvePlDebugStepShortcut(event: ShortcutLikeEvent, context: PlDebugStepContext): PlDebugStepCommand | null {
  if (!context.isDebugTab || !context.canStep) return null;
  // Dialogs own their keys: with a settings page (or any dialog) floating over the debug tab, Mod+I/O/P must go back to
  // their usual branches instead of stepping. The caller decides — it has the event target and follows the repo's
  // `closest('[role="dialog"], [role="alertdialog"]')` convention (`App.vue` gates
  // `openTableStructureEditor` and similar targets the same way). Editor key bindings don't pass through here,
  // so the debug source view's bindings are unaffected.
  if (context.insideDialog) return null;
  // Inputs own their keys too (`Mod+I/O/P` are letter keys; accidentally stepping while typing is the most annoying kind of bug).
  // Returning null "hands back to the following branches": `Mod+P` is still the global quickOpen,
  // and `Mod+I/O` trigger nothing — exactly the same as outside the debug tab.
  // **The debug source editor is unaffected**: CodeMirror's keydown is attached to the editor DOM and bubbles before window,
  // and `PlDebugSourceEditor` already installs its own step bindings with `Prec.highest` (see
  // `createPlDebugStepKeyBindings`), so the event is consumed there and never reaches this check.
  if (context.insideEditable) return null;
  if (event.isComposing) return null;
  const platform = context.platform ?? globalThis.navigator?.platform ?? "";
  const shortcuts = normalizeShortcutSettings(context.shortcuts, platform);
  for (const command of PL_DEBUG_STEP_COMMANDS) {
    if (matchesShortcut(event, shortcuts[PL_DEBUG_STEP_ACTION_IDS[command]], platform)) return command;
  }
  return null;
}

export function dispatchPlDebugStepShortcut(event: KeyboardEvent, context: Omit<PlDebugStepContext, "insideDialog" | "insideEditable"> & { run: (command: PlDebugStepCommand) => void }): boolean {
  if (event.defaultPrevented) return false;
  const target = event.target instanceof Element ? event.target : null;
  const command = resolvePlDebugStepShortcut(event, { ...context, insideDialog: !!target?.closest('[role="dialog"], [role="alertdialog"]'), insideEditable: isPlDebugEditableTarget(target) });
  if (!command) return false;
  event.preventDefault();
  event.stopPropagation();
  context.run(command);
  return true;
}

export interface PlDebugStepKeyBindingsOptions {
  /** Current shortcut settings; rebuilding the bindings after a rebind is enough. */
  shortcuts?: Partial<ShortcutSettings>;
  /**
   * Whether the session can accept a step. When false the binding **returns false**, handing the key back to the editor default
   * (`Mod-i` is still `selectParentSyntax`), so this feature takes no part in the key press at all.
   */
  canStep: () => boolean;
  /** Performs the step; command names match the store actions. */
  run: (command: PlDebugStepCommand) => void;
  platform?: string;
}

/**
 * Bindings inside the debug source editor (the caller installs them with `Prec.highest(keymap.of(...))`).
 *
 * Why bind inside the editor too: `PlDebugSourceEditor.vue` builds its view with CodeMirror's
 * `basicSetup`, which includes `defaultKeymap` from `@codemirror/commands`,
 * where `{ key: "Mod-i", run: selectParentSyntax, preventDefault: true }` **monopolizes**
 * Ctrl/Cmd+I. CodeMirror's keydown is attached to the editor contentDOM (bubbling before window),
 * and `buildKeymap` **OR-merges** same-key bindings with `if (preventDefault) binding.preventDefault = true`:
 * whether `selectParentSyntax` returns true (the cursor has a parent syntax node, which it selects) or
 * false (no parent node, does nothing), `runScopeHandlers` returns true. So
 * `if (e.defaultPrevented) return;` at the top of `App.vue` always yields — **without an editor binding,
 * Step into never works while the editor has focus**, and the editor is the debug tab's main focus surface.
 * (The control group in plDebugStepKeymap.spec.ts pins this down: with only defaultKeymap installed,
 * even the "no syntax tree, selectParentSyntax returns false" case is already handled.)
 *
 * ODC binds these three actions to the **editor** as well (Monaco `addAction` in
 * `PLPage/index.tsx:375-395`); this function matches it.
 *
 * Precedence must be above `basicSetup`: otherwise `defaultKeymap` matches first and the step never runs.
 *
 * **No `preventDefault`**: CodeMirror already consumes this key in the editor; returning false when `canStep()`
 * is false means "the whole chain behaves exactly as before this feature", not "pass the event to
 * window". The window-level branch in `App.vue` handles focus **outside** the editor (toolbar / variables panel /
 * call stack), which is where it is irreplaceable.
 */
export function createPlDebugStepKeyBindings(options: PlDebugStepKeyBindingsOptions): KeyBinding[] {
  const platform = options.platform ?? globalThis.navigator?.platform ?? "";
  const shortcuts = normalizeShortcutSettings(options.shortcuts, platform);
  // Reverse index from CodeMirror key → command; unbound (empty) and duplicate keys are both handled by the former.
  const commandByKey = new Map<string, PlDebugStepCommand>();
  for (const command of PL_DEBUG_STEP_COMMANDS) {
    const key = shortcutToCodeMirrorKey(shortcuts[PL_DEBUG_STEP_ACTION_IDS[command]]);
    if (key && !commandByKey.has(key)) commandByKey.set(key, command);
  }
  // Deliberately no preventDefault: yielding the key doesn't change basicSetup's existing consumption semantics.
  return [...commandByKey].map(([key, command]) => ({
    key,
    run: () => {
      if (!options.canStep()) return false;
      options.run(command);
      return true;
    },
  }));
}
