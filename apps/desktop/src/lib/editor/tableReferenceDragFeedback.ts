/**
 * Pointer-simulated drag feedback shared by table-reference drags (sidebar tables/columns, result column headers):
 * a chip overlay that follows the mouse + a body copy cursor. Drop detection and insertion live in queryEditorTableDrop.ts.
 */

export const QUERY_EDITOR_DROP_TARGET_SELECTOR = "[data-query-editor-root]";

/** Added to body while dragging to disable text selection (styles in globals.css). */
export const TABLE_REFERENCE_DRAGGING_CLASS = "dbx-table-reference-dragging";

const CHIP_OFFSET_X = 14;
const CHIP_OFFSET_Y = 18;
const CHIP_VIEWPORT_MARGIN = 8;

/**
 * Counts as a hit only when elementFromPoint lands inside root; elementFromPoint may be intercepted by a transparent
 * overlay (panel layers etc.), in which case fall back to a geometric containment check against root's bounding box.
 */
export function isPointOverElementRoot(clientX: number, clientY: number, root: Element | null | undefined, doc: Document = document): boolean {
  if (!root) return false;
  const target = doc.elementFromPoint(clientX, clientY);
  if (target instanceof Element && root.contains(target)) return true;
  const rect = root.getBoundingClientRect();
  return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
}

export function isOverSqlEditorTarget(clientX: number, clientY: number, doc: Document = document): boolean {
  for (const root of doc.querySelectorAll(QUERY_EDITOR_DROP_TARGET_SELECTOR)) {
    if (isPointOverElementRoot(clientX, clientY, root, doc)) return true;
  }
  return false;
}

/** The multi-column summary is i18n interpolation: callers call t("grid.columnDragChipMany", ...) with { names: first two column names, count: total }. */

export interface TableReferenceDragFeedback {
  update(clientX: number, clientY: number): void;
  end(): void;
}

export function beginTableReferenceDragFeedback(label: string, doc: Document = document): TableReferenceDragFeedback {
  const chip = doc.createElement("div");
  chip.dataset.tableReferenceDragChip = "";
  chip.setAttribute("aria-hidden", "true");
  chip.className = "pointer-events-none fixed z-[9999] max-w-72 truncate rounded-md border border-border bg-popover px-2 py-1 font-mono text-xs leading-4 text-popover-foreground shadow-lg";
  chip.textContent = label;
  chip.style.visibility = "hidden";
  doc.body.appendChild(chip);
  doc.body.classList.add(TABLE_REFERENCE_DRAGGING_CLASS);
  doc.body.style.cursor = "copy";

  const viewport = doc.defaultView ?? window;
  const update = (clientX: number, clientY: number) => {
    if (chip.style.visibility === "hidden") chip.style.visibility = "visible";
    const rect = chip.getBoundingClientRect();
    const x = Math.min(clientX + CHIP_OFFSET_X, viewport.innerWidth - rect.width - CHIP_VIEWPORT_MARGIN);
    const y = Math.min(clientY + CHIP_OFFSET_Y, viewport.innerHeight - rect.height - CHIP_VIEWPORT_MARGIN);
    chip.style.left = `${Math.max(CHIP_VIEWPORT_MARGIN, x)}px`;
    chip.style.top = `${Math.max(CHIP_VIEWPORT_MARGIN, y)}px`;
  };

  return {
    update,
    end() {
      chip.remove();
      doc.body.classList.remove(TABLE_REFERENCE_DRAGGING_CLASS);
      if (doc.body.style.cursor === "copy") doc.body.style.cursor = "";
    },
  };
}
