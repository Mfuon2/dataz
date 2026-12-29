// @vitest-environment happy-dom

import { createApp, defineComponent, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useSettingsStore } from "@/stores/settingsStore";
import EditorSettingsDialog from "../EditorSettingsDialog.vue";

const backend = vi.hoisted(() => ({ saved: null as unknown }));

vi.mock("@/lib/backend/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/backend/api")>();
  return {
    ...actual,
    loadEditorSettings: async () => {
      if (backend.saved && typeof backend.saved === "object" && !Array.isArray(backend.saved)) {
        return { ...(backend.saved as Record<string, unknown>) };
      }
      return { completionAutoActivationDelayMs: 500 };
    },
    saveEditorSettings: async () => undefined,
    loadHistoryRetentionLimit: async () => 5000,
    loadMcpHistoryRetentionLimit: async () => 5000,
    loadMcpGlobalPolicy: async () => null,
    loadDesktopSettings: async () => null,
    loadAiConfigs: async () => [],
    loadAiConfig: async () => null,
    loadAiProviderConfigs: async () => ({}),
    loadAiChatSelection: async () => null,
    webdavSyncSecretsStatus: async () => ({}),
    snippetSavedTokenStatus: async () => ({}),
    snippetSyncSettings: async () => ({}),
    getAppSupportInfo: async () => {
      throw new Error("unavailable in tests");
    },
    listInstalledAgentsLocal: async () => [],
    checkMcpServerStatus: async () => {
      throw new Error("unavailable in tests");
    },
  };
});

let app: App | undefined;
let host: HTMLElement;

async function settle() {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

beforeEach(() => {
  backend.saved = null;
  localStorage.clear();
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  document.body.innerHTML = "";
  app = undefined;
});

async function mountSettings(variant: "page" | "dialog") {
  const pinia = createPinia();
  setActivePinia(pinia);
  const store = useSettingsStore();
  await store.initEditorSettings();
  await store.initDesktopSettings();
  host = document.createElement("div");
  document.body.append(host);
  app = createApp(
    defineComponent({
      setup: () => () =>
        h(TooltipProvider, null, {
          default: () =>
            h(EditorSettingsDialog, {
              variant,
              open: true,
              initialTab: "editor",
              "onUpdate:open": () => undefined,
            }),
        }),
    }),
  );
  app.use(pinia);
  app.use(i18n);
  app.mount(host);
  await settle();
  return { store };
}

async function switchTab(labelKey: string) {
  const label = i18n.global.t(labelKey);
  const button = Array.from(host.querySelectorAll(".settings-category-nav button")).find((item) => item.textContent?.trim() === label);
  expect(button, labelKey).toBeTruthy();
  button!.click();
  await settle();
}

function expectFooterOutsideScrollingBody(root: ParentNode) {
  const footers = root.querySelectorAll('[data-slot="dialog-footer"]');
  expect(footers.length).toBe(1);
  const footer = footers[0];
  const layout = root.querySelector(".settings-layout")!;
  expect(layout).toBeTruthy();
  // Core regression contract: the footer must sit outside the scrolling body (settings-layout). It used to live in the content column's
  // flex stack, so once search box + live preview + footer exceeded the viewport height it was pushed out of the window.
  expect(footer.closest(".settings-layout")).toBeNull();
  expect(footer.parentElement).toBe(layout.parentElement);
  expect(footer.previousElementSibling).toBe(layout);
}

// Regression (at UI zoom >= 165%, Restore defaults/Close/Apply/Apply and close were pushed off-window and unclickable):
// every category's footer must be pinned outside the scrolling body, and only one rendered at a time.
describe("EditorSettingsDialog footer layout", () => {
  it.each([
    ["appearance", "settings.appearanceTab"],
    ["editor", "settings.editorTab"],
    ["navigation", "settings.navigationTab"],
    ["formatter", "settings.sqlFormatterTab"],
    ["shortcuts", "settings.shortcutsTab"],
    ["snippets", "settings.snippetsTab"],
    ["data", "settings.dataTab"],
    ["updates", "settings.updatesTab"],
    ["tunnels", "settings.tunnelsTab"],
    ["backups", "databaseBackup.title"],
    ["ai", "settings.aiTab"],
    ["sync", "settings.syncTab"],
    ["mcp", "settings.mcpTab"],
    ["about", "settings.aboutTab"],
  ])("keeps the %s tab footer outside the scrolling body (page variant)", async (tab, labelKey) => {
    await mountSettings("page");
    if (tab !== "editor") await switchTab(labelKey);
    expectFooterOutsideScrollingBody(host);
    const current = host.querySelectorAll('.settings-category-nav [aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0].textContent?.trim()).toBe(i18n.global.t(labelKey));
    expect(host.querySelector(".settings-page :is(.settings-card, .settings-surface)")).toBeTruthy();
  });

  it("moves focus across settings categories without changing the page until activation", async () => {
    await mountSettings("page");
    const buttons = host.querySelectorAll<HTMLButtonElement>(".settings-category-nav button");
    const current = host.querySelector<HTMLButtonElement>('.settings-category-nav [aria-current="page"]')!;
    current.focus();
    current.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    expect(document.activeElement).toBe(buttons[0]);
    expect(current.getAttribute("aria-current")).toBe("page");
    buttons[0].dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);
  });

  it("keeps the footer outside the scrolling body (dialog variant)", async () => {
    await mountSettings("dialog");
    const dialog = document.querySelector('[data-slot="dialog-content"]');
    expect(dialog).toBeTruthy();
    expectFooterOutsideScrollingBody(dialog!);
    expect(dialog!.classList.contains("grid-rows-[auto_minmax(0,1fr)_auto]")).toBe(true);
  });

  it("lets the editor live preview yield space instead of forcing the footer out", async () => {
    await mountSettings("page");
    const preview = host.querySelector<HTMLElement>("[data-editor-live-preview]")!;
    expect(preview).toBeTruthy();
    expect(preview.classList.contains("shrink-0")).toBe(false);
    expect(preview.classList.contains("min-h-0")).toBe(true);
  });
});

describe("EditorSettingsDialog completion delay input", () => {
  it("keeps intermediate edits and normalizes the value on blur", async () => {
    const { store } = await mountSettings("page");
    const input = host.querySelector<HTMLInputElement>("#editor-completion-auto-activation-delay")!;
    expect(input.value).toBe("50");
    input.focus();
    for (const value of ["50", "5", "", "2000", "20000"]) {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await settle();
      expect(input.value).toBe(value);
    }
    input.blur();
    await settle();
    expect(input.value).toBe("5000");
    expect(store.editorSettings.completionAutoActivationDelayMs).toBe(50);
  });
});
