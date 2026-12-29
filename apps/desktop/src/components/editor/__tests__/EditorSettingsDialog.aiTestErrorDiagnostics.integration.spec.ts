// @vitest-environment happy-dom

// #15393: the reporter said "the error message doesn't show what's wrong". This spec mounts the real settings dialog,
// enters AI config edit mode, clicks the footer "Test" button, and asserts that a failure shows an actionable
// categorized explanation (self-hosted gateway 5xx) rather than generic failure text.

import { createApp, defineComponent, h, nextTick, reactive, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n, { setLocale } from "@/i18n";
import { useSettingsStore } from "@/stores/settingsStore";
import EditorSettingsDialog from "@/components/editor/EditorSettingsDialog.vue";
import type { AiConfigItem } from "@/types/ai";

const backend = vi.hoisted(() => ({
  configs: [] as AiConfigItem[],
  testError: null as Error | null,
}));

vi.mock("@/lib/backend/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/backend/api")>();
  return {
    ...actual,
    loadEditorSettings: async () => null,
    saveEditorSettings: async () => undefined,
    loadHistoryRetentionLimit: async () => 5000,
    loadMcpHistoryRetentionLimit: async () => 5000,
    loadMcpGlobalPolicy: async () => null,
    loadDesktopSettings: async () => null,
    loadAiConfigs: async () => backend.configs,
    loadAiConfig: async () => null,
    loadAiProviderConfigs: async () => ({}),
    loadAiChatSelection: async () => null,
    loadPromptTemplates: async () => [],
    getAiGlobalCustomInstructions: async () => "",
    loadMaxAgentTurns: async () => 20,
    loadMaxRetries: async () => 3,
    aiTestConnection: async () => {
      if (backend.testError) throw backend.testError;
      return { success: true, message: "ok", latencyMs: 42, modelUsed: "test-model" };
    },
    webdavSyncSecretsStatus: async () => ({}),
    snippetSavedTokenStatus: async () => ({}),
    snippetSyncSettings: async () => ({}),
  };
});

let app: App | undefined;
let host: HTMLElement;

const fixtureConfig: AiConfigItem = {
  id: "cfg-15393",
  name: "Self-hosted gateway",
  provider: "openai-compatible",
  apiKey: "sk-test",
  authMethod: "api-key",
  endpoint: "https://gateway.internal/v1",
  model: "internal-chat",
  apiStyle: "completions",
};

async function settle() {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

beforeEach(async () => {
  backend.configs = [{ ...fixtureConfig }];
  backend.testError = null;
  localStorage.clear();
  await setLocale("en");
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  document.body.innerHTML = "";
  app = undefined;
});

function buttonWithText(text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll("button")].find((button) => button.textContent?.trim() === text);
}

async function openEditorAndTest() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const store = useSettingsStore();
  await store.initEditorSettings();
  await store.initDesktopSettings();
  await store.reloadAiConfigs();
  host = document.createElement("div");
  document.body.append(host);
  const dialogProps = reactive({ open: false, initialTab: "ai" });
  app = createApp(
    defineComponent({
      setup: () => () =>
        h(EditorSettingsDialog, {
          variant: "page",
          ...dialogProps,
          "onUpdate:open": (value: boolean) => {
            dialogProps.open = value;
          },
        }),
    }),
  );
  app.use(pinia);
  app.use(i18n);
  app.mount(host);
  await settle();
  dialogProps.open = true;
  await settle();

  // Enter edit mode (real entry point: the row's "Edit" button)
  buttonWithText("Edit")?.click();
  await settle();
  // The footer "Test" button
  buttonWithText("Test")?.click();
  await settle();
}

describe("AI config edit-mode connection test error diagnostics (#15393)", () => {
  it("explains a gateway 5xx with an actionable category", async () => {
    backend.testError = new Error("[serverError] API error (HTTP 500: empty response body)");
    await openEditorAndTest();

    const text = host.textContent ?? "";
    expect(text).toContain("HTTP 500");
    // Categorized explanation: tells the user this is a server/gateway problem, not a generic failure
    expect(text).toContain("The server returned an error status");
    expect(text).not.toContain("unclassified");
  });

  it("explains an authentication failure with the existing category", async () => {
    backend.testError = new Error("[auth] Authentication failed: gateway returned 401 Unauthorized");
    await openEditorAndTest();

    const text = host.textContent ?? "";
    expect(text).toContain("401");
    expect(text).toContain("API key");
  });
});
