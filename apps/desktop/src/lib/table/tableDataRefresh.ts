import { combineDataGridOrderByInputs } from "@/composables/useDataGridSortBuilder";
import type { QueryTab } from "@/types/database";

type RefreshableDataTab = Pick<QueryTab, "mode" | "result" | "isExecuting">;

export function canReloadUnavailableDataTab(tab: RefreshableDataTab): boolean {
  return tab.mode === "data" && !tab.result && !tab.isExecuting;
}

type RestoredDataTabFilters = Pick<QueryTab, "whereInput" | "orderByInput" | "structuredOrderByInput">;

// A restored data tab has no result, so refresh goes through the parameterless reload entry outside DataGrid.
// onReloadData treats missing whereInput/orderBy as "cleared by the user" (DataGrid passes undefined when
// clearing filters), so the tab's own persisted filter/sort must be passed back explicitly here,
// otherwise refresh falls back to the whole table (#7963).
export function restoredDataTabReloadFilters(tab: RestoredDataTabFilters): { whereInput?: string; orderBy?: string } {
  const manualOrderBy = tab.orderByInput?.trim() || undefined;
  const structuredOrderBy = tab.structuredOrderByInput?.trim() || undefined;
  return {
    whereInput: tab.whereInput?.trim() || undefined,
    // Column header sorting once wrote the same clause into both fields (#16809). Tabs persisted before the upgrade keep only one on restore,
    // otherwise the first load is still `col DESC, col DESC` (SQL Server error 169); the grid writes back both normalized fields after mounting.
    orderBy: manualOrderBy === structuredOrderBy ? structuredOrderBy : combineDataGridOrderByInputs(manualOrderBy, structuredOrderBy),
  };
}
