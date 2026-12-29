import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QUERY_EDITOR_FULL_FEATURE_MAX_DOCUMENT_LENGTH } from "@/lib/editor/queryEditorLargeDocument";
import { assertSourceIdentity, freezeSourceIdentities } from "@/lib/table/objectSourceIdentity";

// issue #9035: the source tab must appear before loading. These cases lock in the pending placeholder tab's
// contract: appears immediately, fills in place, retries in place, is discarded if closed while loading, and repeated clicks are deduplicated.
const mocks = vi.hoisted(() => {
  const connectionStore = {
    activeConnectionId: null as string | null,
    ensureConnected: vi.fn(async () => {}),
    dbType: "oracle",
    getConfig: (connectionId: string) => (connectionId ? { id: connectionId, name: connectionId, db_type: connectionStore.dbType } : undefined),
  };
  return {
    connectionStore,
    ensureConnected: connectionStore.ensureConnected,
    getObjectSource: vi.fn(),
    buildEditableObjectSource: vi.fn(async (input: { source: string }) => input.source),
    closeQuerySession: vi.fn(async () => {}),
    closeClientConnectionSession: vi.fn(async () => {}),
    saveOpenTabsState: vi.fn(async () => {}),
  };
});

vi.mock("@/lib/backend/api", () => ({
  getObjectSource: (...args: unknown[]) => mocks.getObjectSource(...args),
  buildEditableObjectSource: (input: { source: string }) => mocks.buildEditableObjectSource(input),
  closeQuerySession: mocks.closeQuerySession,
  closeClientConnectionSession: mocks.closeClientConnectionSession,
  saveOpenTabsState: mocks.saveOpenTabsState,
}));

vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: () => mocks.connectionStore,
}));

const CONNECTION_ID = "ora-1";
const DATABASE = "ORCL";
const SCHEMA = "APP";

const pendingOptions = (request: { name: string; objectType: "VIEW" | "PROCEDURE" | "FUNCTION" | "SEQUENCE" | "PACKAGE" | "PACKAGE_BODY" | "TRIGGER"; signature?: string }) => ({
  connectionId: CONNECTION_ID,
  database: DATABASE,
  title: `Source - ${request.name}`,
  schema: SCHEMA,
  request,
});

const objectSource = (source: string, editable?: boolean) => ({
  name: "ignored",
  object_type: "VIEW" as const,
  source,
  ...(editable === undefined ? {} : { editable }),
});

/** Let the loader's await chain finish (ensureConnected → getObjectSource → land). */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("queryStore pending object source tab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("localStorage", { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() });
    setActivePinia(createPinia());
    mocks.connectionStore.dbType = "oracle";
  });

  it.each(["VIEW", "PROCEDURE"] as const)("positions a pending %s next to the active tab and keeps its position after loading", async (objectType) => {
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    const first = store.createTab(CONNECTION_ID, DATABASE, "First");
    const last = store.createTab(CONNECTION_ID, DATABASE, "Last");
    store.switchTab(first);
    let resolveSource!: (value: unknown) => void;
    mocks.getObjectSource.mockReturnValueOnce(new Promise((resolve) => (resolveSource = resolve)));
    const options = pendingOptions({ name: "adjacent_source", objectType });
    const id = store.openObjectSourceTabPending(options);
    const expectedOrder = [first, id, last];
    expect(store.tabs.map((tab) => tab.id)).toEqual(expectedOrder);
    expect(store.groups[0].tabIds).toEqual(expectedOrder);
    expect(store.tabs.find((tab) => tab.id === id)?.sourceLoad).toBeDefined();

    store.switchTab(last);
    expect(store.openObjectSourceTabPending(options)).toBe(id);
    expect(store.groups[0].tabIds).toEqual(expectedOrder);
    store.switchTab(last);
    await settle();
    resolveSource({ ...objectSource("loaded definition"), object_type: objectType });
    await settle();

    expect(store.tabs.find((tab) => tab.id === id)?.sql).toBe("loaded definition");
    expect(store.tabs.find((tab) => tab.id === id)?.sourceLoad).toBeUndefined();
    expect(store.groups[0].tabIds).toEqual(expectedOrder);
    expect(store.activeTabId).toBe(last);
  });

  it("rejects a late source response after migration and preserves a dirty old draft", async () => {
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    let resolveSource!: (value: unknown) => void;
    mocks.getObjectSource.mockReturnValue(new Promise((resolve) => (resolveSource = resolve)));
    const id = store.openObjectSourceTabPending(pendingOptions({ name: "late_migration", objectType: "VIEW" }));
    await settle();
    const migration = freezeSourceIdentities([{ connectionId: CONNECTION_ID, database: DATABASE, schema: SCHEMA, name: "late_migration", objectType: "VIEW" }]);
    migration.markDispatched();
    migration.finish();
    resolveSource(objectSource("CREATE VIEW late_migration AS SELECT 1 FROM dual"));
    await settle();
    expect(store.tabs[0]!.objectSource).toBeUndefined();
    expect(store.tabs[0]!.sourceLoad?.error).toContain("reload");

    mocks.getObjectSource.mockResolvedValue(objectSource("CREATE VIEW late_migration AS SELECT 2 FROM dual"));
    store.retryObjectSourceTab(id);
    await settle();
    const tab = store.tabs[0]!;
    const old = store.getObjectSourceIdentitySnapshot(tab)!;
    store.updateSql(id, "my dirty draft");
    const second = freezeSourceIdentities([old]);
    second.markDispatched();
    second.finish();
    store.openObjectSourceTabPending(pendingOptions({ name: "late_migration", objectType: "VIEW" }));
    await settle();
    expect(tab.sql).toBe("my dirty draft");
    expect(() => assertSourceIdentity(store.getObjectSourceIdentitySnapshot(tab)!)).toThrow();
    expect(store.isTabDirty(tab)).toBe(true);
  });

  it("does not let background revalidation revive a frozen source but allows explicit refresh", async () => {
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    mocks.getObjectSource.mockResolvedValue(objectSource("original source"));
    const options = pendingOptions({ name: "revalidate_migration", objectType: "VIEW" });
    const id = store.openObjectSourceTabPending(options);
    await settle();
    const tab = store.tabs[0]!;
    const old = store.getObjectSourceIdentitySnapshot(tab)!;
    let complete!: (value: unknown) => void;
    mocks.getObjectSource.mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    store.openObjectSourceTabPending(options);
    await settle();
    const migration = freezeSourceIdentities([old]);
    migration.markDispatched();
    migration.finish();
    complete(objectSource("late old source"));
    await settle();
    expect(tab.sql).toBe("original source");
    expect(() => assertSourceIdentity(store.getObjectSourceIdentitySnapshot(tab)!)).toThrow();
    mocks.getObjectSource.mockResolvedValue(objectSource("fresh rebuilt source"));
    expect(store.refreshObjectSourceTab(id)).toBe(true);
    await settle();
    expect(tab.sql).toBe("fresh rebuilt source");
    expect(() => assertSourceIdentity(store.getObjectSourceIdentitySnapshot(tab)!)).not.toThrow();
    expect(() => assertSourceIdentity(old)).toThrow();
  });

  it.each(["connection", "database"])("requires a successful reload after source %s retargeting", async (target) => {
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    mocks.getObjectSource.mockResolvedValue(objectSource("original retarget source"));
    const id = store.openObjectSourceTabPending(pendingOptions({ name: `retarget_${target}`, objectType: "VIEW" }));
    await settle();
    const tab = store.tabs[0]!;
    const original = store.getObjectSourceIdentitySnapshot(tab)!;
    store.updateSql(id, "dirty retarget draft");
    if (target === "connection") store.updateConnection(id, "ora-2", DATABASE);
    else store.updateDatabase(id, "ORCL2");
    expect(() => store.getObjectSourceIdentitySnapshot(tab)).toThrow();
    expect(tab.sql).toBe("dirty retarget draft");
    expect(store.isTabDirty(tab)).toBe(true);
    store.createTab(CONNECTION_ID, DATABASE, "Unrelated query");
    if (target === "connection") store.updateConnection(id, CONNECTION_ID, DATABASE);
    else store.updateDatabase(id, DATABASE);
    expect(store.getObjectSourceIdentitySnapshot(tab)).toBe(original);
    if (target === "connection") store.updateConnection(id, "ora-2", DATABASE);
    else store.updateDatabase(id, "ORCL2");
    mocks.getObjectSource.mockResolvedValue(objectSource("reloaded target source"));
    expect(store.refreshObjectSourceTab(id)).toBe(true);
    await settle();
    const reloaded = store.getObjectSourceIdentitySnapshot(tab)!;
    expect(reloaded.connectionId).toBe(tab.connectionId);
    expect(reloaded.database).toBe(tab.database);
    expect(() => assertSourceIdentity(reloaded)).not.toThrow();
    expect(original.connectionId).toBe(CONNECTION_ID);
    expect(original.database).toBe(DATABASE);
    expect(tab.sql).toBe("reloaded target source");
  });

  it("discards a source load retargeted before its response arrives", async () => {
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    let complete!: (value: unknown) => void;
    mocks.getObjectSource.mockReturnValue(new Promise((resolve) => (complete = resolve)));
    const id = store.openObjectSourceTabPending(pendingOptions({ name: "retarget_pending", objectType: "VIEW" }));
    await settle();
    store.updateDatabase(id, "ORCL2");
    complete(objectSource("late old target source"));
    await settle();
    expect(store.tabs[0]!.objectSource).toBeUndefined();
    expect(store.tabs[0]!.sql).not.toBe("late old target source");
    expect(store.tabs[0]!.sourceLoad?.error).toContain("reload");
  });

  it("keeps loaded source when a background response arrives after retargeting", async () => {
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    const options = pendingOptions({ name: "retarget_background", objectType: "VIEW" });
    mocks.getObjectSource.mockResolvedValue(objectSource("original background source"));
    const id = store.openObjectSourceTabPending(options);
    await settle();
    let complete!: (value: unknown) => void;
    mocks.getObjectSource.mockReturnValueOnce(new Promise((resolve) => (complete = resolve)));
    store.openObjectSourceTabPending(options);
    await settle();
    store.updateConnection(id, "ora-2", DATABASE);
    complete(objectSource("late old background source"));
    await settle();
    expect(store.tabs[0]!.sql).toBe("original background source");
    expect(() => store.getObjectSourceIdentitySnapshot(store.tabs[0]!)).toThrow();
  });

  it("creates a visible loading tab before the source arrives", async () => {
    let resolveSource: ((value: unknown) => void) | undefined;
    mocks.getObjectSource.mockReturnValue(new Promise((resolve) => (resolveSource = resolve)));
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();

    const id = store.openObjectSourceTabPending(pendingOptions({ name: "v_orders", objectType: "VIEW" }));

    // The request hasn't returned yet but the tab is already on screen: exactly the step #9035 was missing
    expect(store.tabs).toHaveLength(1);
    const tab = store.tabs[0]!;
    expect(tab.id).toBe(id);
    expect(tab.title).toBe("Source - v_orders");
    expect(tab.sourceView).toBe(true);
    expect(tab.sql).toBe("");
    expect(tab.objectSource).toBeUndefined();
    expect(tab.sourceLoad?.error).toBeUndefined();
    expect(tab.sourceLoad?.request).toEqual({ name: "v_orders", objectType: "VIEW", signature: undefined });
    expect(tab.sourceLoad?.startedAt).toBeTypeOf("number");

    resolveSource?.(objectSource("CREATE OR REPLACE VIEW app.v_orders AS SELECT 1 FROM dual"));
    await settle();
  });

  it("fills the same tab in place once the source resolves", async () => {
    mocks.getObjectSource.mockResolvedValue(objectSource("CREATE OR REPLACE VIEW app.v_orders AS SELECT 1 FROM dual"));
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();

    const id = store.openObjectSourceTabPending(pendingOptions({ name: "v_orders", objectType: "VIEW" }));
    await settle();

    expect(store.tabs).toHaveLength(1);
    const tab = store.tabs[0]!;
    expect(tab.id).toBe(id);
    expect(tab.sql).toBe("CREATE OR REPLACE VIEW app.v_orders AS SELECT 1 FROM dual");
    expect(tab.sourceView).toBe(true);
    expect(tab.sourceLoad).toBeUndefined();
    expect(tab.objectSource).toMatchObject({ schema: SCHEMA, name: "v_orders", objectType: "VIEW" });
  });

  it("preserves every character of a realistically large package source", async () => {
    const procedures = Array.from({ length: 25_000 }, (_, index) => `PROCEDURE p_${index} IS BEGIN NULL; END p_${index};\n`).join("");
    const source = `CREATE OR REPLACE PACKAGE BODY huge_pkg AS\n${procedures}END huge_pkg;\n/`;
    expect(source.length).toBeGreaterThan(QUERY_EDITOR_FULL_FEATURE_MAX_DOCUMENT_LENGTH);
    mocks.getObjectSource.mockResolvedValue(objectSource(source));
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();

    const id = store.openObjectSourceTabPending(pendingOptions({ name: "huge_pkg", objectType: "PACKAGE_BODY" }));
    await settle();

    const tab = store.tabs.find((candidate) => candidate.id === id)!;
    expect(tab.sql).toBe(source);
    expect(tab.sql.length).toBe(source.length);
    expect(tab.objectSource).toMatchObject({ schema: SCHEMA, name: "huge_pkg", objectType: "PACKAGE_BODY" });
    expect(tab.sourceLoad).toBeUndefined();
  });

  it("keeps the resolved (fallback) object type on the tab, not the requested one", async () => {
    // PROCEDURE requested, backend returns empty → routine fallback to FUNCTION
    mocks.getObjectSource.mockImplementation(async (_connectionId, _database, _schema, _name, objectType: string) => objectSource(objectType === "FUNCTION" ? "CREATE OR REPLACE FUNCTION app.foo RETURN NUMBER IS BEGIN RETURN 1; END;" : ""));
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();

    store.openObjectSourceTabPending(pendingOptions({ name: "foo", objectType: "PROCEDURE" }));
    await settle();

    expect(store.tabs[0]?.objectSource).toMatchObject({ name: "foo", objectType: "FUNCTION" });
  });

  it("surfaces a failure inside the tab and retries in place", async () => {
    mocks.getObjectSource.mockRejectedValueOnce(new Error("ORA-00942: table or view does not exist"));
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();

    const id = store.openObjectSourceTabPending(pendingOptions({ name: "v_orders", objectType: "VIEW" }));
    await settle();

    const failed = store.tabs[0]!;
    expect(failed.id).toBe(id);
    expect(failed.sourceLoad?.error).toContain("ORA-00942");
    expect(failed.sql).toBe("");
    // A failure doesn't swallow the tab: the user retries in this tab instead of only getting a toast

    mocks.getObjectSource.mockResolvedValueOnce(objectSource("CREATE OR REPLACE VIEW app.v_orders AS SELECT 2 FROM dual"));
    store.retryObjectSourceTab(id);
    // Retry goes straight back to the loading state (error cleared → tab bar spinner again)
    expect(store.tabs[0]?.sourceLoad?.error).toBeUndefined();
    await settle();

    expect(store.tabs).toHaveLength(1);
    expect(store.tabs[0]?.sql).toBe("CREATE OR REPLACE VIEW app.v_orders AS SELECT 2 FROM dual");
    expect(store.tabs[0]?.sourceLoad).toBeUndefined();
  });

  it("drops the result when the tab was closed while loading", async () => {
    let resolveSource: ((value: unknown) => void) | undefined;
    mocks.getObjectSource.mockReturnValue(new Promise((resolve) => (resolveSource = resolve)));
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();

    const id = store.openObjectSourceTabPending(pendingOptions({ name: "v_orders", objectType: "VIEW" }));
    store.closeTab(id);
    expect(store.tabs).toHaveLength(0);

    resolveSource?.(objectSource("CREATE OR REPLACE VIEW app.v_orders AS SELECT 1 FROM dual"));
    await settle();

    // Closing means giving up: don't recreate the tab or write into the closed container
    expect(store.tabs).toHaveLength(0);
  });

  it("reuses the pending tab and the in-flight request on a repeat click", async () => {
    let resolveSource: ((value: unknown) => void) | undefined;
    mocks.getObjectSource.mockReturnValue(new Promise((resolve) => (resolveSource = resolve)));
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();

    const options = pendingOptions({ name: "v_orders", objectType: "VIEW" });
    const first = store.openObjectSourceTabPending(options);
    const second = store.openObjectSourceTabPending(options);

    expect(second).toBe(first);
    expect(store.tabs).toHaveLength(1);

    // The second click happens before the request is actually sent (the loader awaits ensureConnected first),
    // so wait for microtasks to settle before confirming only one request was sent
    await settle();
    expect(mocks.getObjectSource).toHaveBeenCalledTimes(1);

    resolveSource?.(objectSource("CREATE OR REPLACE VIEW app.v_orders AS SELECT 1 FROM dual"));
    await settle();
    expect(store.tabs).toHaveLength(1);
  });

  it("reuses an already loaded tab instantly and revalidates it in the background", async () => {
    mocks.getObjectSource.mockResolvedValue(objectSource("CREATE OR REPLACE VIEW app.v_orders AS SELECT 1 FROM dual"));
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();

    const options = pendingOptions({ name: "v_orders", objectType: "VIEW" });
    const first = store.openObjectSourceTabPending(options);
    await settle();
    expect(mocks.getObjectSource).toHaveBeenCalledTimes(1);
    expect(store.activeTabId).toBe(first);

    // Reopening: no second spinner tab; go straight back to the same tab without entering the loading state
    mocks.getObjectSource.mockResolvedValueOnce(objectSource("CREATE OR REPLACE VIEW app.v_orders AS SELECT 2 FROM dual"));
    expect(store.openObjectSourceTabPending(options)).toBe(first);
    expect(store.tabs).toHaveLength(1);
    expect(store.tabs[0]?.sourceLoad).toBeUndefined();
    // The reuse path skips ensureConnected, but tree actions still make that connection the current one by convention
    expect(mocks.connectionStore.activeConnectionId).toBe(CONNECTION_ID);

    await settle();
    // Background revalidation: reopening gets the latest DDL (before the change every open refetched the source,
    // and the source tab has no other refresh entry point, so reuse can't skip this check)
    expect(mocks.getObjectSource).toHaveBeenCalledTimes(2);
    expect(store.tabs[0]?.sql).toBe("CREATE OR REPLACE VIEW app.v_orders AS SELECT 2 FROM dual");
    expect(store.tabs[0]?.sourceLoad).toBeUndefined();
  });

  it("never clobbers unsaved edits when revalidating in the background", async () => {
    mocks.getObjectSource.mockResolvedValue(objectSource("CREATE OR REPLACE VIEW app.v_orders AS SELECT 1 FROM dual"));
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();

    const options = pendingOptions({ name: "v_orders", objectType: "VIEW" });
    const id = store.openObjectSourceTabPending(options);
    await settle();

    // The user edited the source tab (unsaved)
    store.updateSql(id, "CREATE OR REPLACE VIEW app.v_orders AS SELECT 999 FROM dual");

    mocks.getObjectSource.mockResolvedValueOnce(objectSource("CREATE OR REPLACE VIEW app.v_orders AS SELECT 2 FROM dual"));
    store.openObjectSourceTabPending(options);
    await settle();

    expect(store.tabs[0]?.sql).toContain("SELECT 999");
    expect(store.tabs[0]?.originalSql).not.toBe(store.tabs[0]?.sql);
  });

  it("hands the loaded source to an existing tab that already matches the resolved identity", async () => {
    // A tab resolved as FUNCTION already exists; this request is for PROCEDURE (the tree's type may be wrong),
    // so the up-front reuse check can't match; open pending first and hand over once the fallback resolves FUNCTION.
    mocks.getObjectSource.mockImplementation(async (_connectionId, _database, _schema, _name, objectType: string) => objectSource(objectType === "FUNCTION" ? "CREATE OR REPLACE FUNCTION app.foo RETURN NUMBER IS BEGIN RETURN 1; END;" : ""));
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();

    const existingId = store.openObjectSourceTab({
      connectionId: CONNECTION_ID,
      database: DATABASE,
      title: "Source - foo",
      schema: SCHEMA,
      sql: "CREATE OR REPLACE FUNCTION app.foo RETURN NUMBER IS BEGIN RETURN 0; END;",
      objectSource: { schema: SCHEMA, name: "foo", objectType: "FUNCTION" },
    });

    const pendingId = store.openObjectSourceTabPending(pendingOptions({ name: "foo", objectType: "PROCEDURE" }));
    expect(store.tabs).toHaveLength(2);
    expect(pendingId).not.toBe(existingId);

    await settle();

    // The pending placeholder hands over to the existing tab, leaving no second tab for the same object
    expect(store.tabs).toHaveLength(1);
    expect(store.tabs[0]?.id).toBe(existingId);
    expect(store.tabs[0]?.sql).toBe("CREATE OR REPLACE FUNCTION app.foo RETURN NUMBER IS BEGIN RETURN 1; END;");
    expect(store.tabs[0]?.sourceLoad).toBeUndefined();
  });

  it("honors backend editability: read-only sources load as a plain source tab", async () => {
    mocks.getObjectSource.mockResolvedValue(objectSource("CREATE SEQUENCE app.seq_users", false));
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();

    store.openObjectSourceTabPending(pendingOptions({ name: "seq_users", objectType: "VIEW" }));
    await settle();

    const tab = store.tabs[0]!;
    expect(tab.sql).toBe("CREATE SEQUENCE app.seq_users");
    expect(tab.sourceView).toBe(true);
    expect(tab.objectSource).toBeUndefined();
    expect(tab.sourceLoad).toBeUndefined();
  });

  it("reuses a read-only trigger tab and refreshes its DDL instead of opening a new tab (issue #14517)", async () => {
    // PostgreSQL trigger source is still read-only (no objectSource), covering the findLoadedReadOnlySourceTab
    // reuse path; MySQL/Oracle-family triggers can now be saved (#14489) and take the objectSource dedup branch.
    mocks.connectionStore.dbType = "postgresql";
    const triggerSource = (source: string) => ({ ...objectSource(source), object_type: "TRIGGER" as const });
    mocks.getObjectSource.mockResolvedValue(triggerSource("CREATE TRIGGER app.trg_audit BEFORE INSERT ON app.t FOR EACH ROW BEGIN END"));
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();

    const options = pendingOptions({ name: "trg_audit", objectType: "TRIGGER" });
    const id = store.openObjectSourceTabPending(options);
    await settle();
    expect(store.tabs).toHaveLength(1);
    expect(store.tabs[0]?.objectSource).toBeUndefined();
    expect(store.tabs[0]?.sourceLoad).toBeUndefined();

    mocks.getObjectSource.mockResolvedValue(triggerSource("CREATE TRIGGER app.trg_audit BEFORE INSERT ON app.t FOR EACH ROW SET NEW.updated_at = NOW()"));
    expect(store.openObjectSourceTabPending(options)).toBe(id);
    await settle();

    expect(store.tabs).toHaveLength(1);
    expect(store.activeTabId).toBe(id);
    expect(store.tabs[0]?.sql).toContain("SET NEW.updated_at = NOW()");
    expect(store.tabs[0]?.sourceLoad).toBeUndefined();
    expect(mocks.getObjectSource).toHaveBeenCalledTimes(2);
  });

  it("switches to a dirty read-only trigger tab without refetching or clobbering edits", async () => {
    mocks.connectionStore.dbType = "postgresql";
    mocks.getObjectSource.mockResolvedValue({ ...objectSource("CREATE TRIGGER app.trg_audit BEFORE INSERT ON app.t FOR EACH ROW BEGIN END"), object_type: "TRIGGER" as const });
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();

    const options = pendingOptions({ name: "trg_audit", objectType: "TRIGGER" });
    const id = store.openObjectSourceTabPending(options);
    await settle();
    store.updateSql(id, "user's unsaved draft");

    expect(store.openObjectSourceTabPending(options)).toBe(id);
    await settle();

    expect(store.tabs).toHaveLength(1);
    expect(store.tabs[0]?.sql).toBe("user's unsaved draft");
    expect(mocks.getObjectSource).toHaveBeenCalledTimes(1);
  });

  it("keeps a routine source tab saveable when opened from the view entry", async () => {
    // Single/double-clicking a procedure in the sidebar is "View Source" (initialEditing=false). That tab must
    // still carry objectSource, otherwise Ctrl+S degrades to "save to SQL library" and the user can no longer edit
    // the procedure (v0.6.18 regression). The same "view" should also reuse the same tab.
    mocks.getObjectSource.mockResolvedValue(objectSource("CREATE OR REPLACE PROCEDURE app.sp_run AS BEGIN NULL; END;"));
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();

    const options = { ...pendingOptions({ name: "sp_run", objectType: "PROCEDURE" as const }), initialEditing: false };
    const id = store.openObjectSourceTabPending(options);
    await settle();

    expect(store.tabs).toHaveLength(1);
    expect(store.tabs[0]?.sql).toBe("CREATE OR REPLACE PROCEDURE app.sp_run AS BEGIN NULL; END;");
    expect(store.tabs[0]?.objectSource).toMatchObject({ schema: SCHEMA, name: "sp_run", objectType: "PROCEDURE" });

    expect(store.openObjectSourceTabPending(options)).toBe(id);
    await settle();
    expect(store.tabs).toHaveLength(1);
  });

  it("reuses a view-only sequence tab on repeated view opens", async () => {
    mocks.connectionStore.dbType = "oceanbase-oracle";
    mocks.getObjectSource.mockResolvedValue(objectSource('CREATE SEQUENCE "APP"."SEQ_USERS" START WITH 10 INCREMENT BY 2'));
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();

    const options = { ...pendingOptions({ name: "SEQ_USERS", objectType: "SEQUENCE" as const }), initialEditing: false };
    const id = store.openObjectSourceTabPending(options);
    await settle();
    expect(store.tabs[0]?.objectSource).toBeUndefined();

    expect(store.openObjectSourceTabPending(options)).toBe(id);
    await settle();
    expect(store.tabs).toHaveLength(1);
    expect(store.tabs[0]?.sql).toContain("CREATE SEQUENCE");
    expect(store.tabs[0]?.objectSource).toBeUndefined();
  });

  it("keeps OceanBase sequence CREATE source for viewing and uses ALTER only for editing", async () => {
    mocks.connectionStore.dbType = "oceanbase-oracle";
    mocks.getObjectSource.mockResolvedValue(objectSource('CREATE SEQUENCE "APP"."SEQ_USERS" START WITH 10 INCREMENT BY 2'));
    mocks.buildEditableObjectSource.mockResolvedValue('ALTER SEQUENCE "APP"."SEQ_USERS" INCREMENT BY 2');
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    const base = pendingOptions({ name: "SEQ_USERS", objectType: "SEQUENCE" });

    store.openObjectSourceTabPending({ ...base, initialEditing: false });
    await settle();
    expect(store.tabs[0]?.sql).toContain("CREATE SEQUENCE");
    expect(store.tabs[0]?.sql).toContain("START WITH 10");
    expect(store.tabs[0]?.objectSource).toBeUndefined();

    store.openObjectSourceTabPending({ ...base, initialEditing: true });
    await settle();
    expect(store.tabs).toHaveLength(2);
    expect(store.tabs[1]?.sql).toBe('ALTER SEQUENCE "APP"."SEQ_USERS" INCREMENT BY 2');
    expect(store.tabs[1]?.objectSource).toMatchObject({ schema: SCHEMA, name: "SEQ_USERS", objectType: "SEQUENCE" });

    mocks.buildEditableObjectSource.mockResolvedValue('ALTER SEQUENCE "APP"."SEQ_USERS" INCREMENT BY 4');
    const editId = store.tabs[1]!.id;
    expect(store.openObjectSourceTabPending({ ...base, initialEditing: true })).toBe(editId);
    await settle();
    expect(store.tabs).toHaveLength(2);
    expect(store.tabs[1]?.sql).toBe('ALTER SEQUENCE "APP"."SEQ_USERS" INCREMENT BY 4');
  });
});
