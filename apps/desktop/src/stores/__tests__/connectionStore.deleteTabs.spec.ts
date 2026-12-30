import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionConfig } from "@/types/database";

function installLocalStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => data.set(key, value)),
    removeItem: vi.fn((key: string) => data.delete(key)),
  });
}

function installApiMocks() {
  vi.doMock("@/lib/backend/tauriRuntime", () => ({ isTauriRuntime: () => false }));
  vi.doMock("@/lib/backend/api", () => ({
    checkConnectionHealth: vi.fn().mockResolvedValue(undefined),
    connectDb: vi.fn().mockResolvedValue("preview-1"),
    disconnectDb: vi.fn().mockResolvedValue(undefined),
    deleteSchemaCachePrefix: vi.fn().mockResolvedValue(undefined),
    loadConnections: vi.fn().mockResolvedValue([]),
    loadEditorSettings: vi.fn().mockResolvedValue(null),
    loadPinnedTreeNodeIds: vi.fn().mockResolvedValue([]),
    loadSchemaCache: vi.fn().mockResolvedValue(null),
    loadTunnelProfiles: vi.fn().mockResolvedValue([]),
    saveConnections: vi.fn().mockResolvedValue(undefined),
    saveEditorSettings: vi.fn().mockResolvedValue(undefined),
    saveSidebarLayout: vi.fn().mockResolvedValue(undefined),
    loadSidebarLayout: vi.fn().mockResolvedValue(null),
    loadTableVGroups: vi.fn().mockResolvedValue({}),
    saveTableVGroups: vi.fn().mockResolvedValue(undefined),
    deleteTableVGroupsForConnection: vi.fn().mockResolvedValue(undefined),
    saveOpenTabsState: vi.fn().mockResolvedValue(undefined),
    loadOpenTabsState: vi.fn().mockResolvedValue(null),
    // Closing tabs also releases results/client sessions; a missing export makes the cleanup path spam errors.
    closeQuerySession: vi.fn().mockResolvedValue(undefined),
    closeClientConnectionSession: vi.fn().mockResolvedValue(undefined),
    connectionDatabaseInfo: vi.fn().mockResolvedValue(undefined),
    listInstalledAgents: vi.fn().mockResolvedValue([]),
    sessionCredentialStatus: vi.fn().mockResolvedValue(false),
    forgetSessionCredential: vi.fn().mockResolvedValue(undefined),
  }));
  // Result-snapshot cleanup hits a relative URL, which node's fetch rejects outright.
  vi.doMock("@/lib/tabs/tabResultCache", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/tabs/tabResultCache")>();
    return { ...actual, deleteTabResultSnapshotsForOwner: vi.fn().mockResolvedValue(undefined) };
  });
}

function pgConnection(id: string, name: string, database?: string): ConnectionConfig {
  return {
    id,
    name,
    db_type: "postgres",
    host: "127.0.0.1",
    port: 5432,
    username: "postgres",
    password: "",
    database,
    read_only: false,
  } as ConnectionConfig;
}

describe("connectionStore delete-time tab handling", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    installLocalStorage();
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keep-sql-tabs keeps SQL tabs, closes object tabs, and remembers the database", async () => {
    installApiMocks();
    const { useConnectionStore } = await import("@/stores/connectionStore");
    const { useQueryStore } = await import("@/stores/queryStore");
    const { useSettingsStore } = await import("@/stores/settingsStore");
    const settingsStore = useSettingsStore();
    settingsStore.editorSettings.deleteConnectionTabHandlingMode = "keep-sql-tabs";
    settingsStore.editorSettings.rememberConnectionDatabaseOnDelete = true;

    const store = useConnectionStore();
    store.connections = [pgConnection("conn-a", "prod", "app")];
    const queryStore = useQueryStore();
    const sqlId = queryStore.createTab("conn-a", "app", "draft.sql", "query");
    const dataId = queryStore.createTab("conn-a", "app", "users", "data", "public", undefined, undefined, { forceNew: true });

    await store.removeConnection("conn-a");

    expect(queryStore.tabs.some((tab) => tab.id === sqlId)).toBe(true);
    expect(queryStore.tabs.some((tab) => tab.id === dataId)).toBe(false);
    const kept = queryStore.tabs.find((tab) => tab.id === sqlId);
    // The tab still points to the deleted connection but records the original connection name, so a new connection with the same name can rebind it.
    expect(kept?.connectionId).toBe("conn-a");
    expect(kept?.detachedConnectionName).toBe("prod");
    expect(settingsStore.editorSettings.rememberedConnectionDatabases.prod).toEqual({ database: "app", dbType: "postgres" });
  });

  it("keep-pinned-sql-tabs keeps pinned SQL tabs only", async () => {
    installApiMocks();
    const { useConnectionStore } = await import("@/stores/connectionStore");
    const { useQueryStore } = await import("@/stores/queryStore");
    const { useSettingsStore } = await import("@/stores/settingsStore");
    useSettingsStore().editorSettings.deleteConnectionTabHandlingMode = "keep-pinned-sql-tabs";

    const store = useConnectionStore();
    store.connections = [pgConnection("conn-a", "prod", "app")];
    const queryStore = useQueryStore();
    const pinnedId = queryStore.createTab("conn-a", "app", "pinned.sql", "query");
    const plainId = queryStore.createTab("conn-a", "app", "plain.sql", "query");
    const dataId = queryStore.createTab("conn-a", "app", "users", "data", "public", undefined, undefined, { forceNew: true });
    queryStore.togglePinnedTab(pinnedId);

    await store.removeConnection("conn-a");

    expect(queryStore.tabs.map((tab) => tab.id)).toEqual([pinnedId]);
    expect(queryStore.tabs.some((tab) => tab.id === plainId)).toBe(false);
    expect(queryStore.tabs.some((tab) => tab.id === dataId)).toBe(false);
  });

  it("does not remember or detach tabs when the memory switch is off", async () => {
    installApiMocks();
    const { useConnectionStore } = await import("@/stores/connectionStore");
    const { useQueryStore } = await import("@/stores/queryStore");
    const { useSettingsStore } = await import("@/stores/settingsStore");
    const settingsStore = useSettingsStore();
    settingsStore.editorSettings.deleteConnectionTabHandlingMode = "keep-sql-tabs";
    settingsStore.editorSettings.rememberConnectionDatabaseOnDelete = false;

    const store = useConnectionStore();
    store.connections = [pgConnection("conn-a", "prod", "app")];
    const queryStore = useQueryStore();
    const sqlId = queryStore.createTab("conn-a", "app", "draft.sql", "query");

    await store.removeConnection("conn-a");

    const kept = queryStore.tabs.find((tab) => tab.id === sqlId);
    expect(kept?.detachedConnectionName).toBeUndefined();
    expect(settingsStore.editorSettings.rememberedConnectionDatabases).toEqual({});
  });

  it("rebinds kept SQL tabs and reuses the remembered database when a same-named connection is created", async () => {
    installApiMocks();
    const { useConnectionStore } = await import("@/stores/connectionStore");
    const { useQueryStore } = await import("@/stores/queryStore");
    const { useSettingsStore } = await import("@/stores/settingsStore");
    const settingsStore = useSettingsStore();
    settingsStore.editorSettings.deleteConnectionTabHandlingMode = "keep-sql-tabs";
    settingsStore.editorSettings.rememberConnectionDatabaseOnDelete = true;

    const store = useConnectionStore();
    store.connections = [pgConnection("conn-a", "prod", "app")];
    const queryStore = useQueryStore();
    const defaultDbTab = queryStore.createTab("conn-a", "app", "draft.sql", "query");
    // The tab may point to another database under that connection; rebinding must not rewrite its execution context.
    const otherDbTab = queryStore.createTab("conn-a", "reporting", "report.sql", "query");
    const noDbTab = queryStore.createTab("conn-a", "", "scratch.sql", "query");

    await store.removeConnection("conn-a");
    expect(queryStore.tabs.some((tab) => tab.id === defaultDbTab)).toBe(true);

    // When a same-name connection is created (no database in the form), fill in the remembered database and rebind the detached tab.
    await store.addConnection(pgConnection("conn-b", "prod"));

    expect(store.getConfig("conn-b")?.database).toBe("app");
    const rebound = queryStore.tabs.find((tab) => tab.id === defaultDbTab);
    expect(rebound?.connectionId).toBe("conn-b");
    expect(rebound?.database).toBe("app");
    expect(rebound?.detachedConnectionName).toBeUndefined();
    expect(queryStore.tabs.find((tab) => tab.id === otherDbTab)).toMatchObject({ connectionId: "conn-b", database: "reporting" });
    // Only when the tab has no database does it fall back to the new connection's default database.
    expect(queryStore.tabs.find((tab) => tab.id === noDbTab)).toMatchObject({ connectionId: "conn-b", database: "app" });
  });

  it("still asks before discarding an unsaved SQL draft when the policy closes tabs", async () => {
    installApiMocks();
    const { useConnectionStore } = await import("@/stores/connectionStore");
    const { useQueryStore } = await import("@/stores/queryStore");
    const { useSettingsStore } = await import("@/stores/settingsStore");
    const settingsStore = useSettingsStore();
    settingsStore.editorSettings.deleteConnectionTabHandlingMode = "close-tabs";

    const store = useConnectionStore();
    store.connections = [pgConnection("conn-a", "prod", "app")];
    const queryStore = useQueryStore();
    const dirtyId = queryStore.createTab("conn-a", "app", "draft.sql", "query");
    queryStore.updateSql(dirtyId, "select 1;");

    await store.removeConnection("conn-a");

    // Deleting a connection must not silently drop unsaved drafts: ask to save/discard first instead of closing directly.
    expect(queryStore.showCloseConfirm).toBe(true);
    expect(queryStore.pendingCloseTabId).toBe(dirtyId);

    // If the user cancels in the confirm dialog the tab stays; it still carries the original connection name and can be taken over by a new same-name connection.
    expect(queryStore.tabs.find((tab) => tab.id === dirtyId)?.detachedConnectionName).toBe("prod");

    queryStore.forceCloseAllPendingTabs();
    expect(queryStore.tabs.some((tab) => tab.id === dirtyId)).toBe(false);
  });

  it("does not reuse the remembered database for a same-named connection of another type", async () => {
    installApiMocks();
    const { useConnectionStore } = await import("@/stores/connectionStore");
    const { useQueryStore } = await import("@/stores/queryStore");
    const { useSettingsStore } = await import("@/stores/settingsStore");
    const settingsStore = useSettingsStore();
    settingsStore.editorSettings.deleteConnectionTabHandlingMode = "keep-sql-tabs";
    settingsStore.editorSettings.rememberConnectionDatabaseOnDelete = true;

    const store = useConnectionStore();
    store.connections = [pgConnection("conn-a", "test", "app")];
    const queryStore = useQueryStore();
    const sqlId = queryStore.createTab("conn-a", "app", "draft.sql", "query");
    await store.removeConnection("conn-a");

    // Names like "test" are often reused across database types; filling in across types would write a meaningless database name into the new connection config.
    await store.addConnection({ ...pgConnection("conn-b", "test"), db_type: "sqlite", driver_profile: "sqlite" } as ConnectionConfig);

    expect(store.getConfig("conn-b")?.database).toBeUndefined();
    // Tab rebinding only looks at the connection name, not the type.
    expect(queryStore.tabs.find((tab) => tab.id === sqlId)?.connectionId).toBe("conn-b");
  });

  it("asks before discarding an unsaved structure draft when only SQL tabs are kept", async () => {
    installApiMocks();
    const { useConnectionStore } = await import("@/stores/connectionStore");
    const { useQueryStore } = await import("@/stores/queryStore");
    const { useSettingsStore } = await import("@/stores/settingsStore");
    useSettingsStore().editorSettings.deleteConnectionTabHandlingMode = "keep-sql-tabs";

    const store = useConnectionStore();
    store.connections = [pgConnection("conn-a", "prod", "app")];
    const queryStore = useQueryStore();
    const sqlId = queryStore.createTab("conn-a", "app", "kept.sql", "query");
    const structureId = queryStore.createTab("conn-a", "app", "users", "structure", "public", undefined, undefined, { forceNew: true });
    const structureTab = queryStore.tabs.find((tab) => tab.id === structureId);
    if (!structureTab) throw new Error("structure tab was not created");
    structureTab.structureDraft = { dirty: true } as never;

    await store.removeConnection("conn-a");

    // SQL tabs are kept per the policy; unsaved table-structure drafts still need confirmation and must not be silently dropped.
    expect(queryStore.tabs.some((tab) => tab.id === sqlId)).toBe(true);
    expect(queryStore.showCloseConfirm).toBe(true);
    expect(queryStore.pendingCloseTabId).toBe(structureId);
  });

  it("keep-all-tabs closes nothing and keeps the current results", async () => {
    installApiMocks();
    const { useConnectionStore } = await import("@/stores/connectionStore");
    const { useQueryStore } = await import("@/stores/queryStore");
    const { useSettingsStore } = await import("@/stores/settingsStore");
    useSettingsStore().editorSettings.deleteConnectionTabHandlingMode = "keep-all-tabs";

    const store = useConnectionStore();
    store.connections = [pgConnection("conn-a", "prod", "app")];
    const queryStore = useQueryStore();
    const sqlId = queryStore.createTab("conn-a", "app", "kept.sql", "query");
    const dataId = queryStore.createTab("conn-a", "app", "users", "data", "public", undefined, undefined, { forceNew: true });
    const sqlTab = queryStore.tabs.find((tab) => tab.id === sqlId);
    if (!sqlTab) throw new Error("query tab was not created");
    sqlTab.result = { columns: [], rows: [] } as never;

    await store.removeConnection("conn-a");

    // Table tabs are kept too, and their results are not cleared (matches the "Don't close related tabs" disconnect setting).
    expect(queryStore.tabs.map((tab) => tab.id)).toEqual([sqlId, dataId]);
    expect(queryStore.tabs.find((tab) => tab.id === sqlId)?.result).toBeDefined();
    expect(queryStore.tabs.find((tab) => tab.id === sqlId)?.detachedConnectionName).toBe("prod");
    expect(queryStore.showCloseConfirm).toBe(false);
  });

  it("reproduces the reported flow: keep-all-tabs set through the real settings write path", async () => {
    installApiMocks();
    const { useConnectionStore } = await import("@/stores/connectionStore");
    const { useQueryStore } = await import("@/stores/queryStore");
    const { useSettingsStore } = await import("@/stores/settingsStore");
    const settingsStore = useSettingsStore();
    // Use the write path the settings panel really uses (not a direct field change) so the draft/patch/normalization chain is covered.
    settingsStore.updateEditorSettings({ deleteConnectionTabHandlingMode: "keep-all-tabs", rememberConnectionDatabaseOnDelete: true });
    expect(settingsStore.editorSettings.deleteConnectionTabHandlingMode).toBe("keep-all-tabs");

    const store = useConnectionStore();
    store.connections = [pgConnection("conn-a", "prod", "app")];
    const queryStore = useQueryStore();
    const sqlId = queryStore.createTab("conn-a", "app", "draft.sql", "query");
    queryStore.updateSql(sqlId, "select 1;");

    // Real delete flow: removeConnections applies the delete policy, then disconnect only clears the session.
    await store.removeConnections(["conn-a"]);
    await store.disconnect("conn-a", { skipTabHandling: true });

    expect(queryStore.tabs.some((tab) => tab.id === sqlId)).toBe(true);
    expect(queryStore.tabs.find((tab) => tab.id === sqlId)?.connectionId).toBe("conn-a");
  });

  it("rebinds kept data and structure tabs to a same-name connection created afterwards", async () => {
    installApiMocks();
    const { useConnectionStore } = await import("@/stores/connectionStore");
    const { useQueryStore } = await import("@/stores/queryStore");
    const { useSettingsStore } = await import("@/stores/settingsStore");
    useSettingsStore().updateEditorSettings({ deleteConnectionTabHandlingMode: "keep-all-tabs", rememberConnectionDatabaseOnDelete: true });

    const store = useConnectionStore();
    store.connections = [pgConnection("conn-a", "prod", "app")];
    const queryStore = useQueryStore();
    const sqlId = queryStore.createTab("conn-a", "app", "draft.sql", "query");
    const dataId = queryStore.createTab("conn-a", "app", "users", "data", "public", undefined, undefined, { forceNew: true });
    const structureId = queryStore.createTab("conn-a", "app", "users 结构", "structure", "public", undefined, undefined, { forceNew: true });

    await store.removeConnection("conn-a");

    // All three tabs are kept and all must record the original connection name; a non-SQL tab missing the marker would keep pointing to the deleted connection.
    expect(queryStore.tabs.map((tab) => tab.id).sort()).toEqual([sqlId, dataId, structureId].sort());
    for (const id of [sqlId, dataId, structureId]) {
      expect(queryStore.tabs.find((tab) => tab.id === id)?.detachedConnectionName).toBe("prod");
    }

    // Saving the connection dialog opened by a DeepLink goes through addConnection.
    await store.addConnection(pgConnection("conn-b", "prod", "app"));

    for (const id of [sqlId, dataId, structureId]) {
      const tab = queryStore.tabs.find((item) => item.id === id);
      expect(tab?.connectionId).toBe("conn-b");
      expect(tab?.detachedConnectionName).toBeUndefined();
    }
  });

  it("keeps tabs untouched when a new connection has a different name", async () => {
    installApiMocks();
    const { useConnectionStore } = await import("@/stores/connectionStore");
    const { useQueryStore } = await import("@/stores/queryStore");
    const { useSettingsStore } = await import("@/stores/settingsStore");
    useSettingsStore().editorSettings.deleteConnectionTabHandlingMode = "keep-sql-tabs";

    const store = useConnectionStore();
    store.connections = [pgConnection("conn-a", "prod", "app")];
    const queryStore = useQueryStore();
    const sqlId = queryStore.createTab("conn-a", "app", "draft.sql", "query");
    await store.removeConnection("conn-a");

    await store.addConnection(pgConnection("conn-b", "staging"));

    const orphan = queryStore.tabs.find((tab) => tab.id === sqlId);
    expect(orphan?.connectionId).toBe("conn-a");
    expect(orphan?.detachedConnectionName).toBe("prod");
  });
});
