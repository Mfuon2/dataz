import type { CellSelectionRange } from "@/lib/dataGrid/gridSelection";

/** Selection frame data: resolves the current selection into a set of contiguous rectangles (frames).
 * Only selections expressible as contiguous rectangles get a frame (Navicat style: light fill + outline);
 * discrete Ctrl-clicked cells can't be rectangularised, so return sparse and the caller falls back to per-cell outlines. */
export interface DataGridSelectionFrames {
  frames: CellSelectionRange[];
  sparse: boolean;
}

export function resolveDataGridSelectionFrames(options: { sparseCellCount: number; hasColumnSelection: boolean; selectedColumnIndexes: ReadonlySet<number>; selectedRange: CellSelectionRange | null; rowCount: number }): DataGridSelectionFrames {
  if (options.sparseCellCount > 0) return { frames: [], sparse: true };

  if (options.hasColumnSelection) {
    const lastRow = Math.max(0, options.rowCount - 1);
    const columns = [...options.selectedColumnIndexes].sort((a, b) => a - b);
    const frames: CellSelectionRange[] = [];
    let runStart = -1;
    let runEnd = -1;
    for (const col of columns) {
      if (runStart < 0) {
        runStart = col;
        runEnd = col;
        continue;
      }
      if (col === runEnd + 1) {
        runEnd = col;
        continue;
      }
      frames.push({ startRow: 0, endRow: lastRow, startCol: runStart, endCol: runEnd });
      runStart = col;
      runEnd = col;
    }
    if (runStart >= 0) frames.push({ startRow: 0, endRow: lastRow, startCol: runStart, endCol: runEnd });
    return { frames, sparse: false };
  }

  if (options.selectedRange) return { frames: [options.selectedRange], sparse: false };
  return { frames: [], sparse: false };
}

export function dataGridFrameContainsCell(frames: readonly CellSelectionRange[], rowIndex: number, colIndex: number): boolean {
  return dataGridFrameAtCell(frames, rowIndex, colIndex) !== null;
}

export function dataGridFrameAtCell(frames: readonly CellSelectionRange[], rowIndex: number, colIndex: number): CellSelectionRange | null {
  for (const frame of frames) {
    if (rowIndex >= frame.startRow && rowIndex <= frame.endRow && colIndex >= frame.startCol && colIndex <= frame.endCol) return frame;
  }
  return null;
}

export function dataGridFrameIsMultiCell(frame: CellSelectionRange): boolean {
  return frame.startRow !== frame.endRow || frame.startCol !== frame.endCol;
}

/** Row number "covered by selection" indicator: a row is covered if it falls in any frame */
export function dataGridFrameCoversRow(frames: readonly CellSelectionRange[], rowIndex: number): boolean {
  for (const frame of frames) {
    if (rowIndex >= frame.startRow && rowIndex <= frame.endRow) return true;
  }
  return false;
}

/** Navicat-style selection shape: a single cell gets a thin border (single),
 * a multi-cell range gets a solid fill + inverted text (range); null when outside the selection. */
export function dataGridSelectionFrameKindAtCell(frames: readonly CellSelectionRange[], rowIndex: number, colIndex: number): "single" | "range" | null {
  const frame = dataGridFrameAtCell(frames, rowIndex, colIndex);
  if (!frame) return null;
  return dataGridFrameIsMultiCell(frame) ? "range" : "single";
}

/**
 * Whether to draw one outline instead of per-cell borders. Computed once on the drag-select hot path so visible cells don't each look up the frame kind.
 * False for sparse (no frames) and for a single 1×1 cell.
 */
export function dataGridSelectionUsesOuterFrame(frames: readonly CellSelectionRange[]): boolean {
  for (const frame of frames) {
    if (dataGridFrameIsMultiCell(frame)) return true;
  }
  return false;
}

export interface DataGridSelectionEdgeFlags {
  top: boolean;
  right: boolean;
  bottom: boolean;
  left: boolean;
}

/** bitmask: top=1, right=2, bottom=4, left=8. Returns 0 when not on the outline. */
export type DataGridSelectionEdgeMask = number;

export function dataGridSelectionEdgeMaskFromFlags(flags: DataGridSelectionEdgeFlags): DataGridSelectionEdgeMask {
  return (flags.top ? 1 : 0) | (flags.right ? 2 : 0) | (flags.bottom ? 4 : 0) | (flags.left ? 8 : 0);
}

function edgeFlagsForFrame(frame: CellSelectionRange, rowIndex: number, colIndex: number): DataGridSelectionEdgeFlags | null {
  if (rowIndex < frame.startRow || rowIndex > frame.endRow || colIndex < frame.startCol || colIndex > frame.endCol) return null;
  return {
    top: rowIndex === frame.startRow,
    right: colIndex === frame.endCol,
    bottom: rowIndex === frame.endRow,
    left: colIndex === frame.startCol,
  };
}

/** Sides of the cell on the selection outline: a side is an outline edge when the neighbouring cell is in no frame.
 * Returns null when the cell is in no frame. A single frame (drag select) uses bounds comparison to avoid four neighbour probes. */
export function dataGridSelectionEdgeFlags(frames: readonly CellSelectionRange[], rowIndex: number, colIndex: number): DataGridSelectionEdgeFlags | null {
  if (frames.length === 0) return null;
  if (frames.length === 1) return edgeFlagsForFrame(frames[0]!, rowIndex, colIndex);
  if (!dataGridFrameContainsCell(frames, rowIndex, colIndex)) return null;
  return {
    top: !dataGridFrameContainsCell(frames, rowIndex - 1, colIndex),
    right: !dataGridFrameContainsCell(frames, rowIndex, colIndex + 1),
    bottom: !dataGridFrameContainsCell(frames, rowIndex + 1, colIndex),
    left: !dataGridFrameContainsCell(frames, rowIndex, colIndex - 1),
  };
}

/** For the DOM: returns the outline edge bitmask (0 = not on the outline, or no outline needed). Only edge cells of multi-cell frames are non-zero. */
export function dataGridSelectionEdgeMask(frames: readonly CellSelectionRange[], rowIndex: number, colIndex: number): DataGridSelectionEdgeMask {
  if (frames.length === 0) return 0;
  if (frames.length === 1) {
    const frame = frames[0]!;
    if (!dataGridFrameIsMultiCell(frame)) return 0;
    const flags = edgeFlagsForFrame(frame, rowIndex, colIndex);
    return flags ? dataGridSelectionEdgeMaskFromFlags(flags) : 0;
  }
  const frame = dataGridFrameAtCell(frames, rowIndex, colIndex);
  if (!frame || !dataGridFrameIsMultiCell(frame)) return 0;
  return dataGridSelectionEdgeMaskFromFlags({
    top: !dataGridFrameContainsCell(frames, rowIndex - 1, colIndex),
    right: !dataGridFrameContainsCell(frames, rowIndex, colIndex + 1),
    bottom: !dataGridFrameContainsCell(frames, rowIndex + 1, colIndex),
    left: !dataGridFrameContainsCell(frames, rowIndex, colIndex - 1),
  });
}
