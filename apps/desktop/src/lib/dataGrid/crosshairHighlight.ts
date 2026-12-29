import type { CellPosition } from "@/lib/dataGrid/gridSelection";

/**
 * Row/column crosshair highlight target. Resolves only the raw selection state, with no transpose projection (transpose is a pure display mapping;
 * DataGrid swaps the x/y axes when rendering). Shared by the Canvas / regular DOM / transposed DOM render branches.
 *
 * Coordinate conventions:
 * - rowIndex is the raw row (displayIndex);
 * - visibleColIdx is the visible column index (selectionFocus.colIndex semantics, matching cellIsSelected);
 * - actualColIdx is the real column index at visibleColumnIndexes[visibleColIdx].
 */
export interface CrosshairTarget {
  rowIndex: number; // raw row (displayIndex)
  visibleColIdx: number; // selectionFocus.colIndex (visible column)
  actualColIdx: number; // visibleColumnIndexes[visibleColIdx]
  rowCrosshair: boolean; // whether this axis is drawn (not "is this the focus cell")
  columnCrosshair: boolean;
}

export interface ResolveCrosshairTargetOptions {
  selectionFocus: CellPosition | null;
  selectionAnchor: CellPosition | null;
  hasRowSelection: boolean;
  hasColumnSelection: boolean;
  visibleColumnIndexes: readonly number[];
  /** Derived row for a whole-row selection with no cell focus (DataGrid derives it from lastClickedRowIndex / the first selectedRowId) */
  fallbackRowIndex?: number | null;
  /** Derived column for a whole-column selection with no cell focus (DataGrid derives it from the first selectedColumnIndexes) */
  fallbackColumnIndex?: number | null;
}

export function resolveCrosshairTarget(options: ResolveCrosshairTargetOptions): CrosshairTarget | null {
  const { selectionFocus, hasRowSelection, hasColumnSelection, visibleColumnIndexes } = options;

  if (selectionFocus) {
    const actualColIdx = visibleColumnIndexes[selectionFocus.colIndex];
    if (actualColIdx === undefined) return null;
    // Whole-row/column selection clears focus (selectRow / selectColumns), so a focus on a plain cell or multi-cell range
    // never coexists with a whole-row/column selection; defensively, if they do, light only the matching axis.
    const rowCrosshair = !hasColumnSelection;
    const columnCrosshair = !hasRowSelection;
    return {
      rowIndex: selectionFocus.rowIndex,
      visibleColIdx: selectionFocus.colIndex,
      actualColIdx,
      rowCrosshair,
      columnCrosshair,
    };
  }

  // selectRow / handleRowClick call clearCellSelection() to clear focus, so a whole-row selection can only derive a row.
  if (hasRowSelection) {
    if (options.fallbackRowIndex === null || options.fallbackRowIndex === undefined) return null;
    const actualColIdx = visibleColumnIndexes[0];
    if (actualColIdx === undefined) return null;
    return {
      rowIndex: options.fallbackRowIndex,
      visibleColIdx: 0,
      actualColIdx,
      rowCrosshair: true,
      columnCrosshair: false,
    };
  }

  // selectColumns clears anchor/focus, so a whole-column selection can only derive a column.
  if (hasColumnSelection) {
    if (options.fallbackColumnIndex === null || options.fallbackColumnIndex === undefined) return null;
    const actualColIdx = visibleColumnIndexes[options.fallbackColumnIndex];
    if (actualColIdx === undefined) return null;
    return {
      rowIndex: 0,
      visibleColIdx: options.fallbackColumnIndex,
      actualColIdx,
      rowCrosshair: false,
      columnCrosshair: true,
    };
  }

  // Nothing is drawn with no focus, while loading, or for an empty result.
  return null;
}
