import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ColumnInfo } from "@/types/database";

const mocks = vi.hoisted(() => ({
  getColumns: vi.fn(),
  listIndexes: vi.fn(),
}));

vi.mock("@/lib/backend/api", () => ({
  getColumns: mocks.getColumns,
  listIndexes: mocks.listIndexes,
}));

import { clearTableMetadataCache, getCachedTableMetadata, invalidateTableMetadataCache, loadTableMetadata } from "@/lib/metadata/tableMetadataCache";

function column(name: string): ColumnInfo {
  return { name, data_type: "integer", is_nullable: false, column_default: null, is_primary_key: true, extra: null };
}

const request = { connectionId: "c1", database: "db", schema: "public", tableName: "users", databaseType: "postgres" } as const;

describe("tableMetadataCache invalidation", () => {
  beforeEach(() => {
    clearTableMetadataCache();
    vi.clearAllMocks();
    mocks.listIndexes.mockResolvedValue([]);
  });

  it("a stale in-flight load cannot overwrite the cache after invalidation", async () => {
    // An old load (started before the structure change) is suspended
    let releaseOldColumns: (columns: ColumnInfo[]) => void = () => {};
    mocks.getColumns.mockReturnValueOnce(
      new Promise<ColumnInfo[]>((resolve) => {
        releaseOldColumns = resolve;
      }),
    );
    const oldLoad = loadTableMetadata({ ...request });

    // Structure save: invalidate the cache and force a fresh fetch
    invalidateTableMetadataCache({ connectionId: "c1", database: "db", tableName: "users" });
    mocks.getColumns.mockResolvedValueOnce([column("id_new")]);
    const fresh = await loadTableMetadata({ ...request, force: true });
    expect(fresh.metadata.columns[0]?.name).toBe("id_new");

    // The old load returns last: it must not backfill over the new value
    releaseOldColumns([column("id_old")]);
    const oldResult = await oldLoad;
    expect(oldResult.metadata.columns[0]?.name).toBe("id_old");
    expect(getCachedTableMetadata(request)?.metadata.columns[0]?.name).toBe("id_new");
  });

  it("a follower starting after invalidation does not join the stale in-flight load", async () => {
    // An old load (started before invalidation, non-force, registered as in flight) is suspended
    let releaseOldColumns: (columns: ColumnInfo[]) => void = () => {};
    mocks.getColumns.mockReturnValueOnce(
      new Promise<ColumnInfo[]>((resolve) => {
        releaseOldColumns = resolve;
      }),
    );
    const oldLoad = loadTableMetadata({ ...request });

    invalidateTableMetadataCache({ connectionId: "c1", database: "db", tableName: "users" });

    // A non-force follower after invalidation must not join the old in-flight load (its invalidation generation would come from after
    // the invalidation, so completion would write the old result back to the cache); it must start a new load
    mocks.getColumns.mockResolvedValueOnce([column("id_new")]);
    const follower = await loadTableMetadata({ ...request });
    expect(follower.metadata.columns[0]?.name).toBe("id_new");
    expect(mocks.getColumns).toHaveBeenCalledTimes(2);

    releaseOldColumns([column("id_old")]);
    await oldLoad;
    expect(getCachedTableMetadata(request)?.metadata.columns[0]?.name).toBe("id_new");
  });

  it("invalidating one table does not disturb another table's in-flight load", async () => {
    const requestB = { ...request, tableName: "orders" } as const;
    // A and B both suspended
    const releases = new Map<string, (columns: ColumnInfo[]) => void>();
    mocks.getColumns.mockImplementation(
      (_connectionId: string, _database: string, _schema: string, tableName: string) =>
        new Promise<ColumnInfo[]>((resolve) => {
          releases.set(tableName, resolve);
        }),
    );
    const loadA = loadTableMetadata({ ...request });
    const loadB = loadTableMetadata({ ...requestB });
    await Promise.resolve();

    // Invalidate only A
    invalidateTableMetadataCache({ connectionId: "c1", database: "db", tableName: "users" });

    // B's follower must reuse the original in-flight request: total requests stay at 2 (one for A, one for B).
    // Yield a microtask first so the coordinator's load actually starts and the assertion means something
    const followerB = loadTableMetadata({ ...requestB });
    await Promise.resolve();
    expect(mocks.getColumns).toHaveBeenCalledTimes(2);

    // B returns and writes the cache normally
    releases.get("orders")?.([column("order_id")]);
    expect((await loadB).metadata.columns[0]?.name).toBe("order_id");
    expect((await followerB).metadata.columns[0]?.name).toBe("order_id");
    expect(getCachedTableMetadata(requestB)?.metadata.columns[0]?.name).toBe("order_id");

    // A crossed the invalidation boundary: it must not write the cache on completion
    releases.get("users")?.([column("id_old")]);
    await loadA;
    expect(getCachedTableMetadata(request)).toBeUndefined();
  });

  it("caches normally when no invalidation crosses the load", async () => {
    mocks.getColumns.mockResolvedValueOnce([column("id")]);
    await loadTableMetadata({ ...request });
    expect(getCachedTableMetadata(request)?.metadata.columns[0]?.name).toBe("id");
    // Cache hit: no new request
    await loadTableMetadata({ ...request });
    expect(mocks.getColumns).toHaveBeenCalledTimes(1);
  });
});
