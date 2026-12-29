import { afterEach, describe, expect, it, vi } from "vitest";
import * as api from "@/lib/backend/api.ts";
import type { DatabaseSearchColumnLite } from "@/lib/database/databaseSearchColumns";
import { countProbeConditions, DATABASE_SEARCH_PROBE_CONDITION_LIMIT, DATABASE_SEARCH_PROBE_TABLE_BATCH_SIZE, nextProbeChunkEnd, probeTables } from "@/lib/database/databaseSearchProbe";

afterEach(() => {
  vi.restoreAllMocks();
});

function col(name: string, data_type: string): DatabaseSearchColumnLite {
  return { name, data_type, is_primary_key: false };
}

describe("databaseSearchProbe", () => {
  it("counts text columns and numeric columns only for numeric terms", () => {
    const columns = [col("a", "varchar"), col("b", "int"), col("c", "text"), col("d", "decimal")];
    expect(countProbeConditions(columns, "alice")).toBe(2);
    expect(countProbeConditions(columns, "42")).toBe(4);
    expect(countProbeConditions([], "alice")).toBe(0);
  });

  it("caps chunks at the table batch size", () => {
    const tasks = Array.from({ length: 30 }, () => [col("a", "varchar")]);
    expect(nextProbeChunkEnd(0, tasks.length, tasks, "x")).toBe(DATABASE_SEARCH_PROBE_TABLE_BATCH_SIZE);
    expect(nextProbeChunkEnd(15, tasks.length, tasks, "x")).toBe(30);
  });

  it("splits before the table that would exceed the condition limit", () => {
    // 60 conditions per table: 480 cumulative by table 8, table 9 would reach 540 > 500 → the batch splits after table 8
    const heavy = Array.from({ length: 60 }, (_, i) => col(`c${i}`, "varchar"));
    const tasks = Array.from({ length: 12 }, () => heavy);
    expect(nextProbeChunkEnd(0, tasks.length, tasks, "x")).toBe(8);

    // Tables without column info count as 0 conditions and never hit the limit
    const unknown = [heavy, undefined, heavy, undefined];
    expect(nextProbeChunkEnd(0, 4, unknown, "x")).toBe(4);
  });

  it("always takes at least one table even beyond the condition limit", () => {
    const huge = Array.from({ length: DATABASE_SEARCH_PROBE_CONDITION_LIMIT + 10 }, (_, i) => col(`c${i}`, "varchar"));
    expect(nextProbeChunkEnd(0, 3, [huge, huge, huge], "x")).toBe(1);
  });

  it("maps label rows back to hit table indexes via includedIndices", async () => {
    const buildSpy = vi.spyOn(api, "buildDatabaseSearchProbeSql").mockResolvedValue({
      sql: "SELECT 1",
      // 3 input tables: tables 0 and 2 enter the probe branch (t0, t1), table 1 is filtered out
      includedIndices: [0, 2],
    });
    const executeQuery = vi.fn().mockResolvedValue({
      columns: ["TABLE_LABEL", "HITS"],
      rows: [
        ["t0", 3],
        ["t1", 0],
        ["tX", 9],
      ],
    });

    const hits = await probeTables({
      databaseType: "dameng",
      term: "alice",
      limit: 20,
      tables: [
        { tableName: "a", columns: [col("x", "varchar2")] },
        { tableName: "b", columns: [col("x", "blob")] },
        { tableName: "c", columns: [col("y", "text")] },
      ],
      executeQuery,
      executionId: "e",
    });

    expect(buildSpy).toHaveBeenCalled();
    // t0 hit (hits=3) → input index 0; t1 missed (hits=0); unknown label tX ignored; filtered input index 1 does not appear
    expect([...hits]).toEqual([0]);
    expect(hits.has(1)).toBe(false);
    expect(hits.has(2)).toBe(false);
  });

  it("returns empty set when the builder yields no sql", async () => {
    vi.spyOn(api, "buildDatabaseSearchProbeSql").mockResolvedValue(null);
    const hits = await probeTables({
      databaseType: "mysql",
      term: "alice",
      limit: 20,
      tables: [{ tableName: "a", columns: [col("x", "varchar")] }],
      executeQuery: vi.fn(),
      executionId: "e",
    });
    expect(hits.size).toBe(0);
  });

  it("propagates statement failures so callers fall back per table", async () => {
    vi.spyOn(api, "buildDatabaseSearchProbeSql").mockResolvedValue({ sql: "SELECT 1", includedIndices: [0] });
    const executeQuery = vi.fn().mockRejectedValue(new Error("table dropped"));
    await expect(
      probeTables({
        databaseType: "mysql",
        term: "alice",
        limit: 20,
        tables: [{ tableName: "a", columns: [col("x", "varchar")] }],
        executeQuery,
        executionId: "e",
      }),
    ).rejects.toThrow("table dropped");
  });
});
