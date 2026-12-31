import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ColumnInfo, QueryResult } from "@/types/database";
import { useQueryStore } from "@/stores/queryStore";
import { readTabResultSnapshot } from "@/lib/tabs/tabResultCache";

vi.mock("@/lib/tabs/tabResultCache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tabs/tabResultCache")>()),
  readTabResultSnapshot: vi.fn(),
}));

function sampleResult(): QueryResult {
  return { columns: ["id"], rows: [[1]], affected_rows: 0, execution_time_ms: 1 };
}

function column(name: string): ColumnInfo {
  return { name, data_type: "integer", is_nullable: false, column_default: null, is_primary_key: true, extra: null };
}

describe("data tab snapshot restore vs tableMetaPending", () => {
  beforeEach(() => {
    vi.mocked(readTabResultSnapshot).mockReset();
    vi.unstubAllGlobals();
    setActivePinia(createPinia());
  });

  it("keeps projection-only metadata pending until complete identity metadata arrives", () => {
    const store = useQueryStore();
    const tabId = store.createTab("pg-1", "app", "users", "data", "public");
    const tab = store.tabs.find((item) => item.id === tabId)!;
    const metadata = { tableName: "users", schema: "public", columns: [column("id")], primaryKeys: ["id"] };
    store.setTableMeta(tabId, metadata);
    expect(tab.tableMetaPending).toBe(false);

    store.setTableMeta(tabId, { ...metadata, columns: [{ ...column("id"), is_primary_key: false }], primaryKeys: [] }, { rowIdentityPending: true });
    expect(tab.tableMetaPending).toBe(true);
    expect(tab.tableMeta?.primaryKeys).toEqual([]);
    store.setTableMeta(tabId, { ...metadata, columns: [], primaryKeys: [] });
    expect(tab.tableMetaPending).toBe(true);

    store.setTableMeta(tabId, metadata);
    expect(tab.tableMetaPending).toBe(false);
  });

  it("does not roll back real metadata to a placeholder snapshot and re-pends placeholder restores", async () => {
    vi.mocked(readTabResultSnapshot).mockResolvedValueOnce({ result: sampleResult(), tableMeta: { tableName: "users", schema: "public", columns: [], primaryKeys: [] } });
    const store = useQueryStore();

    const tabId = store.createTab("pg-1", "app", "users", "data", "public");
    const tab = store.tabs.find((item) => item.id === tabId)!;
    // Real metadata arrived after the snapshot was persisted and cleared pending
    tab.tableMeta = { tableName: "users", schema: "public", columns: [column("id")], primaryKeys: ["id"] };
    tab.tableMetaPending = false;
    tab.resultEvicted = true;
    tab.resultCacheKey = "cache-key";

    await store.reloadEvictedTab(tabId);

    // The snapshot really was restored (guards against a false pass where the restore never happened)
    expect(tab.result).toBeDefined();
    expect(tab.resultEvicted).toBeUndefined();
    // Snapshot restore must not roll real metadata back to a placeholder identity (otherwise pending=false + empty primary key = edit gating broken)
    expect(tab.tableMeta?.columns.length).toBe(1);
    expect(tab.tableMeta?.primaryKeys).toEqual(["id"]);
    expect(tab.tableMetaPending).toBe(false);
  });

  it("re-pends the edit gate when a restore leaves only placeholder metadata", async () => {
    vi.mocked(readTabResultSnapshot).mockResolvedValueOnce({ result: sampleResult(), tableMeta: { tableName: "users", schema: "public", columns: [], primaryKeys: [] } });
    const store = useQueryStore();

    const tabId = store.createTab("pg-1", "app", "users", "data", "public");
    const tab = store.tabs.find((item) => item.id === tabId)!;
    // Currently there is only a placeholder identity too (real metadata never landed)
    tab.tableMeta = { tableName: "users", schema: "public", columns: [], primaryKeys: [] };
    tab.tableMetaPending = false;
    tab.resultEvicted = true;
    tab.resultCacheKey = "cache-key";

    await store.reloadEvictedTab(tabId);

    expect(tab.result).toBeDefined();
    // After restore the row identity is still unknown: edit gating must be suspended again
    expect(tab.tableMetaPending).toBe(true);
  });

  it("does not replace current data-tab metadata with an older non-empty result snapshot", async () => {
    vi.mocked(readTabResultSnapshot).mockResolvedValueOnce({ result: sampleResult(), tableMeta: { tableName: "users", schema: "public", columns: [column("old_name")], primaryKeys: [] } });
    const store = useQueryStore();

    const tabId = store.createTab("pg-1", "app", "users", "data", "public");
    const tab = store.tabs.find((item) => item.id === tabId)!;
    tab.tableMeta = { tableName: "users", schema: "public", columns: [column("new_name")], primaryKeys: ["new_name"] };
    tab.tableMetaPending = false;
    tab.resultEvicted = true;
    tab.resultCacheKey = "cache-key";

    await store.reloadEvictedTab(tabId);

    expect(tab.result).toBeDefined();
    expect(tab.tableMeta?.columns.map((item) => item.name)).toEqual(["new_name"]);
    expect(tab.tableMeta?.primaryKeys).toEqual(["new_name"]);
    expect(tab.tableMetaPending).toBe(false);
  });
});
