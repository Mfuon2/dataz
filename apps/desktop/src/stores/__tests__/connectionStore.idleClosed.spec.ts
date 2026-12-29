import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import type { ConnectionConfig } from "@/types/database";

const toast = vi.hoisted(() => vi.fn());
const disconnectDb = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const closeConnectionTabs = vi.hoisted(() => vi.fn());
const releaseConnectionTabs = vi.hoisted(() => vi.fn());
const rollbackConnectionTransactions = vi.hoisted(() => vi.fn());
const flushPendingPersist = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

function installLocalStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => data.set(key, value)),
    removeItem: vi.fn((key: string) => data.delete(key)),
  });
}

function connection(): ConnectionConfig {
  return {
    id: "c1",
    name: "IdleDB",
    db_type: "postgres",
    host: "127.0.0.1",
    port: 5432,
    username: "postgres",
    password: "",
    database: "app",
    idle_disconnect_secs: 120,
  } as ConnectionConfig;
}

/**
 * Backend "idle auto-disconnect" event (issue #12112).
 *
 * The backend sends `dbx:connection-idle-closed` when the pool is closed for being idle. This is a system-triggered disconnect: the frontend
 * must mark the connection as disconnected but keep the open query tabs and results (reusing `disconnect`'s
 * `skipTabHandling` path), and must not set the "closed by user" marker (`markClosedByUser: false`), so the
 * next user action reconnects automatically through the existing `ensureConnected` mechanism.
 */
describe("connectionStore idle auto-disconnect", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    installLocalStorage();
    setActivePinia(createPinia());
    i18n.global.locale.value = "en";
    toast.mockReset();
    disconnectDb.mockReset().mockResolvedValue(undefined);
    closeConnectionTabs.mockReset();
    releaseConnectionTabs.mockReset();
    rollbackConnectionTransactions.mockReset();
    flushPendingPersist.mockReset().mockResolvedValue(undefined);
    vi.doMock("@/lib/backend/tauriRuntime", () => ({ isTauriRuntime: () => false }));
    // The tab policy is deliberately close-tabs: if skipTabHandling works, none of the close/cleanup functions below should be called.
    vi.doMock("@/stores/settingsStore", () => ({ useSettingsStore: () => ({ editorSettings: { disconnectTabHandlingMode: "close-tabs" } }) }));
    vi.doMock("@/stores/queryStore", () => ({
      useQueryStore: () => ({ closeConnectionTabs, releaseConnectionTabs, rollbackConnectionTransactions, flushPendingPersist }),
    }));
    // Replace the toast implementation directly, since the test environment (node) lacks window.setTimeout.
    vi.doMock("@/composables/useToast", () => ({ useToast: () => ({ toast }) }));
    vi.doMock("@/lib/backend/api", () => ({
      disconnectDb,
      connectionIsOpen: vi.fn().mockResolvedValue(false),
      checkConnectionHealth: vi.fn().mockResolvedValue(undefined),
      listInstalledAgents: vi.fn().mockResolvedValue([]),
      loadSchemaCache: vi.fn().mockResolvedValue(null),
      saveConnections: vi.fn().mockResolvedValue(undefined),
      saveSchemaCache: vi.fn().mockResolvedValue(undefined),
      saveSidebarLayout: vi.fn().mockResolvedValue(undefined),
    }));
  });

  async function loadStore() {
    const { useConnectionStore } = await import("@/stores/connectionStore");
    const store = useConnectionStore();
    const config = connection();
    store.connections = [config];
    store.markConnectionConnected(config.id);
    return store;
  }

  it("marks the connection offline while keeping its query tabs and results", async () => {
    const store = await loadStore();

    await store.handleConnectionIdleClosed({ connectionId: "c1" });

    expect(store.connectedIds.has("c1")).toBe(false);
    // skipTabHandling: even with the close-tabs policy, the connection's tabs must never be closed/released.
    expect(closeConnectionTabs).not.toHaveBeenCalled();
    expect(releaseConnectionTabs).not.toHaveBeenCalled();
    expect(rollbackConnectionTransactions).not.toHaveBeenCalled();
    expect(disconnectDb).toHaveBeenCalledWith("c1", undefined);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it("is idempotent and never re-notifies for an already-offline connection", async () => {
    const store = await loadStore();

    await store.handleConnectionIdleClosed({ connectionId: "c1" });
    await store.handleConnectionIdleClosed({ connectionId: "c1" });

    expect(disconnectDb).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it("ignores an event with a missing connectionId without touching the backend", async () => {
    const store = await loadStore();

    await store.handleConnectionIdleClosed({ connectionId: "" });
    await store.handleConnectionIdleClosed(undefined as unknown as { connectionId: string });

    expect(disconnectDb).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    expect(store.connectedIds.has("c1")).toBe(true);
  });

  it("ignores an event for a connection this frontend never showed as connected", async () => {
    const store = await loadStore();

    await store.handleConnectionIdleClosed({ connectionId: "never-connected" });

    expect(disconnectDb).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it("ignores an event for a connection whose config was already removed", async () => {
    const store = await loadStore();
    store.connections = [];

    await store.handleConnectionIdleClosed({ connectionId: "c1" });

    expect(disconnectDb).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    expect(store.connectedIds.has("c1")).toBe(true);
  });

  // Late event: the sweep happened before this session, and the user had already reconnected when the event arrived. Just drop the notification;
  // never disconnect the freshly created session (that would kill the new pool and show a misleading message).
  it("ignores a late event for a connection that was already reconnected", async () => {
    const store = await loadStore();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(2_000_000);
    store.markConnectionConnected("c1");
    nowSpy.mockRestore();

    await store.handleConnectionIdleClosed({ connectionId: "c1", closedAtMs: 1_000_000 });

    expect(disconnectDb).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    expect(store.connectedIds.has("c1")).toBe(true);
  });

  // Conversely, an event newer than the current session must be handled normally, so the guard above doesn't swallow legitimate events.
  it("still disconnects when the event is newer than the current session", async () => {
    const store = await loadStore();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    store.markConnectionConnected("c1");
    nowSpy.mockRestore();

    await store.handleConnectionIdleClosed({ connectionId: "c1", closedAtMs: 1_500_000 });

    expect(disconnectDb).toHaveBeenCalledWith("c1", undefined);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(store.connectedIds.has("c1")).toBe(false);
  });
});
