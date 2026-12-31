import { gridCellDisplayValue, type CellValue } from "@/lib/dataGrid/cellValue";
import { BOOLEAN_CHECKBOX_SIZE, isBooleanCellValue, normalizeBooleanCellValue } from "@/lib/dataGrid/dataGridBooleanColumn";
import { resolveDataGridCellTextRole } from "@/lib/dataGrid/dataGridCellTextVisual";
import type { DataGridTypeVisualKind } from "@/lib/dataGrid/dataGridColumnType";
import { dataGridFrameCoversRow, dataGridFrameIsMultiCell, dataGridSelectionFrameKindAtCell, dataGridSelectionUsesOuterFrame } from "@/lib/dataGrid/dataGridSelectionFrames";
import type { CellSelectionRange } from "@/lib/dataGrid/gridSelection";
import type { RowStatus } from "@/lib/dataGrid/gridRowStatus";
import { DATA_GRID_DARK_SEARCH_COLORS, dataGridTypeForeground, resolveDataGridPaintTheme, type DataGridPaintTheme } from "@/lib/dataGrid/dataGridPaintTheme";
import type { CrosshairTarget } from "@/lib/dataGrid/crosshairHighlight";
import { resolveDataGridRowNumberLabel } from "@/lib/dataGrid/dataGridRowNumber";
import type { Platform } from "@/lib/backend/platform";

export const CANVAS_DATA_GRID_ROW_HEIGHT = 26;
export const MAX_CANVAS_DATA_GRID_PIXEL_RATIO = 4;
/**
 * Cross-browser maximum element scroll height to prevent browser layout clamping.
 * Blink and WebKit clamp element layout dimensions to LayoutUnit::max() (33,554,432px = 2^25),
 * while Gecko/Firefox clamps around 17,895,697px (~2^24). Keeping the DOM container
 * height within 16,000,000px guarantees safe, uninterrupted virtual scrolling across all browsers.
 */
export const MAX_CANVAS_DATA_GRID_SCROLL_HEIGHT = 16_000_000;

export function canvasDataGridContentHeight(rowCount: number, rowHeight = CANVAS_DATA_GRID_ROW_HEIGHT, maxScrollHeight = MAX_CANVAS_DATA_GRID_SCROLL_HEIGHT): number {
  const virtualHeight = Math.max(1, rowCount * rowHeight);
  return Math.min(virtualHeight, maxScrollHeight);
}

export function canvasDataGridVirtualScrollTop(options: { scrollTop: number; rowCount: number; rowHeight?: number; viewportHeight: number; maxScrollHeight?: number }): number {
  const rowHeight = options.rowHeight ?? CANVAS_DATA_GRID_ROW_HEIGHT;
  const maxScrollHeight = options.maxScrollHeight ?? MAX_CANVAS_DATA_GRID_SCROLL_HEIGHT;
  const virtualHeight = Math.max(1, options.rowCount * rowHeight);
  const domHeight = Math.min(virtualHeight, maxScrollHeight);
  const maxDomScrollTop = Math.max(0, domHeight - options.viewportHeight);
  const maxVirtualScrollTop = Math.max(0, virtualHeight - options.viewportHeight);

  if (maxDomScrollTop <= 0 || maxVirtualScrollTop <= 0) return 0;
  if (virtualHeight <= maxScrollHeight) return Math.min(maxDomScrollTop, Math.max(0, options.scrollTop));

  const ratio = Math.min(1, Math.max(0, options.scrollTop / maxDomScrollTop));
  return ratio * maxVirtualScrollTop;
}

export function canvasDataGridDomScrollTop(options: { virtualScrollTop: number; rowCount: number; rowHeight?: number; viewportHeight: number; maxScrollHeight?: number }): number {
  const rowHeight = options.rowHeight ?? CANVAS_DATA_GRID_ROW_HEIGHT;
  const maxScrollHeight = options.maxScrollHeight ?? MAX_CANVAS_DATA_GRID_SCROLL_HEIGHT;
  const virtualHeight = Math.max(1, options.rowCount * rowHeight);
  const domHeight = Math.min(virtualHeight, maxScrollHeight);
  const maxDomScrollTop = Math.max(0, domHeight - options.viewportHeight);
  const maxVirtualScrollTop = Math.max(0, virtualHeight - options.viewportHeight);

  if (maxDomScrollTop <= 0 || maxVirtualScrollTop <= 0) return 0;
  if (virtualHeight <= maxScrollHeight) return Math.min(maxVirtualScrollTop, Math.max(0, options.virtualScrollTop));

  const ratio = Math.min(1, Math.max(0, options.virtualScrollTop / maxVirtualScrollTop));
  return ratio * maxDomScrollTop;
}

export function resolveCanvasDataGridPixelRatio(options: { devicePixelRatio: number; uiScale: number; platform: Platform }): number {
  // Keep the main branch's zoom-inclusive DPR on every supported WebView.
  return Math.min(MAX_CANVAS_DATA_GRID_PIXEL_RATIO, Math.max(1, options.devicePixelRatio));
}

export interface CanvasDevicePixelSize {
  cssWidth: number;
  cssHeight: number;
  pixelWidth: number;
  pixelHeight: number;
}

export interface CanvasDataGridRow {
  id: number;
  displayIndex: number;
  data: CellValue[];
  isNew: boolean;
  isDraft?: boolean;
  isDeleted: boolean;
  isDirtyCol: boolean[];
  status: RowStatus;
  sourceIndex?: number;
}

export interface CanvasHoverCell {
  rowIndex: number;
  visibleColIdx: number;
}

export interface CanvasEditingCell {
  rowId: number;
  col: number;
}

export interface CanvasRightAlignedActionCell extends CanvasHoverCell {
  reservedWidth: number;
}

/** Numeric key for search matches: column headers use displayRow -1. Unlike string-concatenated keys,
 * building matchSet on each keystroke and querying visible cells every frame allocate no strings.
 * ponytail: max 65536 columns, far more than any grid has */
export function dataGridSearchMatchKey(displayRow: number, col: number): number {
  return (displayRow + 1) * 65536 + col;
}

export interface CanvasSearchMatch {
  kind: "cell" | "column";
  displayRow: number;
  col: number;
}

export interface DrawCanvasDataGridOptions {
  canvas: HTMLCanvasElement;
  scroller: HTMLElement;
  width: number;
  height: number;
  virtualScrollTop?: number;
  pixelRatio?: number;
  devicePixelSize?: CanvasDevicePixelSize | null;
  isDark: boolean;
  styleKey?: string;
  rowCount: number;
  rowHeight?: number;
  rowAt: (rowIndex: number) => CanvasDataGridRow | undefined;
  renderedColumnWidths: number[];
  renderedColumnOffsets?: number[];
  columnPreviewOffsets?: readonly number[];
  columnPreviewSourceVisibleIndex?: number | null;
  visibleColumnIndexes: number[];
  rowNumberWidth: number;
  hoverCell: CanvasHoverCell | null;
  isScrolling: boolean;
  editingCell: CanvasEditingCell | null;
  searchMatchKeys: Pick<ReadonlySet<number>, "size" | "has">;
  currentSearchMatch: CanvasSearchMatch | null;
  duplicateHighlightKeys?: ReadonlySet<number>;
  nullHighlightKeys?: ReadonlySet<number>;
  /** Actual column index → resolved CSS fill for structural (primary key / NOT NULL) column colors (see dataGridColumnColor.ts). */
  columnColorFills?: ReadonlyMap<number, string>;
  formatCell: (value: CellValue, columnIndex: number, row: CanvasDataGridRow) => string;
  isNullValue?: (value: CellValue) => boolean;
  columnIsBoolean?: (columnIndex: number) => boolean;
  newRowCellPlaceholder?: (row: CanvasDataGridRow, columnIndex: number) => string | null;
  isRowActive: (rowIndex: number) => boolean;
  rowCellsUseSelectionVisual: (rowId: number) => boolean;
  cellIsSelected: (rowIndex: number, visibleColIdx: number) => boolean;
  /** Contiguous selection rectangles (displayRow/visibleCol coordinates), for Navicat-style shapes:
   * multi-cell ranges get a light fill + thin outline with no inner strokes; 1×1 gets a thin border; discrete picks pass an empty array to fall back to per-cell strokes */
  selectionFrames?: readonly CellSelectionRange[];
  /** Ctrl/Cmd+A whole-table selection: highlight only data cells, not the row-number column (copy excludes row numbers) */
  selectingAll?: boolean;
  cellCanHover: (row: CanvasDataGridRow, actualColIdx: number) => boolean;
  infiniteScrollEnabled: boolean;
  pageOffset: number;
  frozenColumnCount?: number;
  columnAligns?: readonly ("left" | "right")[];
  columnTypeVisualKinds?: readonly DataGridTypeVisualKind[];
  colorizeDataTypes?: boolean;
  /** Row/column crosshair target (passed through; null means off or no focus). Only paints rows/columns inside the current viewport */
  crosshair?: CrosshairTarget | null;
  crosshairRowBg?: string;
  crosshairColBg?: string;
  rightAlignedActionCell?: CanvasRightAlignedActionCell | null;
  booleanDisplayMode?: "checkbox" | "dropdown";
  flatteningMultiLineEnabled: boolean;
  showWhitespace?: boolean;
  stripedRows?: boolean;
  zebraStriping?: boolean;
  zebraRowBg?: string;
  /** Row-number source: `view` = position in the current view (default, same as before filtering), `source` = original row number before filtering */
  rowNumberMode?: "view" | "source";
}

type NumericCanvasContext = CanvasRenderingContext2D & {
  fontVariantNumeric?: string;
};

interface CanvasRenderState {
  cacheKey: string;
  normalFont: string;
  tabularFont: string;
  semiboldFont: string;
  italicFont: string;
  baselineOffsets: ReadonlyMap<string, number | null>;
  theme: DataGridPaintTheme;
  searchFill: string;
  currentSearchFill: string;
  currentSearchBorder: string;
  duplicateHighlightFill: string;
  nullHighlightFill: string;
}

export interface CanvasBackingStoreMetrics {
  pixelWidth: number;
  pixelHeight: number;
  scaleX: number;
  scaleY: number;
  measured: boolean;
}

export function resolveCanvasBackingStoreMetrics(options: { width: number; height: number; pixelRatio: number; devicePixelSize?: CanvasDevicePixelSize | null }): CanvasBackingStoreMetrics {
  const width = Math.max(1, options.width);
  const height = Math.max(1, options.height);
  const fallbackRatio = Math.min(MAX_CANVAS_DATA_GRID_PIXEL_RATIO, Math.max(1, options.pixelRatio));
  const measured = options.devicePixelSize;
  const measurementMatches = !!measured && Math.abs(measured.cssWidth - width) <= 0.5 && Math.abs(measured.cssHeight - height) <= 0.5 && measured.pixelWidth > 0 && measured.pixelHeight > 0;
  // Match the nearest physical pixel. WebKitGTK can report 120% as
  // 1.2000000476837158; ceil would turn an exact 960px surface into 961px
  // and introduce another bitmap resampling step.
  const fallbackPixelWidth = Math.max(1, Math.round(width * fallbackRatio));
  const fallbackPixelHeight = Math.max(1, Math.round(height * fallbackRatio));
  const maxPixelWidth = Math.max(1, Math.ceil(width * MAX_CANVAS_DATA_GRID_PIXEL_RATIO));
  const maxPixelHeight = Math.max(1, Math.ceil(height * MAX_CANVAS_DATA_GRID_PIXEL_RATIO));
  const pixelWidth = measurementMatches ? Math.min(measured.pixelWidth, maxPixelWidth) : fallbackPixelWidth;
  const pixelHeight = measurementMatches ? Math.min(measured.pixelHeight, maxPixelHeight) : fallbackPixelHeight;
  return {
    pixelWidth,
    pixelHeight,
    scaleX: pixelWidth / width,
    scaleY: pixelHeight / height,
    measured: measurementMatches,
  };
}

export function resolveCanvasDataGridRowBase(
  theme: Pick<DataGridPaintTheme, "rowDeleted" | "rowNew" | "rowMuted" | "background">,
  item: Pick<CanvasDataGridRow, "isDeleted" | "isNew" | "isDraft" | "displayIndex">,
  options: { isActive: boolean; stripedRows?: boolean; zebraStriping?: boolean; zebraRowBg?: string },
): string {
  const { isActive } = options;
  const stripedRows = options.stripedRows ?? options.zebraStriping ?? true;
  const stripedRowBg = options.zebraRowBg?.trim() || theme.rowMuted;
  if (item.isDeleted) return theme.rowDeleted;
  // The pending-insert row background wins over the active-row background (#11634): the cursor is always on the new row (editing starts right after adding),
  // so if the active-row background covered it, "this row isn't saved yet" would be invisible exactly then.
  if (item.isNew) return theme.rowNew;
  if (item.isDraft && !isActive) return theme.rowMuted;
  if (stripedRows && item.displayIndex % 2 === 1 && !isActive) return stripedRowBg;
  return theme.background;
}

export function resolveCanvasDataGridRowFill(theme: Pick<DataGridPaintTheme, "cellActive" | "cellSelected">, rowBase: string, options: { isActive: boolean; isDeleted: boolean; isSelected: boolean; isNew?: boolean }): string {
  if (options.isSelected) return theme.cellSelected;
  // Same as above: pending-insert rows keep their own background; the active-row highlight doesn't cover it
  if (options.isNew) return rowBase;
  if (options.isActive && !options.isDeleted) return theme.cellActive;
  return rowBase;
}

const canvasRenderStateCache = new WeakMap<HTMLCanvasElement, CanvasRenderState>();

function setCanvasNumericVariant(ctx: CanvasRenderingContext2D, value: "normal" | "tabular-nums") {
  const numericCtx = ctx as NumericCanvasContext;
  if ("fontVariantNumeric" in numericCtx) numericCtx.fontVariantNumeric = value;
}

function canvasTabularFontFamily(fontFamily: string): string {
  return fontFamily.replace(/"Geist Variable"/g, '"Geist Variable Tabular"');
}

const FIT_CANVAS_TEXT_CACHE_MAX = 10000;
const fitCanvasTextCache = new Map<string, string>();

export function clearFitCanvasTextCache(): void {
  fitCanvasTextCache.clear();
}

export function fitCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, align: "left" | "right" = "left"): string {
  if (maxWidth <= 0) return "";
  const font = ctx.font;
  const cacheKey = `${font}|${text}|${maxWidth}|${align}`;
  const cached = fitCanvasTextCache.get(cacheKey);
  if (cached !== undefined) return cached;
  if (ctx.measureText(text).width <= maxWidth) {
    if (fitCanvasTextCache.size >= FIT_CANVAS_TEXT_CACHE_MAX) fitCanvasTextCache.clear();
    fitCanvasTextCache.set(cacheKey, text);
    return text;
  }
  const ellipsis = "...";
  const ellipsisWidth = ctx.measureText(ellipsis).width;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = align === "right" ? text.slice(text.length - mid) : text.slice(0, mid);
    if (ctx.measureText(candidate).width + ellipsisWidth <= maxWidth) low = mid;
    else high = mid - 1;
  }
  const result = align === "right" ? ellipsis + text.slice(text.length - low) : text.slice(0, low) + ellipsis;
  if (fitCanvasTextCache.size >= FIT_CANVAS_TEXT_CACHE_MAX) fitCanvasTextCache.clear();
  fitCanvasTextCache.set(cacheKey, result);
  return result;
}

export function canvasDataGridActionReservedWidth(canQuickDownload: boolean, canNavigateForeignKey = false, showCellDetail = true, canOpenExternalUrl = false): number {
  const overlayWidth = canvasDataGridActionOverlayWidth(canQuickDownload, canNavigateForeignKey, showCellDetail, canOpenExternalUrl);
  return overlayWidth > 0 ? overlayWidth + 6 : 0;
}

/** Hover button group width: 20px per enabled button + 2px gap. */
export function canvasDataGridActionOverlayWidth(canQuickDownload: boolean, canNavigateForeignKey = false, showCellDetail = true, canOpenExternalUrl = false): number {
  return (showCellDetail ? 22 : 0) + (canQuickDownload ? 22 : 0) + (canNavigateForeignKey ? 22 : 0) + (canOpenExternalUrl ? 22 : 0);
}

export function resolveCanvasCellTextLayout(options: { drawX: number; colWidth: number; dpr: number; isRightAlign: boolean; reservedWidth?: number }): { textAnchorX: number; maxWidth: number } {
  const reservedWidth = options.isRightAlign ? Math.max(0, options.reservedWidth ?? 0) : 0;
  return {
    textAnchorX: alignCanvasPixel(options.isRightAlign ? options.drawX + options.colWidth - 12 - reservedWidth : options.drawX + 12, options.dpr),
    maxWidth: Math.max(0, options.colWidth - 24 - reservedWidth),
  };
}

function canvasFont(style: { family: string; sizePx: number; style?: string; weight?: string | number; lineHeight?: string }): string {
  const fontStyle = style.style && style.style !== "normal" ? `${style.style} ` : "";
  const fontWeight = style.weight && style.weight !== "400" && style.weight !== "normal" ? `${style.weight} ` : "";
  const lineHeight = style.lineHeight && style.lineHeight !== "normal" ? `/${style.lineHeight}` : "";
  return `${fontStyle}${fontWeight}${style.sizePx}px${lineHeight} ${style.family}`;
}

function columnOffsets(widths: number[]): number[] {
  const offsets = Array.from({ length: widths.length + 1 }, () => 0);
  offsets[0] = 0;
  for (let index = 0; index < widths.length; index++) {
    offsets[index + 1] = offsets[index] + (widths[index] ?? 0);
  }
  return offsets;
}

function firstVisibleColumn(offsets: number[], contentStart: number): number {
  let low = 0;
  let high = Math.max(0, offsets.length - 2);
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if ((offsets[mid + 1] ?? 0) < contentStart) low = mid + 1;
    else high = mid;
  }
  return low;
}

function alignCanvasPixel(value: number, dpr: number): number {
  return Math.round(value * dpr) / dpr;
}

export function drawBooleanCheckbox(ctx: CanvasRenderingContext2D, options: { drawX: number; y: number; rowHeight?: number; colWidth: number; scaleX: number; scaleY: number; theme: DataGridPaintTheme; checked: boolean }): void {
  const { drawX, y, rowHeight = CANVAS_DATA_GRID_ROW_HEIGHT, colWidth, scaleX, scaleY, theme, checked } = options;
  const size = BOOLEAN_CHECKBOX_SIZE;
  const boxX = alignCanvasPixel(drawX + (colWidth - size) / 2, scaleX);
  const boxY = alignCanvasPixel(y + (rowHeight - size) / 2, scaleY);
  ctx.lineWidth = 1;
  ctx.fillStyle = theme.background;
  ctx.fillRect(boxX, boxY, size, size);
  if (checked) {
    ctx.strokeStyle = theme.foreground;
    ctx.strokeRect(boxX + 0.5, boxY + 0.5, size - 1, size - 1);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(boxX + 3, boxY + size / 2);
    ctx.lineTo(boxX + size / 2 - 0.5, boxY + size - 3.5);
    ctx.lineTo(boxX + size - 2.5, boxY + 3);
    ctx.stroke();
    ctx.lineWidth = 1;
  } else {
    ctx.strokeStyle = theme.mutedForeground;
    ctx.strokeRect(boxX + 0.5, boxY + 0.5, size - 1, size - 1);
  }
}

function crispCanvasLine(value: number, dpr: number): number {
  return alignCanvasPixel(value, dpr) + 0.5 / dpr;
}

// Snapping the middle anchor does not snap the glyph baseline: WebKit's font
// metrics can place that baseline between device pixels even at DPR 1. Measure
// the conversion once per font, then snap the alphabetic baseline when painting.
function canvasBaselineOffset(ctx: CanvasRenderingContext2D, font: string): number | null {
  ctx.font = font;
  ctx.textBaseline = "alphabetic";
  const alphabeticAscent = ctx.measureText("Mg").actualBoundingBoxAscent;
  ctx.textBaseline = "middle";
  const middleAscent = ctx.measureText("Mg").actualBoundingBoxAscent;
  return Number.isFinite(alphabeticAscent) && Number.isFinite(middleAscent) ? alphabeticAscent - middleAscent : null;
}

function fillCanvasText(ctx: CanvasRenderingContext2D, text: string, x: number, centerY: number, scaleY: number, baselineOffsets: ReadonlyMap<string, number | null>) {
  const offset = baselineOffsets.get(ctx.font) ?? null;
  ctx.textBaseline = offset === null ? "middle" : "alphabetic";
  ctx.fillText(text, x, alignCanvasPixel(centerY + (offset ?? 0), scaleY));
}

function resolveCanvasRenderState(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, isDark: boolean, styleKey?: string): CanvasRenderState {
  const canvasStyle = getComputedStyle(canvas);
  const cacheKey = `${styleKey ?? "default"}:${isDark ? "dark" : "light"}:${canvasStyle.fontFamily}:${canvasStyle.fontSize}`;
  const cached = canvasRenderStateCache.get(canvas);
  if (cached?.cacheKey === cacheKey) return cached;

  const fontFamily = canvasStyle.fontFamily || `"Geist Variable Tabular", "Geist Variable", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`;
  const fontSize = Number.parseFloat(canvasStyle.fontSize) || 13;
  const lineHeight = canvasStyle.lineHeight;
  const normalFont = canvasFont({
    family: fontFamily,
    sizePx: fontSize,
    weight: canvasStyle.fontWeight,
    lineHeight,
  });
  const tabularFont = canvasFont({
    family: canvasTabularFontFamily(fontFamily),
    sizePx: fontSize,
    weight: canvasStyle.fontWeight,
    lineHeight,
  });
  const semiboldFont = canvasFont({ family: fontFamily, sizePx: fontSize, weight: 600, lineHeight });
  const italicFont = canvasFont({
    family: fontFamily,
    sizePx: fontSize,
    style: "italic",
    weight: canvasStyle.fontWeight,
    lineHeight,
  });
  const baselineOffsets = new Map<string, number | null>();
  for (const font of [normalFont, tabularFont, semiboldFont, italicFont]) {
    const offset = canvasBaselineOffset(ctx, font);
    // Canvas normalizes accepted font shorthands; use the getter's value as the
    // key so line-height/weight serialization differences do not miss the cache.
    baselineOffsets.set(ctx.font, offset);
  }
  const theme = resolveDataGridPaintTheme({
    getVar: (name) => canvasStyle.getPropertyValue(name),
    isDark,
  });
  const state = {
    cacheKey,
    normalFont,
    tabularFont,
    semiboldFont,
    italicFont,
    baselineOffsets,
    theme,
    searchFill: isDark ? DATA_GRID_DARK_SEARCH_COLORS.match : theme.cellSearch,
    currentSearchFill: isDark ? DATA_GRID_DARK_SEARCH_COLORS.current : theme.cellCurrentSearch,
    currentSearchBorder: isDark ? DATA_GRID_DARK_SEARCH_COLORS.currentBorder : theme.cellCurrentSearchBorder,
    duplicateHighlightFill: isDark ? "rgba(245, 158, 11, 0.25)" : "rgb(254, 237, 204)",
    nullHighlightFill: isDark ? "rgba(14, 165, 233, 0.25)" : "rgb(224, 242, 254)",
  };
  canvasRenderStateCache.set(canvas, state);
  return state;
}

export function drawCanvasDataGrid(options: DrawCanvasDataGridOptions): boolean {
  const {
    canvas,
    scroller,
    width,
    height,
    isDark,
    styleKey,
    rowCount,
    rowHeight = CANVAS_DATA_GRID_ROW_HEIGHT,
    rowAt,
    renderedColumnWidths,
    renderedColumnOffsets,
    columnPreviewOffsets = [],
    columnPreviewSourceVisibleIndex,
    visibleColumnIndexes,
    rowNumberWidth,
    hoverCell,
    isScrolling,
    editingCell,
    searchMatchKeys,
    currentSearchMatch,
    duplicateHighlightKeys,
    nullHighlightKeys,
    columnColorFills,
    formatCell,
    isNullValue,
    newRowCellPlaceholder,
    isRowActive,
    rowCellsUseSelectionVisual,
    cellIsSelected,
    selectionFrames = [],
    selectingAll = false,
    cellCanHover,
    infiniteScrollEnabled,
    pageOffset,
    frozenColumnCount = 0,
    columnAligns,
    columnTypeVisualKinds,
    colorizeDataTypes = false,
    crosshair,
    crosshairRowBg: rawCrosshairRowBg,
    crosshairColBg: rawCrosshairColBg,
    rightAlignedActionCell,
    columnIsBoolean,
    booleanDisplayMode = "dropdown",
    flatteningMultiLineEnabled,
    showWhitespace = false,
    stripedRows: rawStripedRows,
    zebraStriping,
    zebraRowBg,
    rowNumberMode = "view",
  } = options;
  const stripedRows = rawStripedRows ?? zebraStriping ?? true;
  // Selection hot path: decided once per paint. The common cases (single rectangle / multiple columns all multi-cell) skip the per-cell kind lookup
  const paintSelectionOuterFrame = dataGridSelectionUsesOuterFrame(selectionFrames);
  const suppressAllSelectedCellBorders = selectionFrames.length > 0 && selectionFrames.every(dataGridFrameIsMultiCell);
  const selectionRowCoverage = selectionFrames.length > 0;
  const fallbackRatio = Math.max(1, options.pixelRatio ?? window.devicePixelRatio ?? 1);
  const { pixelWidth, pixelHeight, scaleX, scaleY } = resolveCanvasBackingStoreMetrics({
    width,
    height,
    pixelRatio: fallbackRatio,
    devicePixelSize: options.devicePixelSize,
  });
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const canvasWidth = `${width}px`;
  const canvasHeight = `${height}px`;
  if (canvas.style.width !== canvasWidth) canvas.style.width = canvasWidth;
  if (canvas.style.height !== canvasHeight) canvas.style.height = canvasHeight;

  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, width, height);

  const { normalFont, tabularFont, semiboldFont, italicFont, baselineOffsets, theme, searchFill, currentSearchFill, currentSearchBorder, duplicateHighlightFill, nullHighlightFill } = resolveCanvasRenderState(canvas, ctx, isDark, styleKey);
  const crosshairRowBg = rawCrosshairRowBg?.trim() || theme.cellCrosshairRow;
  const crosshairColBg = rawCrosshairColBg?.trim() || theme.cellCrosshairCol;

  const scrollTop = options.virtualScrollTop ?? scroller.scrollTop;
  const scrollLeft = scroller.scrollLeft;
  const firstRow = Math.max(0, Math.floor(scrollTop / rowHeight));
  const lastRow = Math.min(rowCount - 1, Math.ceil((scrollTop + height) / rowHeight));

  ctx.fillStyle = theme.background;
  ctx.fillRect(0, 0, width, height);
  ctx.font = normalFont;
  ctx.textBaseline = "middle";

  const offsets = renderedColumnOffsets ?? columnOffsets(renderedColumnWidths);
  let maxPreviewRightShift = 0;
  let maxPreviewLeftShift = 0;
  for (const offset of columnPreviewOffsets) {
    if (offset > maxPreviewRightShift) maxPreviewRightShift = offset;
    else if (-offset > maxPreviewLeftShift) maxPreviewLeftShift = -offset;
  }
  const contentStart = Math.max(0, scrollLeft - rowNumberWidth);
  const firstCol = firstVisibleColumn(offsets, Math.max(0, contentStart - maxPreviewRightShift));
  const columnOffset = offsets[firstCol] ?? 0;
  const paintSearchMatches = !isScrolling && searchMatchKeys.size > 0;
  const paintDuplicateHighlights = !isScrolling && duplicateHighlightKeys !== undefined && duplicateHighlightKeys.size > 0;
  const paintNullHighlights = !isScrolling && nullHighlightKeys !== undefined && nullHighlightKeys.size > 0;
  // Column colors are a stable background, so unlike the per-cell highlights they stay painted while scrolling.
  const paintColumnColors = columnColorFills !== undefined && columnColorFills.size > 0;
  const rowNumberBorderX = crispCanvasLine(rowNumberWidth - 1, scaleX);
  const rowNumberTextX = alignCanvasPixel(Math.max(0, rowNumberWidth - 1) / 2, scaleX);
  const rowTextOffsetY = alignCanvasPixel(rowHeight / 2, scaleY);

  for (let rowIndex = firstRow; rowIndex <= lastRow; rowIndex++) {
    const item = rowAt(rowIndex);
    if (!item) continue;
    const y = rowIndex * rowHeight - scrollTop;
    const rowIsActive = isRowActive(item.displayIndex);
    const rowSelectionVisual = rowCellsUseSelectionVisual(item.id);

    const rowBase = resolveCanvasDataGridRowBase(theme, item, {
      isActive: rowIsActive,
      stripedRows,
      zebraStriping,
      zebraRowBg,
    });
    const rowFill = resolveCanvasDataGridRowFill(theme, rowBase, {
      isActive: rowIsActive,
      isDeleted: item.isDeleted,
      isSelected: rowSelectionVisual,
      isNew: item.isNew,
    });
    const rowBorderY = crispCanvasLine(y + rowHeight - 1, scaleY);
    ctx.globalAlpha = item.isDeleted ? 0.7 : 1;
    ctx.fillStyle = rowFill;
    ctx.fillRect(0, y, width, rowHeight);

    // Crosshair row highlight: above the base row colour but below whole-row selection (rowSelectionVisual),
    // and below the dirty/search/selected fills drawn later by drawCell
    if (crosshair?.rowCrosshair && item.displayIndex === crosshair.rowIndex && !rowSelectionVisual && !item.isDeleted) {
      ctx.fillStyle = crosshairRowBg;
      ctx.fillRect(rowNumberWidth, y, width - rowNumberWidth, rowHeight);
    }

    // Selection coverage indicator (Navicat style): highlight the row number faintly when the row is inside the selection;
    // lower priority than row selection/state colour/active row, matching the DOM cascade order
    const rowInSelection = !selectingAll && !rowSelectionVisual && selectionRowCoverage && dataGridFrameCoversRow(selectionFrames, item.displayIndex);
    const rowNumberFill = rowSelectionVisual
      ? theme.rowNumberSelected
      : item.status === "draft"
        ? theme.rowNumberDefault
        : item.status === "new"
          ? theme.rowNumberNew
          : item.status === "edited"
            ? theme.rowNumberEdited
            : item.status === "deleted"
              ? theme.rowNumberDeleted
              : rowIsActive
                ? theme.rowNumberActive
                : rowInSelection
                  ? theme.cellSelected
                  : item.isNew && item.status === "clean"
                    ? rowBase
                    : theme.rowNumberDefault;
    ctx.fillStyle = rowNumberFill;
    ctx.fillRect(0, y, rowNumberWidth, rowHeight);
    // Matches the DOM .data-grid-row-number--selected: 3px blue bar left of selected row numbers
    if (rowSelectionVisual) {
      ctx.fillStyle = theme.cellSelectedBorder;
      ctx.fillRect(0, y, 3, rowHeight);
    }
    ctx.strokeStyle = theme.border;
    ctx.beginPath();
    ctx.moveTo(rowNumberBorderX, y);
    ctx.lineTo(rowNumberBorderX, y + rowHeight);
    ctx.stroke();

    // Matches the DOM: selected row-number text uses the foreground colour
    const rowNumberText = item.status === "new" ? theme.rowNumberTextNew : item.status === "edited" ? theme.rowNumberTextEdited : item.status === "deleted" ? theme.rowNumberTextDeleted : rowSelectionVisual ? theme.foreground : theme.rowNumberTextClean;
    ctx.fillStyle = rowNumberText;
    ctx.font = item.status === "new" || item.status === "edited" || item.status === "draft" ? semiboldFont : normalFont;
    ctx.textAlign = "center";
    const textY = alignCanvasPixel(y + rowTextOffsetY, scaleY);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, y, rowNumberWidth, rowHeight);
    ctx.clip();
    fillCanvasText(
      ctx,
      item.isNew && item.status === "clean"
        ? "*"
        : resolveDataGridRowNumberLabel({
            displayIndex: item.displayIndex,
            sourceIndex: item.sourceIndex,
            isDraft: item.isDraft,
            sourceRowNumbers: rowNumberMode === "source",
            pageOffset: infiniteScrollEnabled ? 0 : pageOffset,
          }),
      rowNumberTextX,
      textY,
      scaleY,
      baselineOffsets,
    );
    ctx.restore();
    ctx.font = normalFont;

    ctx.strokeStyle = theme.border;
    ctx.beginPath();
    ctx.moveTo(0, rowBorderY);
    ctx.lineTo(width, rowBorderY);
    ctx.stroke();
    const drawCell = (visibleColIdx: number, baseX: number) => {
      const colWidth = renderedColumnWidths[visibleColIdx] ?? 0;
      const actualColIdx = visibleColumnIndexes[visibleColIdx];
      if (actualColIdx === undefined) return;
      const drawX = baseX + (columnPreviewOffsets[visibleColIdx] ?? 0);
      if (drawX + colWidth < rowNumberWidth || drawX >= width) return;

      const selectedCell = cellIsSelected(item.displayIndex, visibleColIdx);
      const isDirtyCell = item.isDirtyCol[actualColIdx];
      const selectedFillVisual = rowSelectionVisual || selectedCell;
      // Navicat style: no inner strokes inside multi-cell ranges (outline drawn at the end); single cells / Ctrl picks keep a thin border
      const selectedBorderVisual = !selectedCell ? false : suppressAllSelectedCellBorders ? false : paintSelectionOuterFrame ? dataGridSelectionFrameKindAtCell(selectionFrames, item.displayIndex, visibleColIdx) !== "range" : true;
      const isSearchMatch = paintSearchMatches && searchMatchKeys.has(dataGridSearchMatchKey(item.displayIndex, actualColIdx));
      const isCurrentSearchMatch = paintSearchMatches && currentSearchMatch?.displayRow === item.displayIndex && currentSearchMatch.col === actualColIdx;
      const isDuplicateHighlight = paintDuplicateHighlights && duplicateHighlightKeys.has(dataGridSearchMatchKey(item.displayIndex, actualColIdx));
      const isNullHighlight = !isDuplicateHighlight && paintNullHighlights && nullHighlightKeys.has(dataGridSearchMatchKey(item.displayIndex, actualColIdx));
      const clippedX = Math.max(drawX, rowNumberWidth);
      const cellPaintWidth = Math.min(width, drawX + colWidth) - clippedX;
      if (cellPaintWidth <= 0) return;

      // Column color: right above the row background and below every interactive
      // or temporary fill (crosshair, dirty, hover, selection, highlights, search).
      if (paintColumnColors && !selectedFillVisual && !item.isDeleted) {
        const columnColorFill = columnColorFills.get(actualColIdx);
        if (columnColorFill) {
          ctx.fillStyle = columnColorFill;
          ctx.fillRect(clippedX, y, cellPaintWidth, rowHeight);
        }
      }

      // Crosshair column highlight: covers the whole column above the row background; dirty/search/selected fills are drawn after it and win
      if (crosshair?.columnCrosshair && visibleColIdx === crosshair.visibleColIdx && !selectedFillVisual && !item.isDeleted) {
        ctx.fillStyle = crosshairColBg;
        ctx.fillRect(clippedX, y, cellPaintWidth, rowHeight);
      }

      if (isDirtyCell && !selectedFillVisual) {
        ctx.fillStyle = theme.cellDirty;
        ctx.fillRect(clippedX, y, cellPaintWidth, rowHeight);
      }
      if (hoverCell?.rowIndex === item.displayIndex && hoverCell.visibleColIdx === visibleColIdx && !isScrolling && !isSearchMatch && !isCurrentSearchMatch && !isDirtyCell && cellCanHover(item, actualColIdx)) {
        ctx.fillStyle = theme.cellHover;
        ctx.fillRect(clippedX, y, cellPaintWidth, rowHeight);
      }
      if (selectedCell && !item.isDeleted && !isDirtyCell) {
        ctx.fillStyle = theme.cellSelectedSingle;
        ctx.fillRect(clippedX, y, cellPaintWidth, rowHeight);
      }
      if (selectedFillVisual && isDirtyCell) {
        ctx.fillStyle = theme.cellSelectedDirty;
        ctx.fillRect(clippedX, y, cellPaintWidth, rowHeight);
      }
      if (isDuplicateHighlight) {
        ctx.fillStyle = duplicateHighlightFill;
        ctx.fillRect(clippedX, y, cellPaintWidth, rowHeight);
      } else if (isNullHighlight) {
        ctx.fillStyle = nullHighlightFill;
        ctx.fillRect(clippedX, y, cellPaintWidth, rowHeight);
      }
      if (isSearchMatch) {
        ctx.fillStyle = searchFill;
        ctx.fillRect(clippedX, y, cellPaintWidth, rowHeight);
      }
      if (isCurrentSearchMatch) {
        ctx.fillStyle = currentSearchFill;
        ctx.fillRect(clippedX, y, cellPaintWidth, rowHeight);
      }

      ctx.strokeStyle = theme.border;
      ctx.beginPath();
      ctx.moveTo(clippedX, rowBorderY);
      ctx.lineTo(Math.min(width, clippedX + cellPaintWidth), rowBorderY);
      ctx.stroke();

      ctx.save();
      ctx.beginPath();
      ctx.rect(clippedX, y, Math.min(cellPaintWidth, width - clippedX), rowHeight);
      ctx.clip();
      const value = item.data[actualColIdx];
      const isNullCell = isNullValue?.(value) ?? value === null;
      const isBooleanCell = columnIsBoolean?.(actualColIdx) === true && isBooleanCellValue(value);
      const isRightAlign = columnAligns?.[visibleColIdx] === "right";
      const isEditingThisCell = editingCell?.rowId === item.id && editingCell.col === actualColIdx;
      const isBooleanNullCell = booleanDisplayMode === "checkbox" && isBooleanCell && value === null && !isEditingThisCell;
      const shouldRenderBooleanCheckbox = booleanDisplayMode === "checkbox" && isBooleanCell && value !== null && !isEditingThisCell;
      const typeKind = columnTypeVisualKinds?.[visibleColIdx] ?? "unknown";
      const textRole = resolveDataGridCellTextRole({
        colorizeTypes: colorizeDataTypes,
        typeKind,
        isNull: isNullCell,
        isDraft: item.isDraft && value === null,
        isEditing: isEditingThisCell,
        isControl: shouldRenderBooleanCheckbox,
        isSelected: selectedFillVisual,
        isCurrentSearchMatch,
        isSearchMatch,
        isDirty: isDirtyCell,
        isDeleted: item.isDeleted,
      });
      const cellTextColor = textRole === "muted" ? theme.mutedForeground : textRole === "type" ? dataGridTypeForeground(theme, typeKind) : theme.foreground;
      ctx.textAlign = isBooleanNullCell ? "center" : isRightAlign ? "right" : "left";
      ctx.fillStyle = cellTextColor;
      ctx.font = isNullCell ? italicFont : tabularFont;
      setCanvasNumericVariant(ctx, isNullCell ? "normal" : "tabular-nums");
      const reservedWidth = rightAlignedActionCell?.rowIndex === item.displayIndex && rightAlignedActionCell.visibleColIdx === visibleColIdx ? rightAlignedActionCell.reservedWidth : 0;
      const { textAnchorX, maxWidth: cellMaxWidth } = resolveCanvasCellTextLayout({ drawX, colWidth, dpr: scaleX, isRightAlign, reservedWidth });
      if (shouldRenderBooleanCheckbox) {
        drawBooleanCheckbox(ctx, { drawX, y, rowHeight, colWidth, scaleX, scaleY, theme, checked: normalizeBooleanCellValue(value) === true });
        if (item.isDeleted) {
          const boxX = alignCanvasPixel(drawX + (colWidth - BOOLEAN_CHECKBOX_SIZE) / 2, scaleX);
          const strikeY = alignCanvasPixel(y + rowHeight / 2, scaleY);
          ctx.strokeStyle = cellTextColor;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(boxX - 1, strikeY);
          ctx.lineTo(alignCanvasPixel(boxX + BOOLEAN_CHECKBOX_SIZE + 1, scaleX), strikeY);
          ctx.stroke();
        }
      } else {
        const rawDisplayText = (value === null ? newRowCellPlaceholder?.(item, actualColIdx) : null) ?? formatCell(value, actualColIdx, item);
        const displayText = isEditingThisCell ? "" : gridCellDisplayValue(rawDisplayText, flatteningMultiLineEnabled, showWhitespace && value !== null);
        const text = isEditingThisCell ? displayText : fitCanvasText(ctx, displayText, cellMaxWidth, isBooleanNullCell ? "left" : isRightAlign ? "right" : "left");
        const anchorX = isBooleanNullCell ? alignCanvasPixel(drawX + colWidth / 2, scaleX) : textAnchorX;
        fillCanvasText(ctx, text, anchorX, textY, scaleY, baselineOffsets);
        if (item.isDeleted && text) {
          const textWidth = ctx.measureText(text).width;
          const lineStartX = isBooleanNullCell ? anchorX - textWidth / 2 : isRightAlign ? textAnchorX - textWidth : textAnchorX;
          ctx.strokeStyle = cellTextColor;
          ctx.beginPath();
          ctx.moveTo(lineStartX, textY);
          ctx.lineTo(alignCanvasPixel(lineStartX + textWidth, scaleX), textY);
          ctx.stroke();
        }
      }
      ctx.restore();
      setCanvasNumericVariant(ctx, "normal");
      ctx.font = normalFont;

      ctx.strokeStyle = theme.border;
      ctx.beginPath();
      const columnBorderX = crispCanvasLine(drawX + colWidth - 1, scaleX);
      ctx.moveTo(columnBorderX, y);
      ctx.lineTo(columnBorderX, y + rowHeight);
      ctx.stroke();

      if (selectedBorderVisual && cellPaintWidth >= 2) {
        const selectedLeftX = clippedX + 0.5;
        const selectedRightX = clippedX + cellPaintWidth - 1.5;
        const selectedTopY = Math.max(y + 0.5, 1);
        const drawSelectedLeftBorder = selectedLeftX >= rowNumberWidth + 0.5;
        ctx.strokeStyle = theme.cellSelectedSingleBorder;
        ctx.beginPath();
        ctx.moveTo(selectedLeftX, selectedTopY);
        ctx.lineTo(selectedRightX, selectedTopY);
        ctx.moveTo(selectedLeftX, rowBorderY);
        ctx.lineTo(selectedRightX, rowBorderY);
        if (drawSelectedLeftBorder) {
          ctx.moveTo(selectedLeftX, selectedTopY);
          ctx.lineTo(selectedLeftX, rowBorderY);
        }
        ctx.moveTo(selectedRightX, selectedTopY);
        ctx.lineTo(selectedRightX, rowBorderY);
        ctx.stroke();
      }

      if (isCurrentSearchMatch) {
        ctx.strokeStyle = currentSearchBorder;
        ctx.lineWidth = 2;
        ctx.strokeRect(clippedX + 1, y + 1, Math.max(0, cellPaintWidth - 2), rowHeight - 2);
        ctx.lineWidth = 1;
      }
    };

    // Pass 1: draw non-frozen columns (skip frozen ones; they are drawn later so they sit on top)
    let x = rowNumberWidth + columnOffset - scrollLeft;
    for (let visibleColIdx = firstCol; visibleColIdx < renderedColumnWidths.length && x - maxPreviewLeftShift < width; visibleColIdx++) {
      if (visibleColIdx < frozenColumnCount) {
        x += renderedColumnWidths[visibleColIdx] ?? 0;
        continue;
      }
      const colWidth = renderedColumnWidths[visibleColIdx] ?? 0;
      drawCell(visibleColIdx, x);
      x += colWidth;
    }
    if (columnPreviewSourceVisibleIndex !== null && columnPreviewSourceVisibleIndex !== undefined && (columnPreviewOffsets[columnPreviewSourceVisibleIndex] ?? 0) !== 0) {
      drawCell(columnPreviewSourceVisibleIndex, rowNumberWidth + (offsets[columnPreviewSourceVisibleIndex] ?? 0) - scrollLeft);
    }
    // Pass 2: draw frozen columns (unaffected by horizontal scroll, on top of non-frozen columns)
    if (frozenColumnCount > 0 && frozenColumnCount <= renderedColumnWidths.length) {
      const frozenWidth = offsets[frozenColumnCount] ?? 0;
      // Cover the frozen area with an opaque background (hides non-frozen content that spilled in during pass 1)
      // Note: in the light theme rowBase may be a translucent color-mix(..., transparent),
      // and one translucent fill can't hide text, so fill opaque first and then apply the translucent tint
      ctx.fillStyle = theme.background;
      ctx.fillRect(rowNumberWidth, y, frozenWidth, rowHeight);
      if (rowFill !== theme.background) {
        ctx.fillStyle = rowFill;
        ctx.fillRect(rowNumberWidth, y, frozenWidth, rowHeight);
      }
      // The frozen area repaints its background over pass-1 spill, so repaint the crosshair row background here to stay consistent
      if (crosshair?.rowCrosshair && item.displayIndex === crosshair.rowIndex && !rowSelectionVisual && !item.isDeleted) {
        ctx.fillStyle = theme.cellCrosshairRow;
        ctx.fillRect(rowNumberWidth, y, frozenWidth, rowHeight);
      }
      // Draw each frozen-column cell (x is not affected by scrollLeft)
      for (let fcIdx = 0; fcIdx < frozenColumnCount; fcIdx++) {
        const cellX = rowNumberWidth + (offsets[fcIdx] ?? 0);
        drawCell(fcIdx, cellX);
      }
      // Redraw the row bottom border (frozen part)
      ctx.strokeStyle = theme.border;
      ctx.beginPath();
      ctx.moveTo(rowNumberWidth, rowBorderY);
      ctx.lineTo(rowNumberWidth + frozenWidth, rowBorderY);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // Draw the frozen-column divider (matches DOM mode and the header: 2px grey right border)
  // The DOM border-right's right edge aligns with the cell's right edge, so its centre is 1px to the left;
  // canvas strokes are centred on the coordinate, so shift left 1px to line them up
  const frozenSeparatorHeight = Math.min(height, Math.max(0, rowCount * rowHeight - scrollTop));
  if (frozenColumnCount > 0 && frozenColumnCount < renderedColumnWidths.length && frozenSeparatorHeight > 0) {
    const frozenWidth = offsets[frozenColumnCount] ?? 0;
    const separatorX = rowNumberWidth + frozenWidth - 1;
    ctx.save();
    ctx.strokeStyle = "rgb(100, 116, 139)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(separatorX, 0);
    ctx.lineTo(separatorX, frozenSeparatorHeight);
    ctx.stroke();
    ctx.restore();
  }

  // Selection outline: multi-cell ranges get a thin accent-colour outline (1.5px, slightly thicker than the single-cell 1px),
  // no inner strokes (Navicat style); 1×1 cells already got a thin per-cell border, so skip them here
  if (paintSelectionOuterFrame) {
    const frozenWidth = frozenColumnCount > 0 && frozenColumnCount <= renderedColumnWidths.length ? (offsets[frozenColumnCount] ?? 0) : 0;
    const frozenRight = rowNumberWidth + frozenWidth;
    // Screen x of column edges: edges inside the frozen area don't scroll horizontally; others subtract scrollLeft
    const columnEdgeX = (edgeCol: number): number => {
      const offset = offsets[edgeCol] ?? 0;
      return edgeCol <= frozenColumnCount ? rowNumberWidth + offset : rowNumberWidth + offset - scrollLeft;
    };
    ctx.save();
    ctx.strokeStyle = theme.cellSelectedSingleBorder;
    ctx.lineWidth = 1.5;
    for (const frame of selectionFrames) {
      if (!dataGridFrameIsMultiCell(frame)) continue;
      const minX = frame.startCol >= frozenColumnCount ? frozenRight : rowNumberWidth;
      const minRightX = frame.endCol + 1 > frozenColumnCount ? frozenRight : rowNumberWidth;
      const left = Math.min(Math.max(columnEdgeX(frame.startCol), minX), width);
      const right = Math.min(Math.max(columnEdgeX(frame.endCol + 1), minRightX), width);
      const top = Math.min(Math.max(frame.startRow * rowHeight - scrollTop, 0), height);
      const bottom = Math.min(Math.max((frame.endRow + 1) * rowHeight - scrollTop, 0), height);
      if (right - left < 2 || bottom - top < 2) continue;
      ctx.strokeRect(left + 1, top + 1, right - left - 2, bottom - top - 2);
    }
    ctx.restore();
  }
  return true;
}
