// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";
import { isShortcutEditingKeydown, isShortcutEditingTarget, shortcutRecorderAction } from "@/lib/editor/shortcutRecorder";
import { formatShortcutDisplay, normalizeShortcutSearch } from "@/lib/editor/shortcutDisplay";

// #11787: translating keys pressed while recording → search text. Assertions have two layers:
//   1. Which action a single key press becomes (record / exit / clear / keep waiting);
//   2. The recorded text must normalize to the same key as "the binding chip rendered on the row"; this is the feature's
//      load-bearing contract, and getting one side wrong shows up only on macOS as "recorded but not found".
describe("shortcut recorder key translation", () => {
  it("turns a pressed combination into the display string a bound row renders", () => {
    expect(shortcutRecorderAction({ key: "w", ctrlKey: true, shiftKey: true }, "Win32")).toEqual({ type: "record", query: "Ctrl + Shift + W" });
    expect(shortcutRecorderAction({ key: "/", ctrlKey: true }, "Win32")).toEqual({ type: "record", query: "Ctrl + /" });
    expect(shortcutRecorderAction({ key: "Enter", ctrlKey: true }, "Win32")).toEqual({ type: "record", query: "Ctrl + ↵" });
  });

  it("normalizes to the same key as the stored binding on every platform", () => {
    const cases = [
      ["Win32", { key: "w", ctrlKey: true, shiftKey: true }, "Shift+Mod+W"],
      ["MacIntel", { key: "w", metaKey: true, shiftKey: true }, "Shift+Mod+W"],
      ["MacIntel", { key: "Enter", metaKey: true }, "Mod+Enter"],
    ] as const;

    for (const [platform, pressed, stored] of cases) {
      const action = shortcutRecorderAction(pressed, platform);
      expect(action?.type).toBe("record");
      const query = action?.type === "record" ? action.query : "";
      expect(normalizeShortcutSearch(query)).toBe(normalizeShortcutSearch(formatShortcutDisplay(stored, platform)));
    }
  });

  it("keeps waiting while only a modifier is held", () => {
    expect(shortcutRecorderAction({ key: "Control", ctrlKey: true }, "Win32")).toBeNull();
    expect(shortcutRecorderAction({ key: "Shift", shiftKey: true }, "Win32")).toBeNull();
    expect(shortcutRecorderAction({ key: "Meta", metaKey: true }, "MacIntel")).toBeNull();
    expect(shortcutRecorderAction({ key: "Alt", altKey: true }, "Win32")).toBeNull();
  });

  it("keeps Esc and Backspace as recorder controls", () => {
    expect(shortcutRecorderAction({ key: "Escape" }, "Win32")).toEqual({ type: "exit" });
    // Modifier state doesn't affect Esc: recording must always be exitable.
    expect(shortcutRecorderAction({ key: "Escape", ctrlKey: true }, "Win32")).toEqual({ type: "exit" });
    expect(shortcutRecorderAction({ key: "Backspace" }, "Win32")).toEqual({ type: "clear" });
  });

  it("still records keys that carry their own default binding", () => {
    // deleteCurrentRow's default key is Delete: it must be recorded as usual, otherwise that row's action could never
    // find itself while recording. What goes into the search box is the display string (Delete renders as "Del" on Win32), the same source as the row's
    // chip, so it still matches after normalization.
    expect(shortcutRecorderAction({ key: "Delete" }, "Win32")).toEqual({ type: "record", query: formatShortcutDisplay("Delete", "Win32") });
    expect(shortcutRecorderAction({ key: "F5" }, "Win32")).toEqual({ type: "record", query: "F5" });
    expect(shortcutRecorderAction({ key: "Tab" }, "Win32")).toEqual({ type: "record", query: "Tab" });
  });

  it("ignores keys pressed while an IME is composing", () => {
    expect(shortcutRecorderAction({ key: "w", ctrlKey: true, isComposing: true }, "Win32")).toBeNull();
  });
});

// App.vue's three capture-phase branches rely on this check to yield to surfaces that "own keyboard input":
// getting it wrong causes side effects like "recording Ctrl+P also pops up quick open" or "recording Ctrl+F steals focus".
// Real KeyboardEvents are fired at real elements here, asserting the production function's observable result.
describe("shortcut editing surfaces own the keyboard", () => {
  function keydownOn(element: Element, init: KeyboardEventInit = { key: "p", ctrlKey: true }): KeyboardEvent {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    element.dispatchEvent(event);
    return event;
  }

  it("recognizes the per-row, SQL and #11787 recorder surfaces", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const rowInput = document.createElement("input");
    rowInput.dataset.shortcutInput = "formatSql";
    const sqlInput = document.createElement("input");
    sqlInput.dataset.sqlShortcutInput = "dialog";
    const recorder = document.createElement("button");
    recorder.dataset.shortcutRecorder = "active";
    const recorderIcon = document.createElement("span");
    recorder.append(recorderIcon);
    const plainButton = document.createElement("button");
    host.append(rowInput, sqlInput, recorder, plainButton);

    expect(isShortcutEditingKeydown(keydownOn(rowInput))).toBe(true);
    expect(isShortcutEditingKeydown(keydownOn(sqlInput))).toBe(true);
    expect(isShortcutEditingKeydown(keydownOn(recorder))).toBe(true);
    // Focus may land on an icon inside the button: it still counts as the recording surface (closest matches upward).
    expect(isShortcutEditingKeydown(keydownOn(recorderIcon))).toBe(true);

    expect(isShortcutEditingKeydown(keydownOn(plainButton))).toBe(false);
    expect(isShortcutEditingKeydown(keydownOn(document.body))).toBe(false);
    expect(isShortcutEditingTarget(null)).toBe(false);
  });

  it("falls back to the focused element when the event carries no element target", () => {
    // A capture-phase handler may get an event target that isn't an element (e.g. dispatched on window):
    // then decide by the focused element, consistent with how App.vue's three branches each resolved target before.
    const recorder = document.createElement("button");
    recorder.dataset.shortcutRecorder = "active";
    const plainButton = document.createElement("button");
    document.body.append(recorder, plainButton);

    const windowEvent = keydownOn(window);
    recorder.focus();
    expect(isShortcutEditingKeydown(windowEvent)).toBe(true);

    plainButton.focus();
    expect(isShortcutEditingKeydown(windowEvent)).toBe(false);
  });
});
