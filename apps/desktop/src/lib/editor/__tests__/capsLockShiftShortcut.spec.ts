// @vitest-environment happy-dom

// pi-lens-ignore: typescript:2307
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * #16559: the SQL format shortcut stops working with Caps Lock on.
 *
 * Caps Lock inverts Shift for letters: `event.key` for Shift+F becomes "f" instead of "F", and
 * CodeMirror's keymap first probes character keys by their Shift-less name ("Ctrl-f"), hits the
 * Shift-less Mod+F find binding and swallows the key, so "Shift-Ctrl-f" formatting never runs.
 *
 * This mounts the same extensions QueryEditor wires up: a high-priority DOM handler (key-semantic dispatch) plus
 * a high-priority keymap (CodeMirror's native parsing), dispatches real keydown events on a real EditorView,
 * and asserts which command ran and that unbound combinations are not swallowed.
 */

const winNavigator = {
  maxTouchPoints: 0,
  platform: "Win32",
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36",
  vendor: "",
};

interface KeyInit {
  key: string;
  code: string;
  keyCode: number;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

function keyEvent(init: KeyInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  // KeyboardEvent's init dictionary has no keyCode, but CodeMirror's letter fallback reads
  // `base[keyCode]` (a real webview always provides it); without it #16559 can't be reproduced.
  Object.defineProperty(event, "keyCode", { get: () => init.keyCode });
  return event;
}

interface HarnessOptions {
  platform?: string;
  redo?: () => boolean;
}

async function createQueryEditorShortcutHarness(options: HarnessOptions = {}) {
  const platform = options.platform ?? "Win32";
  vi.stubGlobal("navigator", { ...winNavigator, platform });
  vi.resetModules();

  const [{ EditorState, Prec }, { EditorView, keymap }, { normalizeShortcutSettings, shortcutToCodeMirrorKey }, { createCapsLockShiftShortcutHandler, needsCapsLockShiftGuard }] = await Promise.all([
    import("@codemirror/state"),
    import("@codemirror/view"),
    import("../../editor/shortcutRegistry"),
    import("../../editor/capsLockShiftShortcut"),
  ]);

  const shortcuts = normalizeShortcutSettings(undefined, platform);
  const commands = {
    find: vi.fn(() => true),
    formatSql: vi.fn(() => true),
    undo: vi.fn(() => true),
    redo: vi.fn(options.redo ?? (() => true)),
  };

  // Same shape as runKeymapExtension in QueryEditor.vue: Shift+letter bindings go into the keymap
  // and into the Caps Lock handler's dispatch table.
  const capsLockShiftBindings: { shortcut: string; run: () => boolean; preventDefault: boolean }[] = [];
  const binding = (shortcut: string, run: () => boolean, preventDefault = true) => {
    if (!shortcut) return [];
    if (needsCapsLockShiftGuard(shortcut)) capsLockShiftBindings.push({ shortcut, run, preventDefault });
    return [{ key: shortcutToCodeMirrorKey(shortcut), preventDefault, run }];
  };

  const view = new EditorView({
    parent: document.createElement("div"),
    state: EditorState.create({
      extensions: [
        Prec.high(EditorView.domEventHandlers({ keydown: createCapsLockShiftShortcutHandler(capsLockShiftBindings) })),
        Prec.high(keymap.of([...binding(shortcuts.find, commands.find), ...binding(shortcuts.formatSql, commands.formatSql), ...binding(shortcuts.undo, commands.undo), ...binding(shortcuts.redo, commands.redo)])),
      ],
    }),
  });
  return { view, shortcuts, commands };
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("Shift+letter shortcuts with Caps Lock on (#16559)", () => {
  it("Shift+Ctrl+F still formats with Caps Lock on instead of being taken by find", async () => {
    const { view, commands } = await createQueryEditorShortcutHarness();

    const event = keyEvent({ key: "f", code: "KeyF", keyCode: 70, ctrlKey: true, shiftKey: true });
    view.contentDOM.dispatchEvent(event);

    expect(commands.formatSql).toHaveBeenCalledOnce();
    expect(commands.find).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
    view.destroy();
  });

  it("keeps the existing Shift+Ctrl+F behaviour with Caps Lock off", async () => {
    const { view, commands } = await createQueryEditorShortcutHarness();

    const event = keyEvent({ key: "F", code: "KeyF", keyCode: 70, ctrlKey: true, shiftKey: true });
    view.contentDOM.dispatchEvent(event);

    expect(commands.formatSql).toHaveBeenCalledOnce();
    expect(commands.find).not.toHaveBeenCalled();
    view.destroy();
  });

  it("Ctrl+F without Shift is still find with Caps Lock on", async () => {
    const { view, commands } = await createQueryEditorShortcutHarness();

    const event = keyEvent({ key: "f", code: "KeyF", keyCode: 70, ctrlKey: true });
    view.contentDOM.dispatchEvent(event);

    expect(commands.find).toHaveBeenCalledOnce();
    expect(commands.formatSql).not.toHaveBeenCalled();
    view.destroy();
  });

  it("Shift+Ctrl+Z likewise redoes rather than undoes with Caps Lock on", async () => {
    const { view, commands } = await createQueryEditorShortcutHarness();

    view.contentDOM.dispatchEvent(keyEvent({ key: "z", code: "KeyZ", keyCode: 90, ctrlKey: true, shiftKey: true }));

    expect(commands.redo).toHaveBeenCalledOnce();
    expect(commands.undo).not.toHaveBeenCalled();
    view.destroy();
  });

  it("does not swallow unbound Shift+Ctrl letter combinations", async () => {
    const { view, commands } = await createQueryEditorShortcutHarness();

    const event = keyEvent({ key: "q", code: "KeyQ", keyCode: 81, ctrlKey: true, shiftKey: true });
    view.contentDOM.dispatchEvent(event);

    expect(commands.formatSql).not.toHaveBeenCalled();
    expect(commands.find).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    view.destroy();
  });

  it("does not fall back to the Shift-less binding when the command declines (redo at the end doesn't become undo)", async () => {
    const { view, commands } = await createQueryEditorShortcutHarness({ redo: () => false });

    const event = keyEvent({ key: "z", code: "KeyZ", keyCode: 90, ctrlKey: true, shiftKey: true });
    view.contentDOM.dispatchEvent(event);

    expect(commands.redo).toHaveBeenCalledOnce();
    expect(commands.undo).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
    view.destroy();
  });

  it("with Caps Lock off a declined command still falls through to the keymap, unchanged", async () => {
    const { view, commands } = await createQueryEditorShortcutHarness({ redo: () => false });

    view.contentDOM.dispatchEvent(keyEvent({ key: "Z", code: "KeyZ", keyCode: 90, ctrlKey: true, shiftKey: true }));

    expect(commands.redo).toHaveBeenCalled();
    expect(commands.undo).not.toHaveBeenCalled();
    view.destroy();
  });

  it("Shift+letter alone (no Ctrl / Alt) is plain input: no command fires and nothing is swallowed", async () => {
    const { view, commands } = await createQueryEditorShortcutHarness();

    for (const key of ["F", "f"]) {
      const event = keyEvent({ key, code: "KeyF", keyCode: 70, shiftKey: true });
      view.contentDOM.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(commands.formatSql).not.toHaveBeenCalled();
    expect(commands.find).not.toHaveBeenCalled();
    view.destroy();
  });

  it("Ctrl+F with an uppercase key under Caps Lock is still find", async () => {
    const { view, commands } = await createQueryEditorShortcutHarness();

    view.contentDOM.dispatchEvent(keyEvent({ key: "F", code: "KeyF", keyCode: 70, ctrlKey: true }));

    expect(commands.find).toHaveBeenCalledOnce();
    expect(commands.formatSql).not.toHaveBeenCalled();
    view.destroy();
  });

  it("Shift+Cmd+F on macOS takes the same dispatch path", async () => {
    const { view, commands } = await createQueryEditorShortcutHarness({ platform: "MacIntel" });

    view.contentDOM.dispatchEvent(keyEvent({ key: "f", code: "KeyF", keyCode: 70, metaKey: true, shiftKey: true }));

    expect(commands.formatSql).toHaveBeenCalledOnce();
    expect(commands.find).not.toHaveBeenCalled();
    view.destroy();
  });

  it("Shift+letter bindings with Alt also win over the keymap's Shift-less binding of the same name", async () => {
    vi.stubGlobal("navigator", winNavigator);
    vi.resetModules();
    const [{ EditorState, Prec }, { EditorView, keymap }, { createCapsLockShiftShortcutHandler }] = await Promise.all([import("@codemirror/state"), import("@codemirror/view"), import("../../editor/capsLockShiftShortcut")]);
    const uppercase = vi.fn(() => true);
    const redoSelection = vi.fn(() => true);
    const view = new EditorView({
      parent: document.createElement("div"),
      state: EditorState.create({
        extensions: [Prec.high(EditorView.domEventHandlers({ keydown: createCapsLockShiftShortcutHandler([{ shortcut: "Alt+Shift+U", run: uppercase, preventDefault: true }]) })), Prec.high(keymap.of([{ key: "Alt-u", run: redoSelection }]))],
      }),
    });

    view.contentDOM.dispatchEvent(keyEvent({ key: "u", code: "KeyU", keyCode: 85, altKey: true, shiftKey: true }));

    expect(uppercase).toHaveBeenCalledOnce();
    expect(redoSelection).not.toHaveBeenCalled();
    view.destroy();
  });
});

describe("needsCapsLockShiftGuard", () => {
  it("only handles shortcuts of Shift plus a single letter", async () => {
    const { needsCapsLockShiftGuard } = await import("../../editor/capsLockShiftShortcut");

    expect(needsCapsLockShiftGuard("Shift+Mod+F")).toBe(true);
    expect(needsCapsLockShiftGuard("Mod+Shift+X")).toBe(true);
    expect(needsCapsLockShiftGuard("Alt+Shift+i")).toBe(true);
    expect(needsCapsLockShiftGuard("Mod+F")).toBe(false);
    expect(needsCapsLockShiftGuard("Shift+Mod+1")).toBe(false);
    expect(needsCapsLockShiftGuard("Shift+Mod+Enter")).toBe(false);
    expect(needsCapsLockShiftGuard("")).toBe(false);
    // Multi-stroke chords handle one stroke at a time, or pressing only the last stroke would match.
    expect(needsCapsLockShiftGuard("Shift+K Ctrl+S")).toBe(false);
  });
});
