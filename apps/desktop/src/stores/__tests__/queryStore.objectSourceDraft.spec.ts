import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A template draft only carries the template's placeholder name and is not any object in the database (#16030 review: the existing `new_procedure`
// was deleted by a draft). These cases lock in that the draft is never treated as that object: opening a same-name object must not land in the draft,
// the placeholder name must not be refreshed or validated against the database, and running the draft's CREATE must not do a replace preparation.
const mocks = vi.hoisted(() => ({
  prepareRoutineSourceRun: vi.fn(async () => true),
  analyzeEditableQueryEditability: vi.fn(),
  cancelQuery: vi.fn(),
  closeClientConnectionSession: vi.fn(),
  closeQuerySession: vi.fn(),
  executeMulti: vi.fn(),
  executeMultiWithProgress: vi.fn(),
  executeQuery: vi.fn(),
  getConnectionConfig: vi.fn(),
  getObjectSource: vi.fn(),
  prepareQueryPaginationExecutionPlan: vi.fn(),
  saveOpenTabsState: vi.fn(),
  clearDataGridPendingSnapshot: vi.fn(),
  clearDataGridPendingSnapshotsForTab: vi.fn(),
}));

vi.mock("@/lib/table/objectSourceEditor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/table/objectSourceEditor")>();
  return { ...actual, prepareRoutineSourceRun: mocks.prepareRoutineSourceRun };
});

vi.mock("@/lib/backend/api", () => ({
  analyzeEditableQueryEditability: mocks.analyzeEditableQueryEditability,
  cancelQuery: mocks.cancelQuery,
  closeClientConnectionSession: mocks.closeClientConnectionSession,
  closeQuerySession: mocks.closeQuerySession,
  executeMulti: mocks.executeMulti,
  executeMultiWithProgress: mocks.executeMultiWithProgress,
  executeQuery: mocks.executeQuery,
  getObjectSource: mocks.getObjectSource,
  prepareQueryPaginationExecutionPlan: mocks.prepareQueryPaginationExecutionPlan,
  saveOpenTabsState: mocks.saveOpenTabsState,
}));

vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: () => ({
    ensureConnected: vi.fn(async () => {}),
    getConfig: mocks.getConnectionConfig,
    recordConnectionLostError: vi.fn(),
  }),
}));

vi.mock("@/stores/settingsStore", () => ({
  useSettingsStore: () => ({
    editorSettings: { autoCalculateTotalRows: false, pageSize: 100, continueOnErrorOnBatch: false, defaultAutoKeepResults: false },
  }),
}));

vi.mock("@/composables/useDataGridEditor", () => ({
  clearDataGridPendingSnapshot: mocks.clearDataGridPendingSnapshot,
  clearDataGridPendingSnapshotsForTab: mocks.clearDataGridPendingSnapshotsForTab,
}));

vi.mock("@/lib/tabs/tabResultCache", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tabs/tabResultCache")>();
  return {
    ...actual,
    writeTabResultSnapshot: vi.fn(async () => true),
    readTabResultSnapshot: vi.fn(async () => undefined),
    deleteTabResultSnapshot: vi.fn(async () => {}),
  };
});

const CONNECTION = { id: "mysql-1", db_type: "mysql", database: "shop" };
// A single statement with no semicolon in the body: the pre-run replace preparation applies only to "one statement".
const create = "CREATE PROCEDURE `shop`.`new_procedure`()\nSELECT 1";

async function openStore() {
  mocks.getConnectionConfig.mockReturnValue(CONNECTION);
  mocks.analyzeEditableQueryEditability.mockResolvedValue({ editable: false, reason: "single-statement" });
  mocks.prepareQueryPaginationExecutionPlan.mockImplementation(async (options: { sql: string }) => ({ sqlToExecute: options.sql, pageSql: options.sql, countSql: undefined, useAgentResultSession: true }));
  mocks.executeMulti.mockResolvedValue([{ columns: [], rows: [], affected_rows: 0, execution_time_ms: 1 }]);
  const { useQueryStore } = await import("@/stores/queryStore");
  return useQueryStore();
}

/** Order in which the sidebar "New Procedure" builds the tab: plain query tab → template → object identity. */
function openTemplateTab(store: Awaited<ReturnType<typeof openStore>>, identity: Record<string, unknown>) {
  const id = store.createTab(CONNECTION.id, "shop", "contextMenu.createProcedure", "query", "shop");
  store.updateSql(id, create);
  store.setObjectSource(id, { name: "new_procedure", objectType: "PROCEDURE", ...identity });
  return id;
}

describe("queryStore object source draft", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: vi.fn((key: string) => data.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => data.set(key, value)),
      removeItem: vi.fn((key: string) => data.delete(key)),
    });
    setActivePinia(createPinia());
  });

  it("runs a draft's CREATE as written, where a tab bound to that routine first replaces it", async () => {
    const store = await openStore();
    const draft = openTemplateTab(store, { draft: true });

    await store.executeTabSql(draft, create);

    expect(mocks.prepareRoutineSourceRun).not.toHaveBeenCalled();
    expect(mocks.executeMulti.mock.calls.map((call) => call[2])).toEqual([create]);

    // The same CREATE run in a tab bound to an existing routine is a replace: do the replace preparation first.
    const bound = openTemplateTab(store, {});
    await store.executeTabSql(bound, create);

    expect(mocks.prepareRoutineSourceRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ connectionId: CONNECTION.id, database: "shop", databaseType: "mysql", objectType: "PROCEDURE", name: "new_procedure", sql: create }));
  }, 30_000);

  it("does not reload a draft from the database", async () => {
    const store = await openStore();
    const draft = openTemplateTab(store, { draft: true });

    expect(store.refreshObjectSourceTab(draft)).toBe(false);

    expect(mocks.getObjectSource).not.toHaveBeenCalled();
    const tab = store.tabs.find((item) => item.id === draft)!;
    expect(tab.sourceLoad).toBeUndefined();
    expect(tab.sql).toBe(create);
  });

  it("opens the placeholder-named routine beside the draft instead of inside it", async () => {
    const store = await openStore();
    const draft = openTemplateTab(store, { schema: "shop", draft: true });
    const options = { connectionId: CONNECTION.id, database: "shop", schema: "shop", title: "Source - new_procedure", sql: "CREATE PROCEDURE new_procedure() SELECT 2", objectSource: { schema: "shop", name: "new_procedure", objectType: "PROCEDURE" as const } };

    expect(store.openObjectSourceTab(options)).not.toBe(draft);
    expect(store.tabs.find((item) => item.id === draft)?.sql).toBe(create);

    // Control: a tab really bound to this routine is reused instead of opening another.
    const bound = openTemplateTab(store, { schema: "shop" });
    expect(store.openObjectSourceTab(options)).toBe(bound);
  });

  it("does not hand a pending open over to a draft", async () => {
    const store = await openStore();
    const draft = openTemplateTab(store, { schema: "shop", draft: true });

    const pending = store.openObjectSourceTabPending({ connectionId: CONNECTION.id, database: "shop", schema: "shop", title: "Source - new_procedure", request: { name: "new_procedure", objectType: "PROCEDURE" } });

    expect(pending).not.toBe(draft);
    expect(store.tabs.find((item) => item.id === draft)?.sourceLoad).toBeUndefined();
  });
});
