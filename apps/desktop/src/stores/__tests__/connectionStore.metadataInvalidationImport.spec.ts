import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";

function installLocalStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => data.set(key, value)),
    removeItem: vi.fn((key: string) => data.delete(key)),
  });
}

describe("connectionStore metadata lifetime invalidation", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    installLocalStorage();
    setActivePinia(createPinia());
    i18n.global.locale.value = "en";
    vi.doMock("@/lib/backend/tauriRuntime", () => ({ isTauriRuntime: () => false }));
    vi.doMock("@/lib/backend/api", () => ({
      checkConnectionHealth: vi.fn().mockRejectedValue(new Error("back end pool is gone")),
      listInstalledAgents: vi.fn().mockResolvedValue([]),
      loadSchemaCache: vi.fn().mockResolvedValue(null),
      saveConnections: vi.fn().mockResolvedValue(undefined),
      saveSchemaCache: vi.fn().mockResolvedValue(undefined),
      saveSidebarLayout: vi.fn().mockResolvedValue(undefined),
    }));
  });

  afterEach(() => {
    vi.doUnmock("@/stores/queryStore");
  });

  it("swallows a failing deferred queryStore import instead of leaking an unhandled rejection", async () => {
    vi.doMock("@/stores/queryStore", () => {
      throw new Error("deferred queryStore module failed to load");
    });

    const { useConnectionStore } = await import("@/stores/connectionStore");
    const store = useConnectionStore();

    // A passive disconnect clears data-tab freshness fire-and-forget (void import). If that
    // deferred import fails (on CI: the chunk request fails after the environment is torn down), it must
    // be swallowed, otherwise the unhandled rejection fails the whole frontend-test shard.
    store.markConnectionLost("mssql-1", new Error("back end pool is gone"));

    await vi.dynamicImportSettled();

    expect(store.connectedIds.has("mssql-1")).toBe(false);
  });
});
