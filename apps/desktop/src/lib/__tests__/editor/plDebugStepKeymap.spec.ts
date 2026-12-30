// @vitest-environment happy-dom

import { defaultKeymap } from "@codemirror/commands";
import { EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap, runScopeHandlers, type KeyBinding } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import { createPlDebugStepKeyBindings } from "@/lib/editor/plDebugStepShortcut";
import { DEFAULT_SHORTCUT_SETTINGS } from "@/lib/editor/shortcutRegistry";

/**
 * Step keys inside the debug source editor (the second wiring point besides App.vue).
 *
 * What this pins is **coexistence with CodeMirror's built-in keys**: `PlDebugSourceEditor.vue` builds its view with
 * `basicSetup`, whose `@codemirror/commands` `defaultKeymap` contains
 * `{ key: "Mod-i", run: selectParentSyntax, preventDefault: true }`. So
 *  - when stepping is possible it must **win** (Step into runs, `selectParentSyntax` doesn't);
 *  - when stepping isn't possible it must **yield unchanged** (return false, don't rewrite preventDefault ⇒ behaviour is bit-for-bit
 *    the same as before this feature).
 * The second is a guard against "silently eating default keys", so the assertion must land on "the default command still runs".
 */

// CodeMirror resolves `Mod` from the host's navigator.platform at module load, which synthetic events can't affect;
// writing `Mod` explicitly as Meta/Ctrl with matching events makes the behaviour deterministic on any host
// (same approach as codemirrorDefaultKeymap.spec.ts / QueryEditorSearchKeymap.spec.ts).
const platforms = [
  { name: "macOS", modifier: "Meta", event: { metaKey: true } },
  { name: "Windows", modifier: "Ctrl", event: { ctrlKey: true } },
  { name: "Linux", modifier: "Ctrl", event: { ctrlKey: true } },
] as const;

function rewriteMod(bindings: readonly KeyBinding[], modifier: "Meta" | "Ctrl"): KeyBinding[] {
  return bindings.map((binding) => ({ ...binding, key: binding.key?.replace("Mod", modifier) }));
}

/** The Mod-i entry from the real `defaultKeymap` (run replaced by a spy, other fields kept as-is, including preventDefault). */
function builtInModI(modifier: "Meta" | "Ctrl") {
  const binding = defaultKeymap.find((item) => item.key === "Mod-i");
  if (!binding?.run) throw new Error("defaultKeymap no longer binds Mod-i; the conflict this test guards has changed");
  const run = vi.fn(binding.run);
  return { bindings: [{ ...binding, key: `${modifier}-i`, run }] as KeyBinding[], run, binding };
}

interface Harness {
  view: EditorView;
  /** Spy where the step commands land. */
  step: ReturnType<typeof vi.fn>;
  /** Whether the built-in `selectParentSyntax` ran (i.e. whether the default key is still there). */
  builtInParentSyntax: ReturnType<typeof vi.fn>;
  pressModI: (event: KeyboardEventInit) => boolean;
}

function mountHarness(options: { canStep: () => boolean; modifier: "Meta" | "Ctrl"; event: KeyboardEventInit }): Harness {
  const step = vi.fn();
  const builtIn = builtInModI(options.modifier);
  const view = new EditorView({
    parent: document.createElement("div"),
    state: EditorState.create({
      doc: "select (a + b) as total from dual",
      selection: { anchor: 10 },
      extensions: [Prec.highest(keymap.of(rewriteMod(createPlDebugStepKeyBindings({ shortcuts: DEFAULT_SHORTCUT_SETTINGS, canStep: options.canStep, run: step, platform: "Win32" }), options.modifier))), keymap.of(builtIn.bindings)],
    }),
  });
  return {
    view,
    step,
    builtInParentSyntax: builtIn.run,
    pressModI: (event) => runScopeHandlers(view, new KeyboardEvent("keydown", { key: "i", ...event }), "editor"),
  };
}

describe("debug source editor step bindings", () => {
  it("binds the three ODC step keys and declares no preventDefault of its own", () => {
    const bindings = createPlDebugStepKeyBindings({ shortcuts: DEFAULT_SHORTCUT_SETTINGS, canStep: () => true, run: () => undefined, platform: "Win32" });

    expect(bindings.map((binding) => binding.key)).toEqual(["Mod-i", "Mod-o", "Mod-p"]);
    // When yielding the key, basicSetup's consumption semantics must not be rewritten: preventDefault is left entirely to defaultKeymap.
    for (const binding of bindings) expect(binding.preventDefault).toBeUndefined();
  });

  it("honours a rebind and skips actions the user unbound", () => {
    const bindings = createPlDebugStepKeyBindings({ shortcuts: { stepOver: "Ctrl+Alt+O", stepInto: "" }, canStep: () => true, run: () => undefined, platform: "Win32" });

    // An unbound stepInto simply disappears; the order is still stepOut → stepOver.
    expect(bindings.map((binding) => binding.key)).toEqual(["Mod-o", "Ctrl-Alt-o"]);
  });

  it("returns false from run instead of claiming a key it cannot use", () => {
    const run = vi.fn();
    const bindings = createPlDebugStepKeyBindings({ shortcuts: DEFAULT_SHORTCUT_SETTINGS, canStep: () => false, run, platform: "Win32" });

    for (const binding of bindings) expect(binding.run?.({} as never)).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  for (const { name, modifier, event } of platforms) {
    it(`${name}: Step into wins Mod-i while the session can step, and selectParentSyntax does not run`, () => {
      const harness = mountHarness({ canStep: () => true, modifier, event });

      expect(harness.pressModI(event)).toBe(true);
      expect(harness.step).toHaveBeenCalledExactlyOnceWith("stepInto");
      expect(harness.builtInParentSyntax).not.toHaveBeenCalled();
      harness.view.destroy();
    });

    it(`${name}: the built-in Mod-i command still runs when the debugger cannot step`, () => {
      const harness = mountHarness({ canStep: () => false, modifier, event });

      // For one key, CodeMirror's keymap "runs the higher-priority run first, and if it returns false moves on to the next",
      // so this proves both "we didn't handle it" and "the default command really ran".
      expect(harness.pressModI(event)).toBe(true);
      expect(harness.step).not.toHaveBeenCalled();
      expect(harness.builtInParentSyntax).toHaveBeenCalledOnce();
      harness.view.destroy();
    });

    it(`${name}: an unbindable session leaves the editor keymap exactly as it was before this feature`, () => {
      // Control group: with no debug keys installed at all, Mod-i still lands on the built-in command, showing that the
      // "yield" above isn't a coincidence, and keeping this guard meaningful if the spy wiring ever changes.
      const builtIn = builtInModI(modifier);
      const view = new EditorView({
        parent: document.createElement("div"),
        state: EditorState.create({ doc: "select 1", selection: { anchor: 3 }, extensions: [keymap.of(builtIn.bindings)] }),
      });

      expect(runScopeHandlers(view, new KeyboardEvent("keydown", { key: "i", ...event }), "editor")).toBe(true);
      expect(builtIn.run).toHaveBeenCalledOnce();
      view.destroy();
    });
  }
});
