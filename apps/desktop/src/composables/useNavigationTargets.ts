import * as api from "@/lib/backend/api";
import { connectionObjectTreeNodeSchema, effectiveDatabaseTypeForConnection, metadataSchemaForConnection } from "@/lib/database/jdbcDialect";
import { canPreviewOracleTable, createTablePreview, invalidateTableMetadataCache, loadTableMetadata, type TablePreviewMetadata, type TableMetadataLoadResult } from "@/lib/metadata/tableMetadataCache";
import { canApplyDataTabMetadata, canReuseActiveMongoTab, type DataTabReuseMode } from "@/lib/sidebar/dataTabOpenPolicy";
import { isNoSnapshotErrorResult, isQueryExecutionErrorResult } from "@/lib/query/queryResultError";
import { buildTableSelectSql, requiresEagerTableMetadataForDataOpen } from "@/lib/table/tableSelectSql";
import { loadTableDataQueryDefaults, removeTableDataQueryDefaults, shouldRetryWithoutTableDataQueryDefaults } from "@/lib/table/tableDataQueryDefaults";
import { resolveTableDefaultSort, applyTableDefaultSortResult } from "@/lib/table/tableDefaultSort";
import { tableDataLargeValuePreviewOptions } from "@/lib/dataGrid/dataGridLargeValues";
import { editableRowIdentifierColumns, isViewTableType, physicalTablePrimaryKeys, postgresTupleLocatorUnsupportedEngine, shouldIncludeSyntheticRowId } from "@/lib/table/tableEditing";
import { markRowIdLocatorUnsupportedForError, queryResultErrorText, rowIdLocatorTableKey, rowIdLocatorUnsupported, shouldKeepRowIdLocatorDisabled, shouldRetryWithoutRowIdLocator } from "@/lib/table/tableRowIdSupport";
import { tableOpenPageLimit } from "@/lib/table/tableOpenPageLimit";
import { uuid } from "@/lib/common/utils";
import { beginDataTabNavigation, endDataTabNavigation, isCurrentDataTabNavigation } from "@/lib/tabs/dataTabNavigationGeneration";
import { useSidebarDataOpenRuntime } from "@/composables/useSidebarDataOpenRuntime";
import { useConnectionStore } from "@/stores/connectionStore";
import { useQueryStore } from "@/stores/queryStore";
import { useSettingsStore } from "@/stores/settingsStore";
import type { ColumnInfo, TableInfoTab } from "@/types/database";

export type NavigationTarget = {
  connectionId: string;
  database: string;
  catalog?: string;
  schema?: string;
  tableName: string;
  tableType?: string;
  comment?: string | null;
  columnName?: string;
  whereInput?: string;
  /** Database search: open the structure editor instead of a data preview. */
  searchScope?: "data" | "structure";
};

export interface NavigationOpenOptions {
  // Called once the selected tab has its target identity, before loading data.
  onOpened?: (tabId: string) => void;
  // Guards selection only; background loading uses the tab execution generation.
  isCurrent?: () => boolean;
}

function openMongoCollectionTarget(target: NavigationTarget, reuseMode: DataTabReuseMode) {
  const connectionStore = useConnectionStore();
  const queryStore = useQueryStore();
  connectionStore.activeConnectionId = target.connectionId;
  const tabTitle = `${target.database}.${target.tableName}`;
  const sameCollectionTab = reuseMode === "always-new" ? undefined : queryStore.tabs.find((tab) => tab.mode === "mongo" && tab.connectionId === target.connectionId && tab.database === target.database && tab.sql === target.tableName);
  const activeTab = queryStore.tabs.find((tab) => tab.id === queryStore.activeTabId);
  const reusableActiveTab = reuseMode === "active-tab" && !sameCollectionTab && canReuseActiveMongoTab(activeTab, target) ? activeTab : undefined;
  const reusableTab = sameCollectionTab ?? reusableActiveTab;
  const tabId = reusableTab?.id ?? queryStore.createTab(target.connectionId, target.database, tabTitle, "mongo", undefined, undefined, undefined, { forceNew: true });
  if (reusableTab) {
    queryStore.switchTab(tabId);
    reusableTab.title = tabTitle;
  }
  queryStore.updateSql(tabId, target.tableName);
  queryStore.setTableMeta(tabId, {
    database: target.database,
    tableName: target.tableName,
    tableType: target.tableType || "TABLE",
    columns: [],
    primaryKeys: [],
  });
  return tabId;
}

async function openTableTarget(target: NavigationTarget, options: NavigationOpenOptions & { tableInfoTab?: TableInfoTab } = {}) {
  const connectionStore = useConnectionStore();
  const queryStore = useQueryStore();
  const settingsStore = useSettingsStore();

  if (options.isCurrent?.() === false) return;

  connectionStore.activeConnectionId = target.connectionId;
  const config = connectionStore.getConfig(target.connectionId);
  if (config?.db_type === "mongodb") {
    const tabId = openMongoCollectionTarget(target, settingsStore.editorSettings.dataTabReuseMode);
    options.onOpened?.(tabId);
    return;
  }
  const tableSchema = connectionObjectTreeNodeSchema(config, target.database, target.schema);
  const savedQuery = target.whereInput === undefined ? loadTableDataQueryDefaults({ ...target, schema: tableSchema }) : undefined;
  const savedOrderBy = settingsStore.editorSettings.dataGridOrderByVisible === false ? undefined : savedQuery?.orderBy;
  const whereInput = target.whereInput ?? savedQuery?.whereInput;
  const pageLimit = tableOpenPageLimit(settingsStore.editorSettings.tableOpenPageSize, { connectionId: target.connectionId, database: target.database, catalog: target.catalog, schema: tableSchema, tableName: target.tableName });
  const tabTitle = target.catalog ? `${target.catalog}.${tableSchema || target.database}.${target.tableName}` : tableSchema ? `${tableSchema}.${target.tableName}` : target.tableName;
  if (config?.db_type === "qdrant" || config?.db_type === "milvus" || config?.db_type === "weaviate" || config?.db_type === "chromadb") {
    await connectionStore.ensureConnected(target.connectionId);
    if (options.isCurrent?.() === false) return;
    const tabId = queryStore.createTab(target.connectionId, target.database || "default", tabTitle, "vector");
    queryStore.updateSql(tabId, target.tableName);
    options.onOpened?.(tabId);
    return;
  }
  const tabId = queryStore.createTab(target.connectionId, target.database, tabTitle, "data", tableSchema, undefined, undefined, { forceNew: true });
  const targetTab = queryStore.tabs.find((tab) => tab.id === tabId);
  if (targetTab) {
    targetTab.tableInfoTab = options.tableInfoTab;
    targetTab.tableComment = target.comment;
  }
  // Stamp the new table identity synchronously so SQL rebuilds (refresh,
  // filters, row count) never read a stale tableMeta from a reused tab or
  // fall back to parsing the schema-qualified tab title (issue #3613).
  queryStore.setTableMeta(tabId, {
    schema: tableSchema,
    catalog: target.catalog,
    database: target.database,
    tableName: target.tableName,
    tableType: target.tableType ?? "TABLE",
    columns: [],
    primaryKeys: [],
  });
  // The placeholder identity has no known row identifier: until real metadata lands (setTableMeta after getColumns succeeds below),
  // editing/saving stays disabled so the whole-row WHERE save path isn't briefly available if the data query returns first (#3727)
  if (targetTab) targetTab.tableMetaPending = true;
  // Invalidate the old execution generation immediately: in-flight executeTabSql results from the old navigation are matched
  // by executionId, and only setting isExecuting doesn't replace executionId, so old results could still land in this tab.
  // preparationId also takes part in isCurrentTarget: clicking Stop during preparation clears
  // executionId, and later async returns must not start the query (same pattern as refreshPreparationId)
  const preparationId = uuid();
  queryStore.setExecutingWithId(tabId, preparationId);
  // Sidebar openData may take over the same tab: after every async return check that (1) this
  // navigation is still the tab's latest generation, (2) no other flow has pointed the tab at a different
  // target, and (3) the preparation executionId hasn't been cleared by stop/takeover. Otherwise a late old request would
  // overwrite new target B's placeholder with A's metadata and clear pending, leaving results from B written against
  // target A
  const navigationToken = beginDataTabNavigation(tabId);
  const isCurrentTarget = () =>
    isCurrentDataTabNavigation(tabId, navigationToken) &&
    canApplyDataTabMetadata(
      queryStore.tabs.find((tab) => tab.id === tabId),
      {
        connectionId: target.connectionId,
        database: target.database,
        schema: tableSchema,
        catalog: target.catalog,
        tableName: target.tableName,
      },
    );
  // Only valid before the first executeTabSql: executeTabSql replaces executionId and clears it when done,
  // after which landing points (metadata/fallback) go back to isCurrentTarget.
  // isCancelling must be checked too: a stop request sets isCancelling synchronously and only clears executionId
  // once cancelQuery returns — the preparation flow must not start a query in that window
  const isPreparationCurrent = () => {
    const currentTab = queryStore.tabs.find((tab) => tab.id === tabId);
    return isCurrentTarget() && currentTab?.executionId === preparationId && !currentTab.isCancelling;
  };
  // Distinguishes the outer catch: during preparation (before the first executeTabSql) a reject uses
  // isPreparationCurrent — late errors after stop/takeover must not be written; after the first execution
  // preparationId normally expires and isCurrentTarget applies again, so real errors are still shown
  let firstExecuteStarted = false;
  options.onOpened?.(tabId);

  try {
    await connectionStore.ensureConnected(target.connectionId);
    if (!isPreparationCurrent()) return;
    if (!config) throw new Error("Connection config not found");
    const metadataGenerationAtStart = connectionStore.metadataGenerationFor(target.connectionId, target.database);
    const isCurrentGeneration = () => connectionStore.metadataGenerationFor(target.connectionId, target.database) === metadataGenerationAtStart;
    const effectiveDbType = effectiveDatabaseTypeForConnection(config);
    const identifierQuote = connectionStore.connectionIdentifierQuote?.(target.connectionId);
    const querySchema = metadataSchemaForConnection(config, target.database, tableSchema);
    const targetTableType = target.tableType ?? "TABLE";
    if (config.db_type === "neo4j") {
      const columns = await api.getColumns(target.connectionId, target.database, querySchema, target.tableName);
      const primaryKeys = editableRowIdentifierColumns(effectiveDbType, columns, undefined, targetTableType);
      const defaultSort = resolveTableDefaultSort(settingsStore.editorSettings, effectiveDbType, physicalTablePrimaryKeys(columns), identifierQuote);
      const sql = await buildTableSelectSql({
        databaseType: effectiveDbType,
        driverProfile: config.driver_profile,
        serverVersion: connectionStore.getConfig(target.connectionId)?.database_info?.productVersion,
        identifierQuote,
        schema: tableSchema,
        catalog: target.catalog,
        database: target.database,
        tableName: target.tableName,
        includeDatabaseName: settingsStore.editorSettings.generateSqlIncludeDatabaseName,
        guardUnboundedScan: true,
        tableType: targetTableType,
        columns: columns.map((column) => column.name),
        primaryKeys,
        orderBy: savedOrderBy ?? defaultSort.orderBy,
        whereInput,
        limit: pageLimit,
      });
      if (!isPreparationCurrent() || !isCurrentGeneration()) return;
      queryStore.updateSql(tabId, sql);
      queryStore.setTableMeta(tabId, {
        catalog: target.catalog,
        database: target.database,
        schema: tableSchema,
        tableName: target.tableName,
        tableType: targetTableType,
        columns,
        primaryKeys,
      });
      firstExecuteStarted = true;
      if (targetTab) {
        if (savedQuery?.whereInput) targetTab.whereInput = savedQuery.whereInput;
        targetTab.orderByInput = savedOrderBy ?? defaultSort.orderBy;
      }
      await queryStore.executeTabSql(tabId, sql, { pagination: { limit: pageLimit, offset: 0 } });
      // The saved default filter/sort failed with the first query (column dropped/renamed, schema drift): mirror #12647's
      // fallback contract — clear the stale defaults and retry once without them so the table still opens
      if (savedQuery && isCurrentTarget() && shouldRetryWithoutTableDataQueryDefaults(savedQuery, queryStore.tabs.find((tab) => tab.id === tabId)?.result)) {
        removeTableDataQueryDefaults({ ...target, schema: tableSchema });
        const plainSql = await buildTableSelectSql({
          databaseType: effectiveDbType,
          driverProfile: config.driver_profile,
          serverVersion: connectionStore.getConfig(target.connectionId)?.database_info?.productVersion,
          identifierQuote,
          schema: tableSchema,
          catalog: target.catalog,
          database: target.database,
          tableName: target.tableName,
          includeDatabaseName: settingsStore.editorSettings.generateSqlIncludeDatabaseName,
          guardUnboundedScan: true,
          tableType: targetTableType,
          columns: columns.map((column) => column.name),
          primaryKeys,
          orderBy: defaultSort.orderBy,
          limit: pageLimit,
        });
        if (!isPreparationCurrent() || !isCurrentGeneration()) return;
        queryStore.updateSql(tabId, plainSql);
        if (targetTab) {
          targetTab.whereInput = undefined;
          targetTab.orderByInput = defaultSort.orderBy;
        }
        await queryStore.executeTabSql(tabId, plainSql, { pagination: { limit: pageLimit, offset: 0 } });
      }
      if (!savedOrderBy && isCurrentTarget() && targetTab) applyTableDefaultSortResult(targetTab, defaultSort, queryStore.sortTabResultLocally);
      return;
    }
    const metadataRequest = {
      connectionId: target.connectionId,
      database: target.database,
      schema: querySchema,
      tableName: target.tableName,
      tableType: targetTableType,
      databaseType: effectiveDbType ?? config.db_type,
      driverProfile: config.driver_profile || config.db_type,
      catalog: target.catalog,
    };
    let eagerMetadata: TableMetadataLoadResult | undefined;
    let pendingMetadata: Promise<TableMetadataLoadResult> | undefined;
    let firstPage: TablePreviewMetadata | undefined;
    const sortMode = settingsStore.editorSettings.tableOpenSortMode ?? "none";
    if (requiresEagerTableMetadataForDataOpen(effectiveDbType) || sortMode !== "none") {
      try {
        const preview = canPreviewOracleTable(config, effectiveDbType, targetTableType, sortMode, whereInput, savedQuery?.orderBy) ? createTablePreview(effectiveDbType, () => isPreparationCurrent() && isCurrentGeneration()) : undefined;
        const loading = loadTableMetadata({ ...metadataRequest, onColumnsReady: preview?.onColumnsReady });
        const ready = preview ? await Promise.race([loading, preview.ready]) : await loading;
        if ("metadata" in ready) eagerMetadata = ready;
        else {
          firstPage = ready;
          pendingMetadata = loading;
        }
      } catch (error) {
        // Metadata is needed for optional default sorting, but it must not
        // prevent the data preview from opening. The later metadata refresh
        // keeps the tab pending for edits and can retry independently.
        console.warn("[Dataz] unable to preload table metadata for default sort", error);
      }
    }
    const eagerColumns = firstPage?.columns ?? eagerMetadata?.metadata.columns ?? [];
    const eagerPrimaryKeys = firstPage?.primaryKeys ?? eagerMetadata?.metadata.primaryKeys ?? [];
    const locatorTableKey = rowIdLocatorTableKey(target.connectionId, target.database, tableSchema, target.catalog, target.tableName);
    const eagerTableType = effectiveDbType === "postgres" ? (eagerMetadata?.metadata.tableType ?? targetTableType) : targetTableType;
    const eagerIncludeRowId = Boolean(eagerMetadata) && shouldIncludeSyntheticRowId(effectiveDbType, eagerPrimaryKeys, eagerTableType, eagerMetadata?.metadata.accessMethod) && !rowIdLocatorUnsupported(target.connectionId, locatorTableKey) && !postgresTupleLocatorUnsupportedEngine(config);
    const defaultSort = resolveTableDefaultSort(settingsStore.editorSettings, effectiveDbType, physicalTablePrimaryKeys(eagerColumns, eagerMetadata?.metadata.indexes, effectiveDbType), identifierQuote);
    const tableSelectSqlOptions = {
      databaseType: effectiveDbType,
      driverProfile: config.driver_profile,
      serverVersion: connectionStore.getConfig(target.connectionId)?.database_info?.productVersion,
      identifierQuote,
      schema: tableSchema,
      catalog: target.catalog,
      database: target.database,
      tableName: target.tableName,
      includeDatabaseName: settingsStore.editorSettings.generateSqlIncludeDatabaseName,
      tableType: eagerTableType,
      columns: eagerColumns.map((column) => column.name),
      primaryKeys: eagerPrimaryKeys,
      includeRowId: eagerIncludeRowId,
      orderBy: savedOrderBy ?? defaultSort.orderBy,
      ...tableDataLargeValuePreviewOptions(effectiveDbType, eagerColumns, eagerPrimaryKeys, pageLimit, config.db_type === "jdbc"),
      whereInput,
      limit: pageLimit,
    };
    const sql = await buildTableSelectSql(tableSelectSqlOptions);
    if (!isPreparationCurrent() || !isCurrentGeneration()) return;
    queryStore.updateSql(tabId, sql);
    if (!firstPage)
      queryStore.setTableMeta(tabId, {
        schema: tableSchema,
        catalog: target.catalog,
        database: target.database,
        tableName: target.tableName,
        tableType: targetTableType,
        columns: eagerColumns,
        primaryKeys: eagerPrimaryKeys,
      });
    firstExecuteStarted = true;
    // Cancel-count snapshot: isCancelling is transient (cleared when cancel fails or the query finishes first);
    // comparing counts identifies "user requested stop during execution" across the executeTabSql lifecycle
    const cancelCountBeforeExecute = queryStore.tabs.find((tab) => tab.id === tabId)?.cancelRequestCount ?? 0;
    if (targetTab) {
      if (savedQuery?.whereInput) targetTab.whereInput = savedQuery.whereInput;
      targetTab.orderByInput = savedOrderBy ?? defaultSort.orderBy;
    }
    await queryStore.executeTabSql(tabId, sql, { pagination: { limit: pageLimit, offset: 0 }, ...(firstPage ? { tablePreviewMetadata: firstPage } : {}) });
    if (!isCurrentTarget()) return;
    // If the first query was stopped/failed (executeTabSql reports it as an Error result, not a throw),
    // don't automatically start a second query (synthetic row-id/TDengine re-query) — the user
    // stopped the query and the flow must not rerun it for them; metadata landing is unaffected
    const tabAfterFirstExecute = queryStore.tabs.find((tab) => tab.id === tabId);
    const firstResult = tabAfterFirstExecute?.result;
    const cancelRequestedDuringExecute = (tabAfterFirstExecute?.cancelRequestCount ?? 0) > cancelCountBeforeExecute;
    const firstQueryFailed = cancelRequestedDuringExecute || tabAfterFirstExecute?.isCancelling === true || (firstResult !== undefined && isQueryExecutionErrorResult(firstResult));
    if (!savedOrderBy && !firstQueryFailed && targetTab) applyTableDefaultSortResult(targetTab, defaultSort, queryStore.sortTabResultLocally);
    // The engine rejects the synthetic row locator (PG-compatible engines without system columns, like Hologres, reject tableoid/
    // ctid/xmin, #12647): if the first query with __DBX_ROWID fails, retry once without the locator
    // so the table still opens (read-only); on success remember the connection and skip the locator on later opens.
    // Same fallback contract as the sidebar open / data tab refresh paths; no retry when the user stopped it.
    if (!cancelRequestedDuringExecute && tabAfterFirstExecute?.isCancelling !== true && shouldRetryWithoutRowIdLocator(sql, firstResult)) {
      const fallbackSql = await buildTableSelectSql({ ...tableSelectSqlOptions, includeRowId: false });
      if (!isCurrentTarget() || !isCurrentGeneration()) return;
      queryStore.updateSql(tabId, fallbackSql);
      await queryStore.executeTabSql(tabId, fallbackSql, { pagination: { limit: pageLimit, offset: 0 } });
      if (!isCurrentTarget()) return;
      const retryTab = queryStore.tabs.find((tab) => tab.id === tabId);
      if (shouldKeepRowIdLocatorDisabled(retryTab?.result)) markRowIdLocatorUnsupportedForError(target.connectionId, locatorTableKey, queryResultErrorText(firstResult));
    }
    // The saved default filter/sort failed with the first query (column dropped/renamed, schema drift): mirror
    // #12647's fallback contract — clear the stale defaults and retry once without them so the table still opens;
    // no retry when the user stopped it (same cancel check as the row-locator fallback above).
    if (!cancelRequestedDuringExecute && tabAfterFirstExecute?.isCancelling !== true && shouldRetryWithoutTableDataQueryDefaults(savedQuery, firstResult)) {
      removeTableDataQueryDefaults({ ...target, schema: tableSchema });
      const plainSql = await buildTableSelectSql({ ...tableSelectSqlOptions, whereInput: undefined, orderBy: defaultSort.orderBy });
      if (!isCurrentTarget() || !isCurrentGeneration()) return;
      queryStore.updateSql(tabId, plainSql);
      if (targetTab) {
        targetTab.whereInput = undefined;
        targetTab.orderByInput = defaultSort.orderBy;
      }
      await queryStore.executeTabSql(tabId, plainSql, { pagination: { limit: pageLimit, offset: 0 } });
    }
    // executeTabSql surfaces query failures as an "Error" result instead of throwing.
    // A snapshot-less lake table fails the data preview above but its metadata still
    // reads fine — retry with LIMIT 0 so the user sees the table structure (columns +
    // empty grid) rather than a cryptic server error. The flag also skips the
    // synthetic-row-id re-query below, which is another data read that would fail
    // the same way on a snapshot-less table.
    const fellBackToLimitZero = isNoSnapshotErrorResult(queryStore.tabs.find((tab) => tab.id === tabId)?.result);
    if (fellBackToLimitZero) {
      const emptySql = await buildTableSelectSql({
        databaseType: effectiveDbType,
        driverProfile: config.driver_profile,
        serverVersion: connectionStore.getConfig(target.connectionId)?.database_info?.productVersion,
        identifierQuote,
        schema: tableSchema,
        catalog: target.catalog,
        database: target.database,
        tableName: target.tableName,
        includeDatabaseName: settingsStore.editorSettings.generateSqlIncludeDatabaseName,
        guardUnboundedScan: true,
        tableType: targetTableType,
        whereInput,
        limit: 0,
      });
      if (!isCurrentTarget()) return;
      queryStore.updateSql(tabId, emptySql);
      await queryStore.executeTabSql(tabId, emptySql, { pagination: { limit: pageLimit, offset: 0 } });
      if (!isCurrentTarget()) return;
    }
    try {
      // Reuse the shared table metadata cache (30s TTL + in-flight dedup)
      const { metadata } = await (pendingMetadata ?? loadTableMetadata(metadataRequest));
      const columns = metadata.columns;
      const primaryKeys = metadata.primaryKeys;
      // The tab may have been reused for another target during the async window: old metadata must not land
      // or clear the new target's pending state
      if (!isCurrentTarget() || !isCurrentGeneration()) return;
      const resolvedTableType = effectiveDbType === "postgres" ? (metadata.tableType ?? targetTableType) : targetTableType;
      const useRowId = shouldIncludeSyntheticRowId(effectiveDbType, primaryKeys, resolvedTableType, metadata.accessMethod) && !rowIdLocatorUnsupported(target.connectionId, locatorTableKey) && !postgresTupleLocatorUnsupportedEngine(connectionStore.getConfig(target.connectionId));
      queryStore.setTableMeta(tabId, {
        schema: tableSchema,
        catalog: target.catalog,
        database: target.database,
        tableName: target.tableName,
        tableType: resolvedTableType,
        columns,
        primaryKeys,
        ...(metadata.accessMethod ? { accessMethod: metadata.accessMethod } : {}),
      });
      if (!fellBackToLimitZero && !firstQueryFailed && ((useRowId && !eagerIncludeRowId) || config.db_type === "tdengine")) {
        const postMetaSqlOptions = {
          databaseType: effectiveDbType,
          driverProfile: config.driver_profile,
          serverVersion: connectionStore.getConfig(target.connectionId)?.database_info?.productVersion,
          identifierQuote,
          schema: tableSchema,
          catalog: target.catalog,
          database: target.database,
          tableName: target.tableName,
          includeDatabaseName: settingsStore.editorSettings.generateSqlIncludeDatabaseName,
          guardUnboundedScan: true,
          tableType: resolvedTableType,
          whereInput,
          primaryKeys,
          columns: columns.map((column) => column.name),
          ...tableDataLargeValuePreviewOptions(effectiveDbType, columns, primaryKeys, pageLimit, config.db_type === "jdbc"),
          includeRowId: useRowId,
          orderBy: savedOrderBy ?? defaultSort.orderBy,
          limit: pageLimit,
        };
        const newSql = await buildTableSelectSql(postMetaSqlOptions);
        if (!isCurrentTarget() || !isCurrentGeneration()) return;
        const cancelCountBeforeSecondExecute = queryStore.tabs.find((tab) => tab.id === tabId)?.cancelRequestCount ?? 0;
        queryStore.updateSql(tabId, newSql);
        await queryStore.executeTabSql(tabId, newSql, { pagination: { limit: pageLimit, offset: 0 } });
        if (!isCurrentTarget()) return;
        const tabAfterSecondExecute = queryStore.tabs.find((tab) => tab.id === tabId);
        const secondResult = tabAfterSecondExecute?.result;
        const cancelRequestedDuringSecondExecute = (tabAfterSecondExecute?.cancelRequestCount ?? 0) > cancelCountBeforeSecondExecute;
        if (!cancelRequestedDuringSecondExecute && tabAfterSecondExecute?.isCancelling !== true && shouldRetryWithoutRowIdLocator(newSql, secondResult)) {
          const fallbackSql = await buildTableSelectSql({ ...postMetaSqlOptions, includeRowId: false });
          if (!isCurrentTarget() || !isCurrentGeneration()) return;
          queryStore.updateSql(tabId, fallbackSql);
          await queryStore.executeTabSql(tabId, fallbackSql, { pagination: { limit: pageLimit, offset: 0 } });
          if (!isCurrentTarget()) return;
          const retryTab = queryStore.tabs.find((tab) => tab.id === tabId);
          if (shouldKeepRowIdLocatorDisabled(retryTab?.result)) markRowIdLocatorUnsupportedForError(target.connectionId, locatorTableKey, queryResultErrorText(secondResult));
        }
        const finalTab = queryStore.tabs.find((tab) => tab.id === tabId);
        const secondQueryFailed = cancelRequestedDuringSecondExecute || finalTab?.isCancelling === true || (finalTab?.result !== undefined && isQueryExecutionErrorResult(finalTab.result));
        if (!savedOrderBy && !secondQueryFailed && isCurrentTarget() && targetTab) applyTableDefaultSortResult(targetTab, defaultSort, queryStore.sortTabResultLocally);
      }
    } catch (reason) {
      console.error("[Dataz] ERROR fetching table metadata:", reason);
    }
  } catch (e: any) {
    if (firstExecuteStarted ? !isCurrentTarget() : !isPreparationCurrent()) return;
    queryStore.setErrorResult(tabId, e);
  } finally {
    endDataTabNavigation(tabId, navigationToken);
  }
}

export function useNavigationTargets(dialogs: { showFieldLineageDialog: { value: boolean }; showDatabaseSearchDialog: { value: boolean }; showDiagramDialog: { value: boolean } }) {
  const connectionStore = useConnectionStore();
  const queryStore = useQueryStore();
  const settingsStore = useSettingsStore();
  const { openData } = useSidebarDataOpenRuntime();

  async function openObjectBrowserTableTarget(target: NavigationTarget, options: NavigationOpenOptions = {}) {
    if (options.isCurrent?.() === false) return;
    if (connectionStore.getConfig(target.connectionId)?.db_type === "mongodb") {
      const tabId = openMongoCollectionTarget(target, settingsStore.editorSettings.dataTabReuseMode);
      options.onOpened?.(tabId);
      return;
    }
    if (settingsStore.editorSettings.dataTabReuseMode === "always-new") {
      await openTableTarget(target, options);
      return;
    }
    connectionStore.activeConnectionId = target.connectionId;
    const normalizedTableType = target.tableType?.trim().toUpperCase().replaceAll(" ", "_");
    const nodeType = normalizedTableType === "VIEW" ? "view" : normalizedTableType === "MATERIALIZED_VIEW" ? "materialized_view" : "table";
    await openData(
      {
        id: uuid(),
        label: target.tableName,
        type: nodeType,
        connectionId: target.connectionId,
        database: target.database,
        schema: target.schema,
        catalog: target.catalog,
        tableType: target.tableType,
        comment: target.comment,
      },
      undefined,
      "default",
      { reuseMode: settingsStore.editorSettings.dataTabReuseMode, ...options },
    );
  }

  async function openLineageTarget(target: NavigationTarget) {
    dialogs.showFieldLineageDialog.value = false;
    await openTableTarget(target);
  }

  async function openDatabaseSearchTarget(target: NavigationTarget) {
    dialogs.showDatabaseSearchDialog.value = false;
    if (target.searchScope === "structure" && target.tableName) {
      const normalizedTableType = target.tableType?.trim().toUpperCase().replaceAll(" ", "_");
      const tableType = normalizedTableType === "MATERIALIZED_VIEW" ? "materialized_view" : isViewTableType(normalizedTableType) ? "view" : "table";
      queryStore.openTableStructure(target.connectionId, target.database, target.schema, target.tableName, "columns", target.columnName ? { kind: "column", name: target.columnName } : undefined, target.catalog, tableType);
      return;
    }
    await openTableTarget(target);
  }

  async function openDiagramTarget(target: NavigationTarget) {
    dialogs.showDiagramDialog.value = false;
    await openTableTarget(target);
  }

  async function onStructureEditorSaved(
    reloadData: () => Promise<void>,
    toast: (msg: string, duration?: number) => void,
    context: { connectionId: string; database: string; schema?: string; catalog?: string; tableName: string; exactIdentity?: boolean },
    commentChanged?: boolean,
    createdTable = false,
  ) {
    if (!context.tableName) {
      try {
        await connectionStore.refreshObjectListTreeNode(context.connectionId, context.database, context.schema || undefined);
      } catch {}
      return;
    }
    if (commentChanged || createdTable) {
      try {
        await connectionStore.refreshObjectListTreeNode(context.connectionId, context.database, context.schema || undefined);
      } catch {}
    }
    connectionStore.invalidateCompletionTableCache(context.connectionId, context.database, context.tableName, context.schema, context.catalog);
    if (context.exactIdentity) queryStore.invalidateTableStructure(context.connectionId, context.database, context.schema, context.tableName, true, context.catalog);
    else queryStore.invalidateTableStructure(context.connectionId, context.database, context.schema, context.tableName);
    // Structure changed: invalidate the shared metadata cache whether or not a data tab is open, otherwise
    // other loadTableMetadata consumers can get stale columns for up to 30 seconds. Not keyed by schema/catalog
    // (better to over-invalidate; schema shape may differ between consumers)
    invalidateTableMetadataCache({ connectionId: context.connectionId, database: context.database, tableName: context.tableName, ...(context.exactIdentity ? { schema: context.schema } : {}) });
    try {
      await connectionStore.refreshTableColumnsTree(context.connectionId, context.database, context.tableName, context.schema, context.catalog);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 5000);
    }
    const matchingDataTabs = queryStore.tabs.filter((tab) => tab.mode === "data" && tab.connectionId === context.connectionId && tab.database === context.database && tab.tableMeta?.tableName === context.tableName && (tab.schema || tab.tableMeta.schema || "") === (context.schema || ""));
    // Force-load each catalog once and distribute the result to all matching tabs
    const loadedByCatalog = new Map<string, { columns: ColumnInfo[]; primaryKeys: string[] }>();
    for (const tab of matchingDataTabs) {
      try {
        const connection = connectionStore.getConfig(tab.connectionId);
        // Capture the immutable target identity: the tab may be reused for another table during await,
        // so recheck before the shared cache result lands, and never clear the new target's pending state
        const capturedMeta = tab.tableMeta!;
        const capturedSchema = tab.schema || capturedMeta.schema;
        const capturedTarget = { connectionId: tab.connectionId, database: tab.database, schema: capturedSchema, catalog: capturedMeta.catalog, tableName: capturedMeta.tableName };
        const metadataGenerationAtStart = connectionStore.metadataGenerationFor(tab.connectionId, tab.database);
        const metadataSchema = metadataSchemaForConnection(connection, tab.database, capturedSchema);
        // Group by tableType too: primary key computation depends on it, so different tableTypes can't share results
        const catalogKey = `${capturedMeta.catalog ?? ""}\u0000${capturedMeta.tableType ?? ""}`;
        let metadata = loadedByCatalog.get(catalogKey);
        if (!metadata) {
          metadata = (
            await loadTableMetadata({
              connectionId: tab.connectionId,
              database: tab.database,
              schema: metadataSchema,
              tableName: capturedMeta.tableName,
              tableType: capturedMeta.tableType,
              databaseType: effectiveDatabaseTypeForConnection(connection) ?? connection?.db_type ?? "",
              driverProfile: connection?.driver_profile || connection?.db_type,
              catalog: capturedMeta.catalog,
              force: true,
            })
          ).metadata;
          loadedByCatalog.set(catalogKey, metadata);
        }
        const currentTab = queryStore.tabs.find((item) => item.id === tab.id);
        if (connectionStore.metadataGenerationFor(tab.connectionId, tab.database) !== metadataGenerationAtStart) continue;
        if (!canApplyDataTabMetadata(currentTab, capturedTarget)) continue;
        queryStore.setTableMeta(tab.id, {
          ...capturedMeta,
          schema: capturedSchema,
          columns: metadata.columns,
          primaryKeys: metadata.primaryKeys,
        });
        if (tab.id === queryStore.activeTabId) await reloadData();
      } catch (e: any) {
        toast(e?.message || String(e), 5000);
      }
    }
  }

  return { openLineageTarget, openDatabaseSearchTarget, openDiagramTarget, openObjectBrowserTableTarget, onStructureEditorSaved, openTableTarget };
}
