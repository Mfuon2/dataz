import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionConfig } from "@/types/database";

function installLocalStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => data.set(key, value)),
    removeItem: vi.fn((key: string) => data.delete(key)),
  });
}

function pgConnection(id: string): ConnectionConfig {
  return { id, name: id, db_type: "postgres", host: "127.0.0.1", port: 5432, username: "postgres", password: "", database: "app", read_only: false } as ConnectionConfig;
}

const ORA_NO_LISTENER = "Agent RPC error: ORA-12541: TNS:no listener";

async function setup() {
  const checkConnectionHealth = vi.fn().mockResolvedValue(undefined);
  const connectDb = vi
    .fn()
    .mockRejectedValueOnce(new Error(ORA_NO_LISTENER))
    .mockImplementation(async (config: ConnectionConfig) => config.id);
  const disconnectDb = vi.fn().mockResolvedValue(undefined);

  vi.doMock("@/lib/backend/tauriRuntime", () => ({ isTauriRuntime: () => false }));
  vi.doMock("@/lib/backend/api", () => ({
    checkConnectionHealth,
    connectDb,
    disconnectDb,
    deleteSchemaCachePrefix: vi.fn().mockResolvedValue(undefined),
    deleteTableVGroupsForConnection: vi.fn().mockResolvedValue(undefined),
    listInstalledAgents: vi.fn().mockResolvedValue([]),
    listInstalledAgentsLocal: vi.fn().mockResolvedValue([]),
    loadSchemaCache: vi.fn().mockResolvedValue(null),
    saveConnections: vi.fn().mockResolvedValue(undefined),
    saveSchemaCache: vi.fn().mockResolvedValue(undefined),
    saveSidebarLayout: vi.fn().mockResolvedValue(undefined),
  }));

  const { useConnectionStore } = await import("@/stores/connectionStore");
  const store = useConnectionStore();
  store.connections = [pgConnection("conn-a")];
  return { store, connectDb, disconnectDb };
}

describe("connectionStore: passive reconnect backoff", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    installLocalStorage();
    setActivePinia(createPinia());
  });

  it("does not open a second connection for passive callers inside the backoff window", async () => {
    const { store, connectDb } = await setup();

    await expect(store.ensureConnected("conn-a", { passive: true })).rejects.toThrow("ORA-12541");
    expect(connectDb).toHaveBeenCalledTimes(1);
    expect(store.connectionErrors["conn-a"]).toContain("ORA-12541");

    // Panel polling, auto-refresh and tab restore must reuse the same failure within the backoff window and not connect again;
    // otherwise third-party security/zero-trust clients pop up a prompt for every connection.
    await expect(store.ensureConnected("conn-a", { passive: true })).rejects.toThrow("ORA-12541");
    expect(connectDb).toHaveBeenCalledTimes(1);
  }, 20_000);

  it("never blocks a user-triggered ensureConnected", async () => {
    const { store, connectDb } = await setup();
    await expect(store.ensureConnected("conn-a", { passive: true })).rejects.toThrow("ORA-12541");
    expect(connectDb).toHaveBeenCalledTimes(1);

    // User actions (clicking a sidebar connection, opening a table, ...) take the non-passive path: they must really reconnect and not be blocked by the background backoff.
    await expect(store.ensureConnected("conn-a")).resolves.toBeUndefined();
    expect(connectDb).toHaveBeenCalledTimes(2);
    expect(store.connectedIds.has("conn-a")).toBe(true);
  }, 20_000);

  it("lets an explicit connect() through and clears the backoff on success", async () => {
    const { store, connectDb } = await setup();
    await expect(store.ensureConnected("conn-a", { passive: true })).rejects.toThrow("ORA-12541");
    expect(connectDb).toHaveBeenCalledTimes(1);

    await store.connect(pgConnection("conn-a"));
    expect(connectDb).toHaveBeenCalledTimes(2);
    expect(store.connectedIds.has("conn-a")).toBe(true);

    // After a success the backoff is cleared, and the passive path works again without being blocked.
    await store.ensureConnected("conn-a", { passive: true, verifyHealth: false });
    expect(connectDb).toHaveBeenCalledTimes(2);
  }, 20_000);

  it("forceReconnect bypasses the backoff", async () => {
    const { store, connectDb } = await setup();
    await expect(store.ensureConnected("conn-a", { passive: true })).rejects.toThrow("ORA-12541");
    expect(connectDb).toHaveBeenCalledTimes(1);

    await expect(store.ensureConnected("conn-a", { passive: true, forceReconnect: true })).resolves.toBeUndefined();
    expect(connectDb).toHaveBeenCalledTimes(2);
    expect(store.connectedIds.has("conn-a")).toBe(true);
  }, 20_000);

  it("stops passive reconnects after repeated failures until an explicit connect", async () => {
    const { store, connectDb } = await setup();
    connectDb.mockReset();
    connectDb.mockRejectedValue(new Error(ORA_NO_LISTENER));

    const start = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => start);
    try {
      // Backoff sequence 15s → 60s → 5min; each retry waits for the window to pass.
      const passive = { passive: true };
      await expect(store.ensureConnected("conn-a", passive)).rejects.toThrow("ORA-12541");
      expect(connectDb).toHaveBeenCalledTimes(1);

      nowSpy.mockImplementation(() => start + 16_000);
      await expect(store.ensureConnected("conn-a", passive)).rejects.toThrow("ORA-12541");
      expect(connectDb).toHaveBeenCalledTimes(2);

      nowSpy.mockImplementation(() => start + 16_000 + 61_000);
      await expect(store.ensureConnected("conn-a", passive)).rejects.toThrow("ORA-12541");
      expect(connectDb).toHaveBeenCalledTimes(3);

      nowSpy.mockImplementation(() => start + 16_000 + 61_000 + 301_000);
      await expect(store.ensureConnected("conn-a", passive)).rejects.toThrow("ORA-12541");
      expect(connectDb).toHaveBeenCalledTimes(4);

      // After the 4th consecutive failure the passive path stops entirely: even an hour later it won't connect again (no more prompts).
      nowSpy.mockImplementation(() => start + 16_000 + 61_000 + 301_000 + 3_600_000);
      await expect(store.ensureConnected("conn-a", passive)).rejects.toThrow("ORA-12541");
      expect(connectDb).toHaveBeenCalledTimes(4);

      // An explicit user connect() clears the backoff and allows a real retry.
      await expect(store.connect(pgConnection("conn-a"))).rejects.toThrow("ORA-12541");
      expect(connectDb).toHaveBeenCalledTimes(5);
    } finally {
      nowSpy.mockRestore();
    }
  }, 20_000);
});
