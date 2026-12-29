import { createPinia, setActivePinia } from "pinia";
import { serializeOpenTabs } from "@/lib/app/openTabsPersistence";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  analyzeEditableQueryEditability: vi.fn(),
  cancelQuery: vi.fn(),
  closeClientConnectionSession: vi.fn(),
  closeQuerySession: vi.fn(),
  ensureConnected: vi.fn(),
  executeMulti: vi.fn(),
  executeMultiWithProgress: vi.fn(),
  executeQuery: vi.fn(),
  getConnectionConfig: vi.fn(),
  prepareQueryPaginationExecutionPlan: vi.fn(),
  saveOpenTabsState: vi.fn(),
  clearDataGridPendingSnapshot: vi.fn(),
  clearDataGridPendingSnapshotsForTab: vi.fn(),
}));

vi.mock("@/lib/backend/api", () => ({
  analyzeEditableQueryEditability: mocks.analyzeEditableQueryEditability,
  cancelQuery: mocks.cancelQuery,
  closeClientConnectionSession: mocks.closeClientConnectionSession,
  closeQuerySession: mocks.closeQuerySession,
  executeMulti: mocks.executeMulti,
  executeMultiWithProgress: mocks.executeMultiWithProgress,
  executeQuery: mocks.executeQuery,
  prepareQueryPaginationExecutionPlan: mocks.prepareQueryPaginationExecutionPlan,
  saveOpenTabsState: mocks.saveOpenTabsState,
}));

vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: () => ({
    ensureConnected: mocks.ensureConnected,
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

function installLocalStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => data.set(key, value)),
    removeItem: vi.fn((key: string) => data.delete(key)),
  });
}

/** The 4th positional argument of executeMulti is the tab's schema. */
function executedSchema(): string | undefined {
  const call = mocks.executeMulti.mock.calls.at(-1);
  expect(call).toBeDefined();
  return call![3] as string | undefined;
}

describe("explicit scope of the SQL Server tab schema", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    installLocalStorage();
    setActivePinia(createPinia());
    mocks.cancelQuery.mockResolvedValue(true);
    mocks.ensureConnected.mockResolvedValue(undefined);
    mocks.getConnectionConfig.mockReturnValue({ id: "sql-1", name: "SQL Server", db_type: "sqlserver", database: "app", query_timeout_secs: 30 });
    mocks.prepareQueryPaginationExecutionPlan.mockImplementation(async (options) => ({
      sqlToExecute: options.sql,
      pageSql: undefined,
      pageLimit: undefined,
      pageOffset: undefined,
      countSql: undefined,
      useAgentResultSession: false,
    }));
    mocks.analyzeEditableQueryEditability.mockResolvedValue({ editable: false, reason: "multiple-statements" });
    mocks.executeMulti.mockResolvedValue([{ columns: ["id"], rows: [[1]], affected_rows: 0, execution_time_ms: 1 }]);
    mocks.executeMultiWithProgress.mockImplementation(async (connectionId, database, sql, onProgress, schema, options) => {
      const results = await mocks.executeMulti(connectionId, database, sql, schema, options?.executionId, options);
      results.forEach((result: any, index: number) => {
        onProgress({
          executionId: options?.executionId,
          statementIndex: index,
          completed: index + 1,
          total: results.length,
          success: result.execution_error !== true,
          executionTimeMs: result.execution_time_ms,
          affectedRows: result.affected_rows,
          error: result.error,
        });
      });
      return results;
    });
  });

  it("implicit schema (connection default / restored tab / saved SQL) does not take part in SQL Server rewriting", async () => {
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    // createTab without schemaQualifiesSql is equivalent to a restored/default source.
    const tabId = store.createTab("sql-1", "app", "Query", "query", "core");
    await store.executeTabSql(tabId, "SELECT * FROM products");

    expect(executedSchema()).toBeUndefined();
    expect(store.tabs.find((tab) => tab.id === tabId)?.schema).toBe("core");
  });

  it("still rewrites with the schema explicitly chosen in the toolbar (keeps #8951)", async () => {
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    const tabId = store.createTab("sql-1", "app", "Query", "query");

    store.updateSchema(tabId, "core", { schemaQualifiesSql: true });
    await store.executeTabSql(tabId, "SELECT * FROM products");

    expect(executedSchema()).toBe("core");
  });

  it("a new query from a sidebar schema node is also an explicit scope", async () => {
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    const tabId = store.createTab("sql-1", "app", "Query", "query", "core", undefined, undefined, { schemaQualifiesSql: true });
    await store.executeTabSql(tabId, "SELECT * FROM products");

    expect(executedSchema()).toBe("core");
  });

  it.each([true, false])("duplicating a tab keeps the schema execution scope (explicit choice: %s)", async (explicit) => {
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    const sql = "UPDATE products SET status = 'done' WHERE id = 1";
    const tabId = store.createTab("sql-1", "app", "Query", "query", "core", sql);
    if (explicit) store.updateSchema(tabId, "core", { schemaQualifiesSql: true });
    const expectedSchema = explicit ? "core" : undefined;
    await store.executeTabSql(tabId, sql);
    expect(executedSchema()).toBe(expectedSchema);

    store.duplicateTab(tabId);
    const duplicated = store.tabs.find((tab) => tab.id !== tabId)!;
    expect(duplicated.schema).toBe("core");
    expect(duplicated.sql).toBe(sql);
    await store.executeTabSql(duplicated.id, duplicated.sql);

    expect(executedSchema()).toBe(expectedSchema);
  });

  it("clearing or switching the database also clears the explicit scope", async () => {
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    const tabId = store.createTab("sql-1", "app", "Query", "query", "core", undefined, undefined, { schemaQualifiesSql: true });
    store.updateDatabase(tabId, "other");
    const tab = store.tabs.find((item) => item.id === tabId)!;
    expect(tab.schema).toBeUndefined();
    expect(tab.schemaQualifiesSql).toBeUndefined();

    store.updateSchema(tabId, "core", { schemaQualifiesSql: true });
    store.updateSchema(tabId, undefined);
    expect(tab.schemaQualifiesSql).toBeUndefined();
  });

  it("non-SQL Server databases are not limited by the explicit scope", async () => {
    mocks.getConnectionConfig.mockReturnValue({ id: "pg-1", name: "PG", db_type: "postgres", database: "app", query_timeout_secs: 30 });
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    const tabId = store.createTab("pg-1", "app", "Query", "query", "reporting");
    await store.executeTabSql(tabId, 'SELECT * FROM "users"');

    expect(executedSchema()).toBe("reporting");
  });

  it("the explicit scope is not persisted with the tab; after restore it falls back to server default resolution", async () => {
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    const tabId = store.createTab("sql-1", "app", "Query", "query", "core", undefined, undefined, { schemaQualifiesSql: true });
    const tab = store.tabs.find((item) => item.id === tabId)!;

    expect(serializeOpenTabs([tab])[0]).not.toHaveProperty("schemaQualifiesSql");
  });
});
