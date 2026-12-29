import { clearLegacySortBaseline } from "@/lib/query/results/resultOrder";
import { invalidateObjectMetadataCache } from "@/lib/metadata/objectMetadataCache";
import { type ComputedRef } from "vue";
import { useI18n } from "vue-i18n";
import { useConnectionStore } from "@/stores/connectionStore";
import { useQueryStore } from "@/stores/queryStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { buildTableSelectSql, quoteTableDataIdentifier } from "@/lib/table/tableSelectSql";
import { tableOpenPageLimit } from "@/lib/table/tableOpenPageLimit";
import { tableDataLargeValuePreviewOptions, tableDataPreviewRowBudget } from "@/lib/dataGrid/dataGridLargeValues";
import { elasticsearchCursorPageJumpRequestCount } from "@/lib/dataGrid/dataGridPagination";
import { DATAZ_ROWID_COLUMN, editablePrimaryKeys, postgresTupleLocatorUnsupportedEngine, shouldIncludeSyntheticRowId } from "@/lib/table/tableEditing";
import { markRowIdLocatorUnsupportedForError, queryResultErrorText, rowIdLocatorTableKey, rowIdLocatorUnsupported, shouldKeepRowIdLocatorDisabled, shouldRetryWithoutRowIdLocator } from "@/lib/table/tableRowIdSupport";
import { tableMetaForDataTab } from "@/lib/table/tableDataTabMeta";
import { loadVirtualRowIdentifier } from "@/lib/table/virtualRowIdentifier";
import * as api from "@/lib/backend/api";
import type { ColumnInfo, QueryTab } from "@/types/database";
import { useToast } from "@/composables/useToast";
import { dataGridPendingChangesState } from "@/composables/useDataGridEditor";
import { tabResultGroupPendingChangesState } from "@/lib/dataGrid/dataGridPendingChanges";
import { effectiveDatabaseTypeForConnection, metadataSchemaForConnection } from "@/lib/database/jdbcDialect";
import { invalidateTableMetadataCache, loadTableColumns, loadTableMetadata, TABLE_METADATA_CACHE_TTL_MS } from "@/lib/metadata/tableMetadataCache";
import { isDataTabMetadataLifecycleStale } from "@/lib/sidebar/dataTabOpenPolicy";
import { applyMongoFindSort } from "@/lib/mongo/mongoShellCommand";
import { uuid } from "@/lib/common/utils";
import { primaryKeyTieBreakerIndexes, simpleDataGridOrderByReferencesMissingColumn, type DataGridSortMode } from "@/lib/dataGrid/dataGridSort";
import { combineDataGridOrderByInputs } from "@/composables/useDataGridSortBuilder";
import type { DataGridReloadIntent } from "@/lib/dataGrid/dataGridToolbar";
import { continuousQueryResultMaxRows, MAX_QUERY_RESULT_MAX_ROWS } from "@/lib/dataGrid/queryResultRowLimit";
import { queryResultBaseSql, queryResultExecutionSql } from "@/lib/tabs/tabPresentation";
import { sqlExecutionTargetCapabilities } from "@/lib/database/sqlExecutionTargetCapabilities";
import { usesAgentCursorForTableData } from "@/lib/database/databaseDriverManifest";

const DATA_TAB_METADATA_TTL_MS = TABLE_METADATA_CACHE_TTL_MS;

type TableMetadataColumns = ColumnInfo[];

function visibleQuerySortColumns(columns: string[], hiddenColumnIndexes: number[] | undefined, columnIndex: number): { resultColumns: string[]; columnIndex: number } | undefined {
  const hiddenIndexes = new Set(hiddenColumnIndexes ?? []);
  const resultColumns: string[] = [];
  let visibleColumnIndex: number | undefined;
  for (const [index, resultColumn] of columns.entries()) {
    if (hiddenIndexes.has(index)) continue;
    if (index === columnIndex) visibleColumnIndex = resultColumns.length;
    resultColumns.push(resultColumn);
  }
  if (visibleColumnIndex === undefined) return undefined;
  return { resultColumns, columnIndex: visibleColumnIndex };
}

export interface UseDataGridActionsOptions {
  confirmReplacePendingResultChanges?: (tab: QueryTab, options?: { allowPrompt?: boolean }) => Promise<"proceed" | "cancelled" | "busy">;
}

export function useDataGridActions(activeTab: ComputedRef<QueryTab | undefined>, options: UseDataGridActionsOptions = {}) {
  const { t } = useI18n();
  const { toast } = useToast();
  const connectionStore = useConnectionStore();
  const queryStore = useQueryStore();
  const settingsStore = useSettingsStore();
  const pendingDataReloads = new Set<QueryTab>();
  const metadataRequests = new WeakMap<QueryTab, object>();

  async function allowResultGroupReload(tab: QueryTab, intent?: DataGridReloadIntent): Promise<boolean> {
    const allowPrompt = intent !== "auto-refresh";
    if (options.confirmReplacePendingResultChanges) {
      return (await options.confirmReplacePendingResultChanges(tab, { allowPrompt })) === "proceed";
    }
    const state = tabResultGroupPendingChangesState(tab);
    if (!allowPrompt) return state === undefined;
    if (state === "saving") {
      toast(t("grid.queryWhileSaving"), 5000);
      return false;
    }
    return state === undefined;
  }

  // A data-grid action names the tab that emitted the event, so a queued
  // or late-routed event cannot fall back to whichever tab is active now.
  function resolveActionTab(tabId: string | undefined): QueryTab | undefined {
    if (!tabId) {
      return activeTab.value;
    }
    const fromStore = queryStore.tabs.find((candidate) => candidate.id === tabId);
    if (fromStore) {
      return fromStore;
    }
    // Hosts may hold the acting tab outside the store array; identity comes
    // from the captured id either way.
    return activeTab.value?.id === tabId ? activeTab.value : undefined;
  }

  function refreshActiveResultRunOptions(tab: QueryTab): { refreshActiveResultRun?: boolean } {
    // Reloads/pagination/sorting re-run the displayed SQL; they are result-view
    // operations and must not capture another result run when auto-keep is on.
    return tab.mode === "query" ? { refreshActiveResultRun: true } : {};
  }

  // A local sort is applied to the rows already fetched in the browser. Re-running
  // the underlying query replaces those rows with the connection's natural order,
  // so the header sort icon would stay lit while the data is no longer sorted.
  function reapplyLocalSortAfterRefresh(tab: QueryTab): void {
    if (tab.resultSortMode !== "local" || !tab.resultSortColumn || !tab.resultSortDirection || tab.resultSortColumnIndex === undefined) return;
    if (!tab.result) return;
    queryStore.sortTabResultLocally(tab.id, tab.resultSortColumn, tab.resultSortColumnIndex, tab.resultSortDirection);
  }

  function activeQueryTargetOptions(tab: QueryTab) {
    const executionTarget = queryStore.activeResultExecutionTarget(tab.id);
    if (!executionTarget) return {};
    const connection = connectionStore.getConfig(executionTarget.connectionId);
    const capabilities = sqlExecutionTargetCapabilities(connection);
    return capabilities ? { executionTarget, targetContext: capabilities.provider.toExecutionContext(executionTarget, connection!) } : { executionTarget };
  }

  function quoteIdent(tab: QueryTab, name: string): string {
    const config = connectionStore.getConfig(tab.connectionId);
    return quoteTableDataIdentifier(effectiveDatabaseTypeForConnection(config), name, connectionStore.connectionIdentifierQuote?.(tab.connectionId));
  }

  function tableDataPageLimit(tab: QueryTab): number {
    return tab.resultPageLimit ?? tableOpenPageLimit(settingsStore.editorSettings.tableOpenPageSize);
  }

  function reconcileOracleTableType(tab: QueryTab): void {
    const config = connectionStore.getConfig(tab.connectionId);
    const databaseType = effectiveDatabaseTypeForConnection(config);
    if (databaseType !== "oracle" && databaseType !== "oceanbase-oracle") return;
    const tableMeta = tab.tableMeta;
    if (!tableMeta?.tableName) return;

    const normalize = (value: string | undefined) => value?.trim().toLowerCase() ?? "";
    const resolvedSchema = tableMeta.schema?.trim() || config?.default_schema?.trim();
    const matches = connectionStore
      .lookupLocalCompletionTables(tab.connectionId, tableMeta.database ?? tab.database, tableMeta.tableName, 20, resolvedSchema, tableMeta.catalog)
      .filter((candidate) => normalize(candidate.name) === normalize(tableMeta.tableName) && normalize(candidate.schema) === normalize(resolvedSchema) && normalize(candidate.catalog) === normalize(tableMeta.catalog));
    if (matches.length !== 1) return;

    const objectType = matches[0]?.type;
    const resolvedTableType = objectType === "view" ? "VIEW" : objectType === "materialized_view" ? "MATERIALIZED_VIEW" : objectType === "table" ? "TABLE" : undefined;
    if (!resolvedTableType || tableMeta.tableType?.trim().toUpperCase() === resolvedTableType) return;
    queryStore.setTableMeta(tab.id, { ...tableMeta, tableType: resolvedTableType });
  }

  function resultSortPagination(tab: QueryTab): { limit: number; offset: number } | undefined {
    const limit = tab.resultPageLimit;
    return typeof limit === "number" && limit > 0 ? { limit, offset: 0 } : undefined;
  }

  function buildTableSql(tab: QueryTab, options: { orderBy?: string; limit?: number; offset?: number; whereInput?: string; previewPageSize?: number; includeRowId?: boolean } = {}): Promise<string> {
    const { previewPageSize, includeRowId, ...sqlOptions } = options;
    const config = connectionStore.getConfig(tab.connectionId);
    const effectiveDbType = effectiveDatabaseTypeForConnection(config);
    const tableMeta = tableMetaForDataTab(tab);
    const primaryKeys = tab.tableMeta ? tab.tableMeta.primaryKeys : (tableMeta?.primaryKeys ?? []);
    // Once the connection is known to reject synthetic row locators (e.g. Hologres rejects tableoid, #12647), stop injecting them,
    // so tables without a primary key don't error every time they open.
    const locatorTableKey = tableMeta ? rowIdLocatorTableKey(tab.connectionId, tableMeta.database, tableMeta.schema, tableMeta.catalog, tableMeta.tableName) : undefined;
    const useRowId = includeRowId ?? (shouldIncludeSyntheticRowId(effectiveDbType, primaryKeys, tableMeta?.tableType, tableMeta?.accessMethod) && !rowIdLocatorUnsupported(tab.connectionId, locatorTableKey) && !postgresTupleLocatorUnsupportedEngine(config));
    // Column projection only trusts real metadata columns: tableMetaForDataTab's fallback columns come from the query
    // result (possibly ["Error"] from a failed result) and would produce an invalid projection in SQL;
    // when real columns are missing, omit columns so the builder generates SELECT *
    const realColumns = tab.tableMeta?.columns.length ? tab.tableMeta.columns : undefined;
    const limit = sqlOptions.limit ?? tableDataPageLimit(tab);
    // The preview budget is a per-fetch byte budget, so it has to be spread over
    // the rows this fetch returns rather than over the rows it asks for.
    return buildTableSelectSql({
      databaseType: effectiveDbType,
      driverProfile: config?.driver_profile,
      serverVersion: config?.database_info?.productVersion,
      identifierQuote: connectionStore.connectionIdentifierQuote?.(tab.connectionId),
      database: tableMeta?.database,
      schema: tableMeta?.schema,
      tableName: tableMeta?.tableName ?? "",
      tableType: tableMeta?.tableType,
      catalog: tableMeta?.catalog,
      columns: realColumns?.map((column) => column.name),
      primaryKeys,
      ...tableDataLargeValuePreviewOptions(effectiveDbType, realColumns ?? [], primaryKeys, previewPageSize ?? limit, config?.db_type === "jdbc"),
      includeDatabaseName: settingsStore.editorSettings.generateSqlIncludeDatabaseName,
      includeRowId: useRowId,
      limit,
      guardUnboundedScan: true,
      ...sqlOptions,
    });
  }

  // Degraded execution when the server rejects the row locator (#12647): after the first load with a locator fails,
  // retry once without it; only a successful retry remembers the connection, after which buildTableSql skips
  // the locator directly. A failed retry leaves the shared capability state alone so the real server error stays visible.
  async function executeTableDataSqlWithRowIdFallback(tab: QueryTab, sql: string, executeOptions: Parameters<typeof queryStore.executeTabSql>[2], rebuildSql: () => Promise<string>): Promise<void> {
    await queryStore.executeTabSql(tab.id, sql, executeOptions);
    const failedResult = tabResultFor(tab);
    if (!shouldRetryWithoutRowIdLocator(sql, failedResult)) return;
    try {
      const fallbackSql = await rebuildSql();
      queryStore.updateSql(tab.id, fallbackSql);
      await queryStore.executeTabSql(tab.id, fallbackSql, executeOptions);
      const fallbackMeta = tableMetaForDataTab(tab);
      if (shouldKeepRowIdLocatorDisabled(tabResultFor(tab))) {
        markRowIdLocatorUnsupportedForError(tab.connectionId, fallbackMeta ? rowIdLocatorTableKey(tab.connectionId, fallbackMeta.database, fallbackMeta.schema, fallbackMeta.catalog, fallbackMeta.tableName) : undefined, queryResultErrorText(failedResult));
      }
    } catch {
      // Keep the fallback/build error visible without changing shared capability memory.
    }
  }

  function tabResultFor(tab: QueryTab) {
    return queryStore.tabs.find((entry) => entry.id === tab.id)?.result;
  }

  async function refreshDataTabTableMeta(tab: QueryTab, options: { force?: boolean; columnsOnly?: boolean; trace?: { traceId: string; elapsed: () => string } } = {}): Promise<boolean> {
    if (tab.mode !== "data" || !tab.connectionId || !tab.database) return false;
    const tableMeta = tableMetaForDataTab(tab);
    if (!tableMeta?.tableName) return false;
    const target = {
      tabId: tab.id,
      connectionId: tab.connectionId,
      database: tableMeta.database ?? tab.database,
      catalog: tableMeta.catalog,
      schema: tableMeta.schema,
      tableName: tableMeta.tableName,
      tableType: tableMeta.tableType,
    };
    // Cache invalidation prevents stale cache writes, but an older caller can
    // still receive its result. Only the latest request may update this tab.
    const requestToken = {};
    metadataRequests.set(tab, requestToken);
    const metadataGenerationAtStart = connectionStore.metadataGenerationFor(target.connectionId, target.database);
    const trace = options.trace;

    console.info("[Dataz][reloadData:metadata:ensure-connected:start]", { traceId: trace?.traceId, elapsed: trace?.elapsed() });
    await connectionStore.ensureConnected(target.connectionId, { skipIfClosedByUser: true });
    console.info("[Dataz][reloadData:metadata:ensure-connected:done]", { traceId: trace?.traceId, elapsed: trace?.elapsed() });
    if (metadataRequests.get(tab) !== requestToken || connectionStore.metadataGenerationFor(target.connectionId, target.database) !== metadataGenerationAtStart) {
      console.info("[Dataz][reloadData:metadata:superseded-by-connection-generation]", { traceId: trace?.traceId, elapsed: trace?.elapsed(), table: target.tableName });
      return false;
    }
    const config = connectionStore.getConfig(target.connectionId);
    const effectiveDbType = effectiveDatabaseTypeForConnection(config);
    const querySchema = metadataSchemaForConnection(config, target.database, target.schema);
    // MySQL owns its row identity across a refresh (see below). Every other
    // database keeps the existing behavior: the edit gate is closed while the
    // fresh metadata load runs.
    if (effectiveDbType !== "mysql") tab.tableMetaPending = true;
    // MySQL columns do not always report the key that the table loader found
    // through index discovery (for example unique-key identities). A manual
    // refresh must not replace that known row identity with an empty set while
    // the background index load is still running, otherwise `tableMetaPending`
    // turns the data grid read-only and hides all edit controls (#13503).
    const preserveMysqlRowIdentity = effectiveDbType === "mysql" && tableMeta.columns.length > 0;
    console.info("[Dataz][reloadData:metadata:get-columns:start]", { traceId: trace?.traceId, elapsed: trace?.elapsed(), schema: querySchema, table: target.tableName, columnsOnly: options.columnsOnly === true });
    // Reuse the shared table metadata cache (30s TTL + in-flight dedupe) so multiple entry points for the same table
    // don't each round-trip getColumns/listIndexes. Forced rebuilds across connection lifecycles use force,
    // so the shared cache doesn't hand stale pre-disconnect columns back to this reload.
    // StarRocks may expose its key only through the DDL-backed index lookup.
    const columnsOnly = options.columnsOnly && effectiveDbType !== "starrocks";
    const loaded: { columns: TableMetadataColumns; primaryKeys: string[]; virtualPrimaryKeys?: string[]; rowIdentityResolved: boolean } = columnsOnly
      ? await (async () => {
          const { columns } = await loadTableColumns({
            connectionId: target.connectionId,
            database: target.database,
            schema: querySchema,
            tableName: target.tableName,
            tableType: target.tableType,
            databaseType: effectiveDatabaseTypeForConnection(config) ?? config?.db_type ?? "",
            driverProfile: config?.driver_profile || config?.db_type,
            catalog: target.catalog,
            force: options.force === true,
          });
          const declaredPrimaryKeys = editablePrimaryKeys(effectiveDatabaseTypeForConnection(config), columns, target.tableType);
          const virtualPrimaryKeys = declaredPrimaryKeys.length > 0 ? [] : loadVirtualRowIdentifier({ connectionId: target.connectionId, database: target.database, catalog: target.catalog, schema: querySchema, tableName: target.tableName }, columns);
          const primaryKeys = declaredPrimaryKeys.length > 0 ? declaredPrimaryKeys : virtualPrimaryKeys.length > 0 ? virtualPrimaryKeys : preserveMysqlRowIdentity ? tableMeta.primaryKeys : [];
          return {
            columns,
            primaryKeys,
            ...(virtualPrimaryKeys.length ? { virtualPrimaryKeys } : {}),
            rowIdentityResolved: primaryKeys.length > 0 || virtualPrimaryKeys.length > 0 || (preserveMysqlRowIdentity && columns.length > 0),
          };
        })()
      : await (async () => {
          const { metadata } = await loadTableMetadata({
            connectionId: target.connectionId,
            database: target.database,
            schema: querySchema,
            tableName: target.tableName,
            tableType: target.tableType,
            databaseType: effectiveDatabaseTypeForConnection(config) ?? config?.db_type ?? "",
            driverProfile: config?.driver_profile || config?.db_type,
            catalog: target.catalog,
            force: options.force === true,
          });
          // If index discovery failed, columns alone cannot recover a MySQL
          // key that was already known; keep the previous identity instead of
          // leaving the tab read-only (#13473, #13503). A successful discovery
          // that reports no keys still clears it.
          const preservedMysqlPrimaryKeys = preserveMysqlRowIdentity && metadata.rowIdentityResolved === false && metadata.primaryKeys.length === 0 ? tableMeta.primaryKeys : [];
          const primaryKeys = metadata.primaryKeys.length > 0 ? metadata.primaryKeys : preservedMysqlPrimaryKeys;
          return {
            columns: metadata.columns,
            primaryKeys,
            ...(metadata.virtualPrimaryKeys?.length ? { virtualPrimaryKeys: metadata.virtualPrimaryKeys } : {}),
            // A failed index load leaves rowIdentityResolved false (and uncached), but keys the
            // columns already declare still identify rows. Preserved MySQL keys or a table that
            // was already resolved as keyless need no unique-index fallback to keep editing.
            rowIdentityResolved: metadata.rowIdentityResolved !== false || primaryKeys.length > 0 || (preserveMysqlRowIdentity && metadata.columns.length > 0),
          };
        })();
    const columns = loaded.columns;
    console.info("[Dataz][reloadData:metadata:get-columns:done]", { traceId: trace?.traceId, elapsed: trace?.elapsed(), columnCount: columns.length });
    if (metadataRequests.get(tab) !== requestToken || connectionStore.metadataGenerationFor(target.connectionId, target.database) !== metadataGenerationAtStart) {
      console.info("[Dataz][reloadData:metadata:superseded-by-connection-generation]", { traceId: trace?.traceId, elapsed: trace?.elapsed(), table: target.tableName });
      return false;
    }
    const current = queryStore.tabs.find((item) => item.id === target.tabId);
    const currentMeta = current ? tableMetaForDataTab(current) : undefined;
    const currentSourceDatabase = currentMeta?.database ?? current?.database;
    if (
      !current ||
      current !== tab ||
      current.mode !== "data" ||
      current.connectionId !== target.connectionId ||
      currentSourceDatabase !== target.database ||
      currentMeta?.tableName !== target.tableName ||
      (currentMeta.schema ?? "") !== (target.schema ?? "") ||
      (currentMeta.catalog ?? "") !== (target.catalog ?? "")
    ) {
      console.info("[Dataz][reloadData:metadata:stale-tab]", { traceId: trace?.traceId, elapsed: trace?.elapsed(), table: target.tableName });
      return false;
    }
    const primaryKeys = loaded.primaryKeys;
    const refreshedMeta = {
      catalog: target.catalog,
      database: target.database,
      schema: target.schema,
      tableName: target.tableName,
      tableType: target.tableType,
      columns,
      primaryKeys,
      ...(loaded.virtualPrimaryKeys?.length ? { virtualPrimaryKeys: loaded.virtualPrimaryKeys } : {}),
    };
    if (loaded.rowIdentityResolved) {
      queryStore.setTableMeta(target.tabId, refreshedMeta);
    } else {
      queryStore.setTableMeta(target.tabId, refreshedMeta, { rowIdentityPending: true });
    }
    return true;
  }

  async function onExecuteSql(tabId: string, sql: string) {
    const tab = resolveActionTab(tabId);
    if (!tab) return;
    queryStore.updateSql(tab.id, sql);
    const executeOptions = { preserveResultDuringExecution: true };
    if (tab.mode === "data" && sql.includes(DATAZ_ROWID_COLUMN) && tableMetaForDataTab(tab)) {
      await executeTableDataSqlWithRowIdFallback(tab, sql, executeOptions, () =>
        buildTableSql(tab, {
          whereInput: tab.whereInput,
          orderBy: combineDataGridOrderByInputs(tab.orderByInput, tab.structuredOrderByInput),
          limit: tableDataPageLimit(tab),
          offset: 0,
          includeRowId: false,
        }),
      );
      return;
    }
    await queryStore.executeTabSql(tab.id, sql, executeOptions);
  }

  async function onReloadData(tabId: string | undefined, sql?: string, _searchText?: string, whereInput?: string, orderBy?: string, limit?: number, offset?: number, intent?: DataGridReloadIntent) {
    const tab = resolveActionTab(tabId);
    if (!tab) return;
    const traceId = uuid().slice(0, 8);
    const startedAt = performance.now();
    const elapsed = () => `${Math.round(performance.now() - startedAt)}ms`;
    if (tab.mode === "data" && tableMetaForDataTab(tab)) {
      if (intent === "auto-refresh" && dataGridPendingChangesState(tab.id, tab.id, tab.resultViewGeneration)) return;
      if (pendingDataReloads.has(tab)) return;
      pendingDataReloads.add(tab);
      const registered = queryStore.tabs.includes(tab);
      const currentTab = () => (registered ? queryStore.tabs.find((item) => item.id === tab.id) : resolveActionTab(tab.id));
      const source = tableMetaForDataTab(tab)!;
      const target = { connectionId: tab.connectionId, database: tab.database, sourceDatabase: source.database ?? tab.database, tableName: source.tableName, schema: source.schema, catalog: source.catalog };
      const stillCurrent = () => {
        const meta = tableMetaForDataTab(tab);
        return (
          currentTab() === tab &&
          tab.mode === "data" &&
          tab.connectionId === target.connectionId &&
          tab.database === target.database &&
          (meta?.database ?? tab.database) === target.sourceDatabase &&
          meta?.tableName === target.tableName &&
          meta?.schema === target.schema &&
          meta?.catalog === target.catalog
        );
      };
      const stopPreparing = () => {
        // A late request must not reset a replacement tab's execution state.
        if (currentTab() === tab) queryStore.setExecuting(tab.id, false);
      };
      try {
        reconcileOracleTableType(tab);
        tab.whereInput = whereInput ?? "";
        queryStore.clearInvalidDataTabSort(tab.id);
        const realColumnNames = tab.tableMeta?.columns.map((column) => column.name) ?? [];
        let incomingSortMissing = realColumnNames.length > 0 && simpleDataGridOrderByReferencesMissingColumn(orderBy, realColumnNames);
        if (incomingSortMissing) tab.orderByInput = undefined;
        const pageLimit = limit ?? tab.resultPageLimit ?? tableOpenPageLimit(settingsStore.editorSettings.tableOpenPageSize);
        const pageOffset = offset ?? 0;
        console.info("[Dataz][reloadData:start]", {
          traceId,
          tabId: tab.id,
          connectionId: tab.connectionId,
          database: tab.database,
          table: tableMetaForDataTab(tab)?.tableName,
          elapsed: elapsed(),
        });
        queryStore.setExecuting(tab.id, true);
        const metadataAgeMs = tab.tableMetaUpdatedAt ? Date.now() - tab.tableMetaUpdatedAt : Number.POSITIVE_INFINITY;
        // Whether metadata really exists must be judged from the raw tab.tableMeta: tableMetaForDataTab
        // synthesizes columns from the query result when real columns are missing (including the ["Error"] column of a failed result),
        // so it can't be used to skip the refresh, or retries after recovery/failure get stuck behind the TTL
        const hasRealTableMetaColumns = !!tab.tableMeta?.columns.length;
        if (hasRealTableMetaColumns) {
          try {
            console.info("[Dataz][reloadData:ensure-connected:start]", { traceId, elapsed: elapsed() });
            await connectionStore.ensureConnected(tab.connectionId);
            console.info("[Dataz][reloadData:ensure-connected:done]", { traceId, elapsed: elapsed() });
          } catch (e: any) {
            console.warn("[Dataz][reloadData:ensure-connected:error]", { traceId, elapsed: elapsed(), error: e });
            stopPreparing();
            toast(e?.message || String(e), 5000);
            throw e;
          }
        }
        if (!stillCurrent()) {
          stopPreparing();
          return;
        }
        const connectionGeneration = connectionStore.metadataGenerationFor(tab.connectionId, tab.database);
        const lifecycleStale = isDataTabMetadataLifecycleStale(tab, connectionGeneration);
        const shouldRefreshMetadata = lifecycleStale || tab.tableMetaPending || !hasRealTableMetaColumns || metadataAgeMs > DATA_TAB_METADATA_TTL_MS;
        const effectiveDbType = effectiveDatabaseTypeForConnection(connectionStore.getConfig(tab.connectionId));
        // Dameng metadata must run serially with the data query (as in useSidebarDataOpenRuntime),
        // so it starts after the query finishes. Except for explicit refreshes and cross-lifecycle rebuilds: those must get the new columns before
        // building SQL, or the first toolbar reload would still reuse the explicit column list from before the disconnect.
        const deferMetadataRefresh = intent !== "refresh" && !lifecycleStale && effectiveDbType === "dameng";
        const startMetadataRefresh = () => {
          console.info("[Dataz][reloadData:metadata:background:start]", { traceId, elapsed: elapsed(), reason: hasRealTableMetaColumns ? "stale" : "missing", metadataAgeMs });
          void refreshDataTabTableMeta(tab, { force: lifecycleStale, trace: { traceId, elapsed } })
            .then(() => {
              console.info("[Dataz][reloadData:metadata:background:done]", { traceId, elapsed: elapsed() });
            })
            .catch((e: any) => {
              console.warn("[Dataz][reloadData:metadata:background:error]", { traceId, elapsed: elapsed(), error: e });
              toast(e?.message || String(e), 5000);
            });
        };
        if (lifecycleStale || intent === "refresh" || intent === "row-identifier-change") {
          tab.tableMetaPending = true;
          console.info("[Dataz][reloadData:metadata:await:start]", { traceId, elapsed: elapsed(), reason: intent === "refresh" ? "manual-refresh" : "lifecycle-stale", metadataAgeMs });
          try {
            if (intent === "refresh") {
              const meta = tableMetaForDataTab(tab)!;
              const config = connectionStore.getConfig(tab.connectionId);
              const match = {
                connectionId: tab.connectionId,
                database: meta.database ?? tab.database,
                schema: metadataSchemaForConnection(config, meta.database ?? tab.database, meta.schema),
                tableName: meta.tableName,
              };
              invalidateTableMetadataCache(match);
              // Deleting the persistent cache (object-meta L2) only serves the freshness of later structure panel/DDL reads
              // and plays no part in building this query: keep it off the critical path as fire-and-forget,
              // and failures no longer abort the refresh (the in-memory invalidation above already keeps grid columns fresh).
              console.info("[Dataz][reloadData:object-cache-invalidate:start]", { traceId, elapsed: elapsed() });
              invalidateObjectMetadataCache(match).catch((e: unknown) => {
                console.warn("[Dataz][reloadData:object-cache-invalidate:error]", { traceId, elapsed: elapsed(), error: e });
              });
              if (!stillCurrent() || connectionStore.metadataGenerationFor(tab.connectionId, tab.database) !== connectionGeneration) {
                stopPreparing();
                return;
              }
            }
            // The manual-refresh wait only fetches columns (getColumns), not listIndexes: the column projection determines
            // this SELECT's correctness; primary keys/indexes intersect old values with new columns, PK names never enter the SQL
            // text (they only form the large-value preview protection set), so the query isn't delayed by index metadata.
            const rebuilt = await refreshDataTabTableMeta(tab, { force: intent === "refresh" || lifecycleStale, columnsOnly: intent === "refresh" && !lifecycleStale && hasRealTableMetaColumns, trace: { traceId, elapsed } });
            console.info("[Dataz][reloadData:metadata:await:done]", { traceId, elapsed: elapsed(), rebuilt });
            if (!rebuilt) {
              stopPreparing();
              return;
            }
          } catch (e: any) {
            console.warn("[Dataz][reloadData:metadata:await:error]", { traceId, elapsed: elapsed(), error: e });
            stopPreparing();
            toast(e?.message || String(e), 5000);
            throw e;
          }
          queryStore.clearInvalidDataTabSort(tab.id);
          const rebuiltColumnNames = tab.tableMeta?.columns.map((column) => column.name) ?? [];
          incomingSortMissing = rebuiltColumnNames.length > 0 && simpleDataGridOrderByReferencesMissingColumn(orderBy, rebuiltColumnNames);
          if (incomingSortMissing) {
            // Removing ORDER BY must also clear the header sort icon (issue #13350): this
            // cleanup happens after the metadata rebuild, and clearInvalidDataTabSort already judged with the old column list;
            // if the sort state still points at a live column it isn't cleared there, and clearing only
            // orderByInput would leave "icon lit, data unsorted". The field set matches
            // the invalid-sort cleanup in queryStore.clearInvalidDataTabSortState.
            tab.orderByInput = undefined;
            tab.resultSortColumn = undefined;
            tab.resultSortColumnIndex = undefined;
            tab.resultSortDirection = undefined;
            tab.resultSortMode = undefined;
            tab.resultSortedSql = undefined;
            clearLegacySortBaseline(tab);
          }
          if (intent === "refresh" && !lifecycleStale) {
            void refreshDataTabTableMeta(tab, { force: false, trace: { traceId, elapsed } })
              .then(() => {
                console.info("[Dataz][reloadData:metadata:background-indexes:done]", { traceId, elapsed: elapsed() });
              })
              .catch((e: any) => {
                console.warn("[Dataz][reloadData:metadata:background-indexes:error]", { traceId, elapsed: elapsed(), error: e });
              });
          }
        } else if (shouldRefreshMetadata) {
          // With metadata missing (e.g. a tab restored after restart only persisted a placeholder identity) row identity is unknown:
          // wait, so a data query returning first doesn't briefly enable edit/save with empty primaryKeys
          // and take the whole-row WHERE save path (#3727). Released once real metadata lands via setTableMeta
          if (!hasRealTableMetaColumns) tab.tableMetaPending = true;
          // Oracle's LOB preview projection depends on the column list: when it's missing, wait for metadata before building SQL,
          // otherwise paging a restored tab falls back to an untruncated SELECT *. MySQL/PostgreSQL keep
          // the existing semantics: reload runs first, metadata is filled in the background (app-test
          // "data reload executes before slow metadata refresh completes"）。
          if (!hasRealTableMetaColumns && effectiveDbType === "oracle") {
            console.info("[Dataz][reloadData:metadata:await:missing]", { traceId, elapsed: elapsed() });
            try {
              const rebuilt = await refreshDataTabTableMeta(tab, { force: false, trace: { traceId, elapsed } });
              console.info("[Dataz][reloadData:metadata:await:done]", { traceId, elapsed: elapsed(), rebuilt });
              if (!rebuilt) {
                stopPreparing();
                return;
              }
            } catch (e: any) {
              console.warn("[Dataz][reloadData:metadata:await:error]", { traceId, elapsed: elapsed(), error: e });
              stopPreparing();
              toast(e?.message || String(e), 5000);
              throw e;
            }
          } else if (!deferMetadataRefresh) {
            startMetadataRefresh();
          }
        } else {
          console.info("[Dataz][reloadData:metadata:skip]", { traceId, elapsed: elapsed(), columnCount: tab.tableMeta!.columns.length, metadataAgeMs });
        }
        try {
          console.info("[Dataz][reloadData:build-sql:start]", { traceId, elapsed: elapsed() });
          const nextSql = await buildTableSql(tab, { whereInput, orderBy: incomingSortMissing ? undefined : orderBy, limit: pageLimit, offset: pageOffset });
          console.info("[Dataz][reloadData:build-sql:done]", { traceId, elapsed: elapsed() });
          if (!stillCurrent() || connectionStore.metadataGenerationFor(tab.connectionId, tab.database) !== connectionGeneration) {
            stopPreparing();
            return;
          }
          queryStore.updateSql(tab.id, nextSql);
          console.info("[Dataz][reloadData:execute:start]", { traceId, elapsed: elapsed() });
          // Loads without a locator keep the original execution path; only locator loads use the degraded wrapper (#12647).
          if (nextSql.includes("__DBX_ROWID")) {
            await executeTableDataSqlWithRowIdFallback(
              tab,
              nextSql,
              {
                pagination: { limit: pageLimit, offset: pageOffset },
                preserveResultDuringExecution: true,
              },
              () => buildTableSql(tab, { whereInput, orderBy: incomingSortMissing ? undefined : orderBy, limit: pageLimit, offset: pageOffset, includeRowId: false }),
            );
          } else {
            await queryStore.executeTabSql(tab.id, nextSql, {
              pagination: { limit: pageLimit, offset: pageOffset },
              preserveResultDuringExecution: true,
            });
          }
          reapplyLocalSortAfterRefresh(tab);
          console.info("[Dataz][reloadData:execute:done]", { traceId, elapsed: elapsed() });
        } catch (e) {
          console.error("[Dataz][reloadData:error]", { traceId, elapsed: elapsed(), error: e });
          stopPreparing();
          if (shouldRefreshMetadata && deferMetadataRefresh) startMetadataRefresh();
          throw e;
        }
        if (shouldRefreshMetadata && deferMetadataRefresh) startMetadataRefresh();
        return;
      } finally {
        pendingDataReloads.delete(tab);
      }
    }
    const refreshOptions = {
      ...refreshActiveResultRunOptions(tab),
      ...(tab.mode === "query" && (intent === "refresh" || intent === "auto-refresh") ? { publicationOrigin: "refresh" as const } : {}),
    };
    if ((intent === "refresh" || intent === "auto-refresh" || intent === "row-identifier-change") && tab.mode === "query" && (tab.results?.length ?? 0) > 1) {
      const resultGroupSql = tab.resultBaseSql || tab.lastExecutedSql || tab.sql;
      if (!resultGroupSql.trim()) return;
      if (!(await allowResultGroupReload(tab, intent))) return;
      tab.resultSortColumn = undefined;
      tab.resultSortColumnIndex = undefined;
      tab.resultSortDirection = undefined;
      tab.resultSortMode = undefined;
      tab.resultSortedSql = undefined;
      await queryStore.executeTabSql(tab.id, resultGroupSql, {
        ...activeQueryTargetOptions(tab),
        ...refreshOptions,
        resultBaseSql: resultGroupSql,
        resultSortedSql: undefined,
        preserveResultDuringExecution: true,
        preserveActiveResultIndex: true,
      });
      return;
    }
    if (tab.mode === "query" && intent === "auto-refresh" && !(await allowResultGroupReload(tab, intent))) {
      return;
    }
    if (tab.resultSortedSql) {
      const sortColumns = visibleQuerySortColumns(tab.result?.columns ?? [], tab.result?.hidden_column_indexes, tab.resultSortColumnIndex ?? -1);
      const rebuildHiddenKeySort = !!tab.result?.hidden_column_indexes?.length && tab.resultSortMode === "database" && !!tab.resultSortDirection && !!tab.resultSortColumn && !!sortColumns;
      // Only the sorted statement is reloaded here. Keep its source and index
      // in the original batch, just as sorting and pagination do.
      const baseSql = queryResultBaseSql(tab);
      await queryStore.executeTabSql(tab.id, rebuildHiddenKeySort ? baseSql : tab.resultSortedSql, {
        ...activeQueryTargetOptions(tab),
        ...refreshOptions,
        resultBaseSql: baseSql,
        replaceActiveResultInGroup: true,
        ...(rebuildHiddenKeySort
          ? {
              querySort: {
                resultColumns: sortColumns.resultColumns,
                columnIndex: sortColumns.columnIndex,
                column: tab.resultSortColumn!,
                direction: tab.resultSortDirection!,
              },
            }
          : { resultSortedSql: tab.resultSortedSql }),
        preserveResultDuringExecution: true,
        preserveTotalRowCountDuringExecution: true,
      });
      return;
    }
    if (sql?.trim()) {
      const hasMultiResults = tab.mode === "query" && (tab.results?.length ?? 0) > 1;
      await queryStore.executeTabSql(tab.id, sql, {
        ...(tab.mode === "query" ? activeQueryTargetOptions(tab) : {}),
        ...refreshOptions,
        resultBaseSql: sql,
        resultSortedSql: undefined,
        preserveResultDuringExecution: true,
        ...(hasMultiResults ? { replaceActiveResultInGroup: true, preserveActiveResultIndex: true } : {}),
      });
      reapplyLocalSortAfterRefresh(tab);
      return;
    }
    if (tab.mode === "query" && (tab.results?.length ?? 0) > 1 && !(await allowResultGroupReload(tab, intent))) {
      return;
    }
    await queryStore.executeCurrentTab();
  }

  async function onPaginate(tabId: string | undefined, offset: number, limit: number, whereInput?: string, orderBy?: string, appendRequested = false, queryResultMaxRowsOverride?: number) {
    const tab = resolveActionTab(tabId);
    if (!tab) return;
    const appendResult = (appendRequested || settingsStore.editorSettings.infiniteScroll) && offset > 0 && offset === tab.result?.rows.length;
    const appendOptions = appendResult
      ? {
          appendResult: {
            maxRows: appendRequested ? MAX_QUERY_RESULT_MAX_ROWS : continuousQueryResultMaxRows(settingsStore.editorSettings.queryResultMaxRowsEnabled, settingsStore.editorSettings.queryResultMaxRows),
          },
        }
      : {};
    if (tab.mode !== "data") {
      const sortColumns = visibleQuerySortColumns(tab.result?.columns ?? [], tab.result?.hidden_column_indexes, tab.resultSortColumnIndex ?? -1);
      const hasDatabaseSort = !!tab.result?.hidden_column_indexes?.length && tab.resultSortMode === "database" && !!tab.resultSortDirection && !!tab.resultSortColumn && !!sortColumns;
      const baseSql = hasDatabaseSort ? queryResultBaseSql(tab) : queryResultExecutionSql(tab);
      if (!baseSql.trim()) return;
      const expectedNextOffset = appendResult ? tab.result?.rows.length : (tab.resultPageOffset ?? 0) + (tab.resultPageLimit ?? limit);
      const continuesResultSession = appendResult ? offset === expectedNextOffset : offset === expectedNextOffset && limit === tab.resultPageLimit;
      const sessionId = tab.result?.has_more && tab.result?.session_id && continuesResultSession ? tab.result.session_id : undefined;
      const resultBaseSql = queryResultBaseSql(tab);
      const executePage = (pageOffset: number, pageSessionId?: string, retainDisplayedResult = false) =>
        queryStore.executeTabSql(tab.id, baseSql, {
          ...activeQueryTargetOptions(tab),
          ...refreshActiveResultRunOptions(tab),
          resultBaseSql,
          resultSortedSql: tab.resultSortedSql,
          ...(hasDatabaseSort
            ? {
                querySort: {
                  resultColumns: sortColumns.resultColumns,
                  columnIndex: sortColumns.columnIndex,
                  column: tab.resultSortColumn!,
                  direction: tab.resultSortDirection!,
                },
              }
            : {}),
          pagination: { offset: pageOffset, limit, sessionId: pageSessionId, clientSessionId: pageSessionId ? tab.resultClientSessionId : undefined },
          ...(queryResultMaxRowsOverride !== undefined ? { queryResultMaxRowsOverride } : {}),
          ...appendOptions,
          preserveResultDuringExecution: true,
          preserveTotalRowCountDuringExecution: true,
          replaceActiveResultInGroup: true,
          ...(retainDisplayedResult ? { retainDisplayedResult: true } : {}),
        });
      const executionTarget = queryStore.activeResultExecutionTarget(tab.id);
      const executionConnection = connectionStore.getConfig(executionTarget?.connectionId ?? tab.connectionId);
      const effectiveDbType = effectiveDatabaseTypeForConnection(executionConnection);
      const usesElasticsearchCursor = effectiveDbType === "elasticsearch" || effectiveDbType === "easysearch";

      // Elasticsearch search_after has no random page access, so every missing
      // cursor must be fetched in order. This workaround still sends one ES
      // request per skipped page (page 1 -> 101 sends 100 requests);
      // retainDisplayedResult only hides those intermediate pages from the UI.
      const currentResultSessionId = tab.resultSessionId ?? tab.result?.session_id;
      if (usesElasticsearchCursor && tab.result?.has_more === true && !appendResult && typeof expectedNextOffset === "number" && limit === tab.resultPageLimit && currentResultSessionId) {
        let nextOffset = expectedNextOffset;
        let nextSessionId: string | undefined = currentResultSessionId;
        const currentPage = Math.floor(nextOffset / limit);
        const targetPage = Math.floor(offset / limit) + 1;
        const totalRequests = elasticsearchCursorPageJumpRequestCount(currentPage, targetPage);
        const jumpProgress =
          totalRequests > 1
            ? {
                completedRequests: 0,
                totalRequests,
                targetPage,
              }
            : undefined;
        if (jumpProgress) {
          tab.resultPageJumpProgress = jumpProgress;
        }
        const activeJumpProgress = tab.resultPageJumpProgress;
        const executeCursorPage = async (pageOffset: number, pageSessionId?: string, retainDisplayedResult = false) => {
          await executePage(pageOffset, pageSessionId, retainDisplayedResult);
          if (activeJumpProgress) {
            activeJumpProgress.completedRequests += 1;
          }
        };

        try {
          if (offset < nextOffset) {
            await executeCursorPage(0, undefined, offset !== 0);
            if (offset === 0) {
              return;
            }
            const restartedTab = activeTab.value;
            if (restartedTab?.id !== tab.id) {
              return;
            }
            nextOffset = limit;
            nextSessionId = restartedTab.resultSessionId;
          }
          while (nextOffset < offset) {
            if (!nextSessionId) {
              return;
            }
            await executeCursorPage(nextOffset, nextSessionId, true);
            const advancedTab = activeTab.value;
            if (advancedTab?.id !== tab.id) {
              return;
            }
            nextOffset += limit;
            nextSessionId = advancedTab.resultSessionId;
          }
          if (nextOffset === offset && nextSessionId) {
            await executeCursorPage(offset, nextSessionId);
            return;
          }
        } finally {
          if (tab.resultPageJumpProgress === activeJumpProgress) {
            tab.resultPageJumpProgress = undefined;
          }
        }
      }

      await executePage(offset, sessionId);
      return;
    }

    if (!tableMetaForDataTab(tab)) return;
    tab.whereInput = whereInput ?? "";
    const resolvedOrderBy = orderBy ?? combineDataGridOrderByInputs(tab.orderByInput, tab.structuredOrderByInput);
    const sql = await buildTableSql(tab, {
      limit,
      offset,
      whereInput,
      orderBy: resolvedOrderBy,
      previewPageSize: tableDataPreviewRowBudget({
        limit,
        offset,
        expectedTotalRows: tab.resultTotalRowCount,
        loadedRowCount: tab.result?.rows.length ?? 0,
      }),
    });
    queryStore.updateSql(tab.id, sql);
    const expectedNextOffset = appendResult ? tab.result?.rows.length : (tab.resultPageOffset ?? 0) + (tab.resultPageLimit ?? limit);
    const continuesResultSession = offset === expectedNextOffset && limit === tab.resultPageLimit;
    const connection = useConnectionStore().getConfig(tab.connectionId);
    const sessionId = usesAgentCursorForTableData(connection?.db_type, connection?.driver_profile) && tab.result?.has_more && tab.result.session_id && continuesResultSession ? tab.result.session_id : undefined;
    const reloadOptions = {
      pagination: { offset, limit, sessionId, clientSessionId: sessionId ? tab.resultClientSessionId : undefined },
      ...appendOptions,
      preserveResultDuringExecution: true,
      preserveTotalRowCountDuringExecution: true,
    };
    // Loads without a locator keep the original execution path; only locator loads use the degraded wrapper (#12647).
    if (sql.includes("__DBX_ROWID")) {
      await executeTableDataSqlWithRowIdFallback(tab, sql, reloadOptions, () =>
        buildTableSql(tab, {
          limit,
          offset,
          whereInput,
          orderBy: resolvedOrderBy,
          includeRowId: false,
          previewPageSize: tableDataPreviewRowBudget({
            limit,
            offset,
            expectedTotalRows: tab.resultTotalRowCount,
            loadedRowCount: tab.result?.rows.length ?? 0,
          }),
        }),
      );
    } else {
      await queryStore.executeTabSql(tab.id, sql, reloadOptions);
    }
  }

  async function onSort(tabId: string | undefined, column: string, columnIndex: number, direction: "asc" | "desc" | null, whereInput?: string, mode: DataGridSortMode = "database", effectiveOrderBy?: string) {
    const tab = resolveActionTab(tabId);
    if (!tab) return;
    tab.resultSortColumn = direction ? column : undefined;
    tab.resultSortColumnIndex = direction ? columnIndex : undefined;
    tab.resultSortDirection = direction ?? undefined;
    tab.resultSortMode = direction ? mode : undefined;

    if (mode === "local") {
      if (tab.mode === "data") {
        tab.whereInput = whereInput ?? "";
        tab.orderByInput = undefined;
        tab.structuredOrderByInput = undefined;
      }
      queryStore.sortTabResultLocally(tab.id, column, columnIndex, direction);
      return;
    }

    if (tab.mode === "data") {
      if (!tableMetaForDataTab(tab)) return;
      tab.whereInput = whereInput ?? "";
      const config = connectionStore.getConfig(tab.connectionId);
      const quotedColumn = quoteIdent(tab, column);
      const headerOrderBy = direction ? `${config?.db_type === "neo4j" ? `n.${quotedColumn}` : quotedColumn} ${direction.toUpperCase()}` : undefined;
      const orderBy = effectiveOrderBy === undefined ? headerOrderBy : effectiveOrderBy.trim() || undefined;
      const limit = tableDataPageLimit(tab);
      const pagination = { limit, offset: 0 };
      // DataGrid already wrote the sort back to the tab via update:orderByInput/update:structuredOrderByInput before emit("sort");
      // writing headerOrderBy here too would keep the same sort in two fields,
      // duplicated when merged on refresh/tab restore (#16782/#16758). Only legacy calls without sort state fall back.
      if (effectiveOrderBy === undefined) tab.orderByInput = headerOrderBy;
      const sql = await buildTableSql(tab, { orderBy, whereInput, limit, offset: pagination.offset });
      queryStore.updateSql(tab.id, sql);
      const sortOptions = {
        pagination,
        preserveResultDuringExecution: true,
        preserveTotalRowCountDuringExecution: true,
      };
      // Degradation when the server rejects the row locator (Greenplum AO tables / views, #14922):
      // same contract as reload/paging: after a sort with a locator fails, retry once without it,
      // so the table can still be sorted and browsed (read-only); only success remembers the connection.
      if (sql.includes("__DBX_ROWID")) {
        await executeTableDataSqlWithRowIdFallback(tab, sql, sortOptions, () => buildTableSql(tab, { orderBy, whereInput, limit, offset: pagination.offset, includeRowId: false }));
      } else {
        await queryStore.executeTabSql(tab.id, sql, sortOptions);
      }
      return;
    }

    const baseSql = queryResultBaseSql(tab);
    if (!baseSql.trim()) return;
    const pagination = resultSortPagination(tab);

    if (!direction) {
      await queryStore.executeTabSql(tab.id, baseSql, {
        ...activeQueryTargetOptions(tab),
        ...refreshActiveResultRunOptions(tab),
        resultBaseSql: baseSql,
        resultSortedSql: undefined,
        ...(pagination ? { pagination } : {}),
        preserveResultDuringExecution: true,
        preserveTotalRowCountDuringExecution: true,
        replaceActiveResultInGroup: true,
      });
      return;
    }

    const executionTarget = queryStore.activeResultExecutionTarget(tab.id);
    const config = connectionStore.getConfig(executionTarget?.connectionId ?? tab.connectionId);
    if (effectiveDatabaseTypeForConnection(config) === "mongodb") {
      const sortedSql = applyMongoFindSort(baseSql, column, direction);
      if (!sortedSql) {
        toast(t("grid.sortUnsupported"), 5000);
        return;
      }
      // Sorting only applies to the current result set and reaches paging/refresh/export via resultSortedSql;
      // never write it back to the editor, or it overwrites multi-statement scripts in the SQL Library (#16040).
      await queryStore.executeTabSql(tab.id, sortedSql, {
        ...activeQueryTargetOptions(tab),
        ...refreshActiveResultRunOptions(tab),
        resultBaseSql: baseSql,
        resultSortedSql: sortedSql,
        ...(pagination ? { pagination } : {}),
        preserveResultDuringExecution: true,
        preserveTotalRowCountDuringExecution: true,
        replaceActiveResultInGroup: true,
      });
      return;
    }

    const sortColumns = visibleQuerySortColumns(tab.result?.columns ?? [], tab.result?.hidden_column_indexes, columnIndex);
    if (!sortColumns) {
      toast(t("grid.sortUnsupported"), 5000);
      return;
    }
    if (!tab.result?.hidden_column_indexes?.length) {
      const built = await api.buildSortedQuerySql({
        originalSql: baseSql,
        databaseType: effectiveDatabaseTypeForConnection(config),
        resultColumns: sortColumns.resultColumns,
        columnIndex: sortColumns.columnIndex,
        column,
        direction,
        tieBreakerColumnIndexes: primaryKeyTieBreakerIndexes(tab.querySourceColumns?.length === sortColumns.resultColumns.length ? tab.querySourceColumns : sortColumns.resultColumns, tab.tableMeta?.primaryKeys),
        identifierQuote: connectionStore.connectionIdentifierQuote?.(executionTarget?.connectionId ?? tab.connectionId),
      });
      if (!built.ok || !built.sql) {
        toast(t("grid.sortUnsupported"), 5000);
        return;
      }
      await queryStore.executeTabSql(tab.id, built.sql, {
        ...activeQueryTargetOptions(tab),
        ...refreshActiveResultRunOptions(tab),
        resultBaseSql: baseSql,
        resultSortedSql: built.sql,
        ...(pagination ? { pagination } : {}),
        preserveResultDuringExecution: true,
        preserveTotalRowCountDuringExecution: true,
        replaceActiveResultInGroup: true,
      });
      return;
    }
    await queryStore.executeTabSql(tab.id, baseSql, {
      ...activeQueryTargetOptions(tab),
      ...refreshActiveResultRunOptions(tab),
      resultBaseSql: baseSql,
      querySort: {
        resultColumns: sortColumns.resultColumns,
        columnIndex: sortColumns.columnIndex,
        column,
        direction,
      },
      ...(pagination ? { pagination } : {}),
      preserveResultDuringExecution: true,
      preserveTotalRowCountDuringExecution: true,
      replaceActiveResultInGroup: true,
    });
  }

  return { onExecuteSql, onReloadData, onPaginate, onSort };
}
