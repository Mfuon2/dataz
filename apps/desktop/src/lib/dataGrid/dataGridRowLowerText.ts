import type { CellValue } from "@/lib/dataGrid/cellValue";

type RowLowerTextEntry = {
  /** Source value reference per cached column: after an in-place cell edit the reference differs, so only that cell is recomputed */
  values: CellValue[];
  lowers: (string | undefined)[];
};

/**
 * Lowercase text cache for search, keyed by row array identity in a WeakMap:
 * - the working set naturally equals the result rows in memory (row arrays are stable markRaw references),
 *   with no zero-hit thrashing of a fixed-capacity LRU under full sequential scans; GC reclaims old results;
 * - the caller invalidates everything with clear() when display formatters/column types change.
 */
export function createRowLowerTextCache(format: (value: CellValue, columnIndex: number) => string) {
  let cache = new WeakMap<object, RowLowerTextEntry>();

  function get(rowData: CellValue[], columnIndex: number): string {
    let entry = cache.get(rowData);
    if (!entry) {
      entry = { values: [], lowers: [] };
      cache.set(rowData, entry);
    }
    const value = rowData[columnIndex];
    const cached = entry.lowers[columnIndex];
    if (cached !== undefined && Object.is(entry.values[columnIndex], value)) return cached;
    const lower = format(value, columnIndex).toLowerCase();
    entry.values[columnIndex] = value;
    entry.lowers[columnIndex] = lower;
    return lower;
  }

  function clear() {
    cache = new WeakMap<object, RowLowerTextEntry>();
  }

  return { get, clear };
}
