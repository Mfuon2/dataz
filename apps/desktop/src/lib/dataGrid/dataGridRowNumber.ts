/**
 * Row-number column value.
 *
 * `displayIndex` is the compacted index in the current view: once a filter applies (Ctrl+F filter mode, header filters,
 * row-state filters), row numbers after hidden rows shift up and no longer map back to positions in the full result.
 * `sourceIndex` is the raw pre-filter index, always kept in the row data, so `source` mode uses it directly
 * and the same row number points to the same record before and after filtering. In paged mode the raw index is per page
 * and still needs the page offset added to get the position in the full result. Unsaved new rows have no raw position
 * and use a "+" placeholder (see the comment inside the function below); draft rows keep "*".
 */
export interface DataGridRowNumberInput {
  displayIndex: number;
  sourceIndex?: number;
  isDraft?: boolean;
  /** true = show the raw row number (sourceIndex), false = show the current view index (displayIndex) */
  sourceRowNumbers: boolean;
  /** Rows before the loaded rows: the page offset; 0 for infinite scroll / single page */
  pageOffset: number;
}

export function resolveDataGridRowNumberLabel(input: DataGridRowNumberInput): string {
  // Draft rows pending save have no stored position, so keep the existing "*" placeholder
  if (input.isDraft) return "*";
  // In raw row-number mode, unsaved new rows have no "raw position". Use a placeholder instead of falling back to
  // the view index: falling back would collide with the following row (off by one after the insertion point, two rows with the same number).
  if (input.sourceRowNumbers && input.sourceIndex === undefined) return "+";
  const index = input.sourceRowNumbers && input.sourceIndex !== undefined ? input.sourceIndex : input.displayIndex;
  return String(index + 1 + input.pageOffset);
}
