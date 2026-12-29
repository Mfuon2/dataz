// @vitest-environment happy-dom

import { createApp, defineComponent, h, nextTick, type App } from "vue";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createPinia } from "pinia";
import { DEFAULT_EDITOR_SETTINGS } from "@/stores/settingsStore";

// #11787: "record keys" on the shortcuts tab. Two load-bearing claims:
//   1. The recorded combo is written into the **existing search box**, so filtering/conflict badges/scope groups reuse the existing pipeline;
//   2. Recording swallows keys (preventDefault + stop propagation) and doesn't run the real shortcut command.
// Drive the real controls here, so "wrote into some ref" isn't mistaken for proof of behaviour.

const hoisted = vi.hoisted(() => ({ shortcuts: {} as Record<string, string>, hostRecording: [] as boolean[] }));

vi.mock("vue-i18n", async () => {
  const { ref } = await import("vue");
  const locale = ref("en");
  // Interpolate params so count assertions can read them (real vue-i18n folds them
  // into the message text).
  const t = (key: string, params?: Record<string, unknown>) => {
    if (!params) return key;
    const suffix = Object.keys(params)
      .sort()
      .map((name) => `${name}=${String(params[name])}`)
      .join(" ");
    return suffix ? `${key} ${suffix}` : key;
  };
  return {
    createI18n: () => ({ global: { t, locale }, install: () => undefined }),
    useI18n: () => ({ t, locale }),
  };
});

vi.mock("@/components/ui/dialog", async () => {
  const { defineComponent, h } = await import("vue");
  const passthrough = defineComponent({
    setup(_props, { slots }) {
      return () => h("div", slots.default?.());
    },
  });
  return {
    Dialog: passthrough,
    DialogContent: passthrough,
    DialogFooter: passthrough,
    DialogHeader: passthrough,
    DialogTitle: passthrough,
  };
});

vi.mock("@/components/ui/button", async () => {
  const { defineComponent, h } = await import("vue");
  return {
    Button: defineComponent({
      inheritAttrs: false,
      setup(props, { attrs, slots }) {
        return () => h("button", { ...attrs, disabled: (props as { disabled?: boolean }).disabled ? true : undefined }, slots.default?.());
      },
      props: { disabled: { type: Boolean, default: false } },
    }),
  };
});

// ChangelogPanel fires a network fetch on mount (About tab); irrelevant here.
vi.mock("@/components/settings/ChangelogPanel.vue", async () => {
  const { defineComponent } = await import("vue");
  return { default: defineComponent({ setup: () => () => null }) };
});

// Back the store composable with a stub so the dialog boots without the Tauri backend,
// but read `shortcuts` through the hoisted object so each test can seed the
// configuration it wants before mounting.
vi.mock("@/stores/settingsStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/stores/settingsStore")>();
  const store = {
    settingsPageActive: false,
    editorSettings: {
      ...actual.DEFAULT_EDITOR_SETTINGS,
      get shortcuts() {
        return hoisted.shortcuts;
      },
    },
    desktopSettings: actual.DEFAULT_DESKTOP_SETTINGS,
    mcpGlobalPolicy: { configured: false, readOnly: false },
    aiConfigs: [],
    aiDefaultTemplatesByDbType: {},
    defaultAiMode: "ask",
    restoreLastConversation: false,
    initMcpGlobalPolicy: vi.fn(async () => undefined),
    updateMcpGlobalPolicy: vi.fn(async () => undefined),
    initAiConfigs: vi.fn(async () => undefined),
    initDesktopSettings: vi.fn(async () => undefined),
    updateEditorSettingsAndPersist: vi.fn(async () => undefined),
    updateEditorSettings: vi.fn(),
    persistEditorSettings: vi.fn(async () => undefined),
    updateDesktopSettings: vi.fn(async () => undefined),
    reloadAiConfigs: vi.fn(async () => undefined),
    removeTemplateFromDefaultAndLastUsed: vi.fn(),
    setDefaultTemplatesForDbType: vi.fn(),
    updateAiConfigItem: vi.fn(),
    createAiConfig: vi.fn(),
    deleteAiConfig: vi.fn(),
    setDefaultAiConfig: vi.fn(),
    setDefaultAiMode: vi.fn(),
    setRestoreLastConversation: vi.fn(),
  };
  return { ...actual, useSettingsStore: () => store };
});

// The dialog already resolves this module for its other Tauri calls; here the host-side
// recording flag is recorded instead of invoked so the wiring is observable.
vi.mock("@/lib/backend/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/backend/api")>();
  return {
    ...actual,
    setShortcutRecording: (recording: boolean) => {
      hoisted.hostRecording.push(recording);
      return Promise.resolve();
    },
  };
});

import EditorSettingsDialog from "../EditorSettingsDialog.vue";

if (!("ResizeObserver" in globalThis)) {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// The pill and the recorded text are both display strings, so pin the platform
// instead of branching on the host's: the expectations below are spelled for
// Windows/Linux ("Ctrl + K"), which is what CI and this machine run.
const platformDescriptor = Object.getOwnPropertyDescriptor(globalThis.navigator, "platform");
beforeAll(() => {
  Object.defineProperty(globalThis.navigator, "platform", { value: "Win32", configurable: true });
});
afterAll(() => {
  if (platformDescriptor) Object.defineProperty(globalThis.navigator, "platform", platformDescriptor);
});

const mountedApps: Array<{ app: App; host: HTMLElement }> = [];

afterEach(() => {
  for (const { app, host } of mountedApps.splice(0)) {
    app.unmount();
    host.remove();
  }
});

async function flushAsyncUpdates() {
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

function defaults() {
  return { ...DEFAULT_EDITOR_SETTINGS.shortcuts };
}

async function mountShortcutsTab() {
  hoisted.hostRecording = [];
  const host = document.createElement("div");
  document.body.append(host);
  const app = createApp(defineComponent({ setup: () => () => h(EditorSettingsDialog, { variant: "page", initialTab: "shortcuts" }) }));
  app.use(createPinia());
  app.mount(host);
  mountedApps.push({ app, host });
  await flushAsyncUpdates();
  return host;
}

const shortcutsPane = (host: HTMLElement) => host.querySelector<HTMLElement>('[data-settings-search-id="shortcuts"]')!;

const searchInput = (host: HTMLElement) => shortcutsPane(host).querySelector<HTMLInputElement>('input[placeholder="settings.shortcutSearchPlaceholder"]')!;

const recorderButton = (host: HTMLElement) => shortcutsPane(host).querySelector<HTMLButtonElement>('[data-shortcut-recorder], button[aria-label="settings.shortcutRecordKeys"]')!;

const rows = (host: HTMLElement) => [...shortcutsPane(host).querySelectorAll<HTMLElement>(".settings-shortcut-row")];

const visibleRowIds = (host: HTMLElement) => rows(host).map((row) => row.querySelector<HTMLInputElement>("input[data-shortcut-input]")!.dataset.shortcutInput!);

function pressKeys(target: HTMLElement, init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe("EditorSettingsDialog shortcut key recording (behaviour)", () => {
  it("records a pressed combination into the search box and filters the list to it", async () => {
    hoisted.shortcuts = defaults();
    const host = await mountShortcutsTab();
    const button = recorderButton(host);
    const search = searchInput(host);

    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(shortcutsPane(host).textContent).not.toContain("settings.shortcutRecordKeysRecordingHint");

    button.click();
    await flushAsyncUpdates();

    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.getAttribute("data-shortcut-recorder")).toBe("active");
    // On desktop the host must release WebView2's browser accelerator keys (F5/Ctrl+R, Ctrl+F, F12…) while recording,
    // otherwise they're consumed before the page: they can't be recorded, and F5 reloads the webview and loses the recording state.
    expect(hoisted.hostRecording).toEqual([true]);
    expect(shortcutsPane(host).textContent).toContain("settings.shortcutRecordKeysRecordingHint");

    pressKeys(button, { key: "k", ctrlKey: true, shiftKey: true });
    await flushAsyncUpdates();

    // deleteLine is the only action bound to Shift+Mod+K in the defaults.
    expect(search.value).toBe("Ctrl + Shift + K");
    expect(visibleRowIds(host)).toEqual(["deleteLine"]);
  });

  it("finds every action sharing the combination, and reports their conflict", async () => {
    // The reported pain point (#11787) is hunting conflicts: the same chord on two
    // actions must both show up once the chord is recorded.
    hoisted.shortcuts = { ...defaults(), find: "Ctrl+Shift+K" };
    const host = await mountShortcutsTab();

    recorderButton(host).click();
    await flushAsyncUpdates();
    pressKeys(recorderButton(host), { key: "k", ctrlKey: true, shiftKey: true });
    await flushAsyncUpdates();

    const ids = visibleRowIds(host);
    expect(ids).toContain("deleteLine");
    expect(ids).toContain("find");
    // Conflict badges / group counts follow the same search pipeline, so the
    // duplicate is reported without any extra wiring.
    expect(shortcutsPane(host).textContent).toContain("settings.shortcutConflictBadge");
  });

  it("swallows the pressed combination instead of running it", async () => {
    hoisted.shortcuts = defaults();
    const host = await mountShortcutsTab();
    const button = recorderButton(host);
    button.click();
    await flushAsyncUpdates();

    // App.vue's global handler returns early on `defaultPrevented`; a combination that
    // would otherwise close the tab must not reach anything outside the recorder.
    let reachedDocument = false;
    const listener = () => {
      reachedDocument = true;
    };
    document.addEventListener("keydown", listener);
    const event = pressKeys(button, { key: "w", ctrlKey: true });
    document.removeEventListener("keydown", listener);

    expect(event.defaultPrevented).toBe(true);
    expect(reachedDocument).toBe(false);
  });

  it("keeps waiting while only a modifier is held, then exits on Esc and clears on Backspace", async () => {
    hoisted.shortcuts = defaults();
    const host = await mountShortcutsTab();
    const button = recorderButton(host);
    const search = searchInput(host);
    button.click();
    await flushAsyncUpdates();

    pressKeys(button, { key: "Control", ctrlKey: true });
    await flushAsyncUpdates();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(search.value).toBe("");

    pressKeys(button, { key: "k", ctrlKey: true, shiftKey: true });
    await flushAsyncUpdates();
    expect(search.value).toBe("Ctrl + Shift + K");

    // Esc leaves recording but keeps what was recorded, so the filtered list stays.
    pressKeys(button, { key: "Escape" });
    await flushAsyncUpdates();
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.hasAttribute("data-shortcut-recorder")).toBe(false);
    expect(search.value).toBe("Ctrl + Shift + K");
    expect(visibleRowIds(host)).toEqual(["deleteLine"]);

    button.click();
    await flushAsyncUpdates();
    pressKeys(button, { key: "Backspace" });
    await flushAsyncUpdates();
    expect(search.value).toBe("");
    expect(visibleRowIds(host).length).toBeGreaterThan(1);
  });

  it("shows the empty state for a combination nothing is bound to", async () => {
    hoisted.shortcuts = defaults();
    const host = await mountShortcutsTab();

    recorderButton(host).click();
    await flushAsyncUpdates();
    pressKeys(recorderButton(host), { key: "u", ctrlKey: true, altKey: true, shiftKey: true });
    await flushAsyncUpdates();

    // Modifier order comes from the shared display formatter (Shift before Alt), so the
    // recorded text is spelled exactly like a pill would be.
    expect(searchInput(host).value).toBe("Ctrl + Shift + Alt + U");
    expect(rows(host).length).toBe(0);
    expect(shortcutsPane(host).textContent).toContain("settings.shortcutSearchNoResults");
  });

  it("leaves recording when focus moves inside the app", async () => {
    hoisted.shortcuts = defaults();
    const host = await mountShortcutsTab();
    const button = recorderButton(host);
    button.click();
    await flushAsyncUpdates();
    expect(button.getAttribute("aria-pressed")).toBe("true");

    // Only moving focus elsewhere within the app (clicking the search box or a row) really abandons recording.
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    try {
      searchInput(host).focus();
      await flushAsyncUpdates();
    } finally {
      hasFocus.mockRestore();
    }

    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.hasAttribute("data-shortcut-recorder")).toBe(false);
    expect(shortcutsPane(host).textContent).not.toContain("settings.shortcutRecordKeysRecordingHint");
    // Leaving recording must restore the host-side switch too, otherwise browser accelerator keys stay disabled.
    expect(hoisted.hostRecording).toEqual([true, false]);
  });

  it("survives losing the window and re-arms the recorder when the window comes back", async () => {
    hoisted.shortcuts = defaults();
    const host = await mountShortcutsTab();
    const button = recorderButton(host);
    button.click();
    await flushAsyncUpdates();

    // Combos grabbed by the system (Win+*, Alt+Tab, system hotkeys) take window focus away: the key never reaches the page,
    // but recording must stay active, otherwise keys pressed after returning to Dataz run as ordinary shortcuts.
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    try {
      window.dispatchEvent(new Event("blur"));
      // Real blur: when the window loses focus the browser hands focus back to body.
      button.blur();
      await flushAsyncUpdates();
      expect(button.getAttribute("aria-pressed")).toBe("true");
      // When the window isn't in front, other apps grab the keys first: the hint must change wording, otherwise silently waiting looks
      // like the feature is broken (field feedback on #11787).
      expect(shortcutsPane(host).textContent).toContain("settings.shortcutRecordKeysWindowInactive");
      expect(shortcutsPane(host).textContent).not.toContain("settings.shortcutRecordKeysRecordingHint");

      // Back in Dataz: focus returns to the record button automatically, the hint returns to normal, and recording continues.
      window.dispatchEvent(new Event("focus"));
      await flushAsyncUpdates();
    } finally {
      hasFocus.mockRestore();
    }

    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(button);
    expect(shortcutsPane(host).textContent).toContain("settings.shortcutRecordKeysRecordingHint");
    // Window blur doesn't end recording: the host side must not be restored (otherwise WebView2 eats browser accelerator keys again after returning to Dataz).
    expect(hoisted.hostRecording).toEqual([true]);

    pressKeys(button, { key: "k", ctrlKey: true, shiftKey: true });
    await flushAsyncUpdates();
    expect(searchInput(host).value).toBe("Ctrl + Shift + K");
  });

  it("records keys that would otherwise activate the button itself", async () => {
    hoisted.shortcuts = defaults();
    const host = await mountShortcutsTab();
    const button = recorderButton(host);
    button.click();
    await flushAsyncUpdates();

    // Space/Enter are the button's default activation keys: recording must swallow them rather than click itself off.
    const space = pressKeys(button, { key: " " });
    await flushAsyncUpdates();
    expect(space.defaultPrevented).toBe(true);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(searchInput(host).value).toBe("Space");

    const enter = pressKeys(button, { key: "Enter" });
    await flushAsyncUpdates();
    expect(enter.defaultPrevented).toBe(true);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(searchInput(host).value).toBe("↵");
  });

  it("holds focus on the recorder for combinations other surfaces would act on", async () => {
    hoisted.shortcuts = defaults();
    const host = await mountShortcutsTab();
    const button = recorderButton(host);

    button.click();
    await flushAsyncUpdates();
    // Entering recording must explicitly focus the button (on macOS clicking a button doesn't focus it, and recording's yield check
    // looks only at the focused element).
    expect(document.activeElement).toBe(button);

    // Ctrl+P (quick open), Ctrl+F (focus search) and Ctrl+W (close tab) are default global bindings:
    // when recording them the combo must be swallowed, focus stays on the record button, text goes into the search box, and recording continues.
    for (const [init, expected] of [
      [{ key: "p", ctrlKey: true }, "Ctrl + P"],
      [{ key: "f", ctrlKey: true }, "Ctrl + F"],
      [{ key: "w", ctrlKey: true }, "Ctrl + W"],
    ] as const) {
      const event = pressKeys(button, init);
      await flushAsyncUpdates();

      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(button);
      expect(button.getAttribute("aria-pressed")).toBe("true");
      expect(searchInput(host).value).toBe(expected);
    }
  });

  it("records Ctrl+Shift+W, which is closeWindow's own Windows default", async () => {
    // closeWindow's default key expands to Ctrl+Shift+W on Windows/Linux (#7654), which is also
    // a "browser-reserved close-window key": field feedback said this combo couldn't be recorded. The in-app path must work:
    // recording swallows the key (otherwise it would close the window) and writes the text into the search box, matching closeWindow.
    hoisted.shortcuts = defaults();
    const host = await mountShortcutsTab();
    const button = recorderButton(host);
    button.click();
    await flushAsyncUpdates();

    const event = pressKeys(button, { key: "W", shiftKey: true, ctrlKey: true });
    await flushAsyncUpdates();

    expect(event.defaultPrevented).toBe(true);
    expect(searchInput(host).value).toBe("Ctrl + Shift + W");
    expect(visibleRowIds(host)).toContain("closeWindow");
    expect(document.activeElement).toBe(button);
  });

  it("leaves plain text search untouched after recording", async () => {
    hoisted.shortcuts = defaults();
    const host = await mountShortcutsTab();
    const button = recorderButton(host);
    button.click();
    await flushAsyncUpdates();
    pressKeys(button, { key: "k", ctrlKey: true, shiftKey: true });
    await flushAsyncUpdates();
    pressKeys(button, { key: "Escape" });
    await flushAsyncUpdates();

    const search = searchInput(host);
    search.value = "shortcutFormatSql";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await flushAsyncUpdates();

    expect(visibleRowIds(host)).toEqual(["formatSql"]);
  });
});
