import { clearLegacySortBaseline } from "@/lib/query/results/resultOrder";
import { nextTick } from "vue";
import { useConnectionStore } from "@/stores/connectionStore";
import { useQueryStore } from "@/stores/queryStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { requestDetachedTableOpen } from "@/lib/tabs/detachedTableOpen";
import { useTunnelProfileStore } from "@/stores/tunnelProfileStore";
import type { QueryTab, TreeNode } from "@/types/database";
import { uuid } from "@/lib/common/utils";
import { appendDebugLog, isDebugLoggingEnabled } from "@/lib/backend/debugLog";
import { effectiveDatabaseTypeForConnection, connectionObjectTreeNodeSchema, connectionObjectTreeQuerySchema, connectionTableSqlSchema } from "@/lib/database/jdbcDialect";
import { getCachedTableMetadata, loadTableMetadata, TABLE_METADATA_CACHE_TTL_MS, tableMetadataToDataTabMeta, type TableMetadataRequest } from "@/lib/metadata/tableMetadataCache";
import { canApplyDataTabMetadata, dataTabMetadataNeedsRefresh, findExistingDataTabCandidate, isDataTabMetadataLifecycleStale, type DataTabOpenMode, type DataTabReuseMode } from "@/lib/sidebar/dataTabOpenPolicy";
import type { SidebarDataOpenRequest } from "@/lib/sidebar/sidebarDataOpenCoordinator";
import { hasTreeNodeDatabaseContext } from "@/lib/sidebar/treeNodeContext";
import { buildTableSelectSql, requiresEagerTableMetadataForDataOpen } from "@/lib/table/tableSelectSql";
import { loadTableDataQueryDefaults, removeTableDataQueryDefaults, shouldRetryWithoutTableDataQueryDefaults } from "@/lib/table/tableDataQueryDefaults";
import { resolveTableDefaultSort, applyTableDefaultSortResult } from "@/lib/table/tableDefaultSort";
import { physicalTablePrimaryKeys, postgresTupleLocatorUnsupportedEngine, shouldIncludeSyntheticRowId } from "@/lib/table/tableEditing";
import { markRowIdLocatorUnsupportedForError, queryResultErrorText, rowIdLocatorTableKey, rowIdLocatorUnsupported, shouldKeepRowIdLocatorDisabled, shouldRetryWithoutRowIdLocator } from "@/lib/table/tableRowIdSupport";
import { tableOpenPageLimit } from "@/lib/table/tableOpenPageLimit";
import { tableDataLargeValuePreviewOptions } from "@/lib/dataGrid/dataGridLargeValues";
import { canActivateExistingDataTableTab } from "@/lib/tabs/dataTabActivation";
import { beginDataTabNavigation, endDataTabNavigation, isCurrentDataTabNavigation } from "@/lib/tabs/dataTabNavigationGeneration";
import { dataTabExecutionDatabase } from "@/lib/table/dataTabExecutionDatabase";
import type { NavigationOpenOptions } from "@/composables/useNavigationTargets";

const DATA_TAB_METADATA_TTL_MS = TABLE_METADATA_CACHE_TTL_MS;
type TablePreviewMetadata = Pick<NonNullable<QueryTab["tableMeta"]>, "columns" | "primaryKeys">;

function hasNodeDatabaseContext(node: TreeNode): node is TreeNode & { connectionId: string; database: string } {
  return !!node.connectionId && hasTreeNodeDatabaseContext(node);
}

export function useSidebarDataOpenRuntime() {
  const connectionStore = useConnectionStore();
  const queryStore = useQueryStore();
  const settingsStore = useSettingsStore();
  const tunnelProfileStore = useTunnelProfileStore();

  async function openData(node: TreeNode, request?: SidebarDataOpenRequest, openMode: DataTabOpenMode = "default", options: NavigationOpenOptions & { reuseMode?: DataTabReuseMode; revealColumn?: string } = {}) {
    if (options.isCurrent?.() === false) return;
    if (!(node.type === "table" || node.type === "view" || node.type === "materialized_view") || !hasNodeDatabaseContext(node)) return;
    const config = connectionStore.getConfig(node.connectionId);
    const reuseMode = options.reuseMode ?? settingsStore.editorSettings.dataTabReuseMode;
    if (config?.db_type === "hbase") {
      await connectionStore.ensureConnected(node.connectionId);
      if (request?.isCurrent() === false || options.isCurrent?.() === false) return;
      const tabId = queryStore.createTab(node.connectionId, node.database, node.label, "hbase", undefined, node.label, undefined, {
        forceNew: openMode === "new-tab" || reuseMode === "always-new",
        insertAfterActive: settingsStore.editorSettings.openDataTabsNextToActive,
      });
      queryStore.updateSql(tabId, node.label);
      options.onOpened?.(tabId);
      return;
    }
    const traceId = uuid().slice(0, 8);
    const startedAt = performance.now();
    let lastPhaseAt = startedAt;
    const elapsed = () => `${Math.round(performance.now() - startedAt)}ms`;
    const openDataLog = (level: "info" | "warn" | "error" | "debug", event: string, details: Record<string, unknown>) => {
      appendDebugLog(level, `[Dataz][openData:${event}]`, details);
    };
    const logPhase = (phase: string, extra: Record<string, unknown> = {}) => {
      const now = performance.now();
      openDataLog("info", "phase", {
        traceId,
        phase,
        deltaMs: Math.round(now - lastPhaseAt),
        totalMs: Math.round(now - startedAt),
        ...extra,
      });
      lastPhaseAt = now;
    };
    // Each data tab executes on its own session-scoped pool
    // (`<connection>:<database>[:catalog:..]:session:<tabId>`), so its first Run
    // pays a fresh database connection. On a remote link that setup costs
    // hundreds of milliseconds of round trips and lands on the critical path of
    // the page fetch the user is waiting for. Start it in the background as soon
    // as the tab exists (and again once the connection is up) so it overlaps the
    // table-metadata load instead of the visible loading spinner.
    const warmTabSessionPool = (targetTabId: string) => {
      if (!config) return;
      connectionStore.warmConnection(node.connectionId, {
        database: dataTabExecutionDatabase(config, node.database, node.catalog),
        catalog: node.catalog,
        clientSessionId: targetTabId,
      });
    };
    openDataLog("info", "start", {
      traceId,
      type: node.type,
      dbType: config?.db_type,
      openMode,
      reuseMode,
    });
    const tableSchema = connectionObjectTreeNodeSchema(config, node.database, node.schema);
    const tableType = node.type === "view" ? "VIEW" : node.type === "materialized_view" ? "MATERIALIZED_VIEW" : (node.tableType ?? "TABLE");
    const querySchema = config ? connectionObjectTreeQuerySchema(config, node.database, tableSchema) : (tableSchema ?? "");
    const effectiveDbType = effectiveDatabaseTypeForConnection(config);
    const metadataDatabaseType = effectiveDbType || config?.db_type || "";
    // Navicat's and SQLyog's PHP tunnels turn every pooled MySQL session into a
    // separate HTTP request. Loading columns and indexes before the first data
    // page therefore creates several competing handshakes and makes the table
    // appear stuck in "loading" even when SELECT itself is already fast.
    // Keep the existing eager metadata behavior for every other transport.
    const isMysqlHttpTunnel =
      config?.transport_layers?.some((layer) => {
        if (layer.type !== "http_tunnel") return false;
        if (layer.protocol === "navicat_mysql" || layer.protocol === "sqlyog_mysql") return true;
        const profile = tunnelProfileStore.profileById(layer.profile_id);
        return profile?.type === "http_tunnel" && (profile.protocol === "navicat_mysql" || profile.protocol === "sqlyog_mysql");
      }) ?? false;
    const dataTabTarget = {
      connectionId: node.connectionId,
      database: node.database,
      schema: tableSchema,
      catalog: node.catalog,
      tableName: node.label,
    };
    const canApplyTableMetadata = (targetTabId: string) =>
      canApplyDataTabMetadata(
        queryStore.tabs.find((tab) => tab.id === targetTabId),
        dataTabTarget,
        request?.signal,
      );
    const refreshTableMetaInBackground = async (targetTabId: string, ensureConnected = false, onColumnsReady?: TableMetadataRequest["onColumnsReady"]) => {
      if (!config) return;
      const metadataStartedAt = performance.now();
      openDataLog("info", "metadata:start", {
        traceId,
        elapsed: elapsed(),
      });
      try {
        if (ensureConnected) await connectionStore.ensureConnected(node.connectionId);
        // Record the connection metadata generation at start: if a lifecycle boundary is crossed during loading (disconnect /
        // database close / dead-pool reconnect), the result is stale and must not be written back to the tab (the tab-local half of PR #6640 review
        // blocker 1: shared cache write-back already has per-scope invalidation
        // generation protection; tab write-back did not).
        const metadataGenerationAtStart = connectionStore.metadataGenerationFor(node.connectionId, node.database);
        const loadedMetadata = await loadTableMetadata({
          connectionId: node.connectionId,
          database: node.database,
          schema: querySchema,
          tableName: node.label,
          tableType,
          databaseType: metadataDatabaseType,
          driverProfile: config.driver_profile || config.db_type,
          catalog: node.catalog,
          traceLogger: isDebugLoggingEnabled() ? (event) => openDataLog("debug", "metadata:trace", { sourceTraceId: traceId, ...event }) : undefined,
          ...(onColumnsReady
            ? {
                onColumnsReady: (columns) => {
                  if (connectionStore.metadataGenerationFor(node.connectionId, node.database) === metadataGenerationAtStart && canApplyTableMetadata(targetTabId)) onColumnsReady(columns);
                },
              }
            : {}),
        });
        if (connectionStore.metadataGenerationFor(node.connectionId, node.database) !== metadataGenerationAtStart) {
          openDataLog("info", "metadata:superseded-by-connection-generation", {
            traceId,
            tabId: targetTabId,
            columnCount: loadedMetadata.metadata.columns.length,
            elapsed: elapsed(),
          });
          return;
        }
        if (!canApplyTableMetadata(targetTabId)) {
          openDataLog("info", "metadata:stale", {
            traceId,
            tabId: targetTabId,
            columnCount: loadedMetadata.metadata.columns.length,
            elapsed: elapsed(),
          });
          return;
        }
        const nextTableMeta = tableMetadataToDataTabMeta(loadedMetadata.metadata, { schema: tableSchema });
        queryStore.setTableMeta(targetTabId, nextTableMeta);
        openDataLog("info", "metadata:done", {
          traceId,
          tabId: targetTabId,
          columnCount: nextTableMeta.columns.length,
          primaryKeyCount: nextTableMeta.primaryKeys.length,
          cacheStatus: loadedMetadata.cacheStatus,
          ageMs: Math.round(loadedMetadata.ageMs),
          elapsed: elapsed(),
          metadataMs: Math.round(performance.now() - metadataStartedAt),
        });
      } catch (error) {
        // Metadata load failed: row identity is still unknown, so stay read-only (tableMetaPending stays set)
        // and don't fall back to whole-row WHERE writes; refreshing or reopening the table retries the load and recovers
        openDataLog("warn", "metadata:error", { traceId, tabId: targetTabId, elapsed: elapsed(), error });
      }
    };
    const existingDataTabCandidate = findExistingDataTabCandidate(queryStore.tabs, dataTabTarget, { openMode, reuseMode, activeTabId: queryStore.activeTabId });
    const existingSameTableTab = existingDataTabCandidate?.match === "same-table" ? existingDataTabCandidate.tab : undefined;
    const resetReusedDataTabState = (tab: (typeof queryStore.tabs)[number]) => {
      tab.title = node.label;
      tab.schema = tableSchema;
      tab.whereInput = undefined;
      tab.orderByInput = undefined;
      tab.structuredOrderByInput = undefined;
      tab.previewSql = undefined;
      tab.resultSortColumn = undefined;
      tab.resultSortColumnIndex = undefined;
      tab.resultSortDirection = undefined;
      tab.resultSortMode = undefined;
      clearLegacySortBaseline(tab);
      tab.resultSortedSql = undefined;
      tab.resultPageSql = undefined;
      tab.resultPageLimit = undefined;
      tab.resultPageOffset = undefined;
      tab.resultTotalRowCount = undefined;
      tab.resultTotalRowCountLoading = undefined;
      tab.queryAnalysis = undefined;
      tab.querySourceColumns = undefined;
      tab.queryEditabilityReason = undefined;
    };

    if (existingSameTableTab && (existingSameTableTab.isExecuting || canActivateExistingDataTableTab(existingSameTableTab, { activateExecuting: false }))) {
      if (node.comment !== undefined) existingSameTableTab.tableComment = node.comment;
      const previousTableType = existingSameTableTab.tableMeta?.tableType?.trim().toUpperCase();
      const tableTypeChanged = !!existingSameTableTab.tableMeta && previousTableType !== tableType;
      if (tableTypeChanged) {
        queryStore.setTableMeta(existingSameTableTab.id, {
          ...existingSameTableTab.tableMeta!,
          tableType,
        });
      }
      if (options.revealColumn) {
        queryStore.requestGridRevealColumn(existingSameTableTab.id, options.revealColumn);
      }
      queryStore.switchTab(existingSameTableTab.id);
      options.onOpened?.(existingSameTableTab.id);
      logPhase("existing-tab-activated", { table: node.label });
      // A generation mismatch counts as a cold cache (rebuild even inside the 30s TTL window): disconnect /
      // database close / dead-pool reconnect can change the connection lifecycle without changing the timestamp check
      const connectionGeneration = connectionStore.metadataGenerationFor(node.connectionId, node.database);
      if (tableTypeChanged || isDataTabMetadataLifecycleStale(existingSameTableTab, connectionGeneration) || dataTabMetadataNeedsRefresh(existingSameTableTab, DATA_TAB_METADATA_TTL_MS)) {
        // With real columns missing, row identity is unknown: starting the refresh must also hold the edit gate (every
        // "real columns missing and refresh started" entry point sets pending)
        if (!existingSameTableTab.tableMeta?.columns.length) existingSameTableTab.tableMetaPending = true;
        void refreshTableMetaInBackground(existingSameTableTab.id, true);
        logPhase("metadata-started", { tabId: existingSameTableTab.id, reason: tableTypeChanged ? "object-type-changed" : "existing-tab-stale" });
      }
      return;
    }

    const tabId = (() => {
      if (existingDataTabCandidate) {
        queryStore.switchTab(existingDataTabCandidate.tab.id);
        resetReusedDataTabState(existingDataTabCandidate.tab);
        existingDataTabCandidate.tab.tableComment = node.comment;
        if (options.revealColumn) {
          queryStore.requestGridRevealColumn(existingDataTabCandidate.tab.id, options.revealColumn);
        }
        return existingDataTabCandidate.tab.id;
      }
      const createdTabId = queryStore.createTab(node.connectionId, node.database, node.label, "data", tableSchema, undefined, node.catalog, {
        forceNew: true,
        insertAfterActive: settingsStore.editorSettings.openDataTabsNextToActive,
      });
      const createdTab = queryStore.tabs.find((tab) => tab.id === createdTabId);
      if (createdTab) {
        createdTab.tableComment = node.comment;
        if (options.revealColumn) {
          queryStore.requestGridRevealColumn(createdTab.id, options.revealColumn);
        }
      }
      return createdTabId;
    })();
    openDataLog("info", "tab-created", { traceId, tabId, elapsed: elapsed() });
    logPhase("tab-created", { tabId });
    warmTabSessionPool(tabId);
    // Take over the tab: register this navigation generation, invalidating in-flight older openTableTarget/openData generations
    // — an older navigation must not land even with the same target identity (same table, different whereInput)
    const navigationToken = beginDataTabNavigation(tabId);
    const ownsNavigation = () => isCurrentDataTabNavigation(tabId, navigationToken) && (request?.isCurrent() ?? true) && options.isCurrent?.() !== false;

    // Cancel any previous execution on this tab before starting a new one
    const existingTab = queryStore.tabs.find((t) => t.id === tabId);
    if (existingTab?.isExecuting && existingTab.executionId) {
      await queryStore.cancelTabExecution(tabId);
      logPhase("previous-execution-cancelled", { tabId });
      // A later navigation (openTableTarget/openData) may take over this tab while cancellation is pending:
      // this generation is void and must not write placeholder metadata/executionId over the new navigation
      if (!ownsNavigation()) {
        logPhase("superseded-during-cancel", { tabId });
        endDataTabNavigation(tabId, navigationToken);
        return;
      }
    }

    const openDataId = uuid();
    // Clear previous result so DataGrid doesn't show its internal loading overlay (without stop button)
    const tab = queryStore.tabs.find((t) => t.id === tabId);
    if (tab) {
      tab.result = undefined;
      tab.results = undefined;
    }
    const existingTableMeta = tab?.tableMeta;
    const existingTableMetaAgeMs = tab?.tableMetaUpdatedAt ? Date.now() - tab.tableMetaUpdatedAt : Number.POSITIVE_INFINITY;
    const sharedCachedTableMeta = config
      ? getCachedTableMetadata({
          connectionId: node.connectionId,
          database: node.database,
          schema: querySchema,
          tableName: node.label,
          tableType,
          databaseType: metadataDatabaseType,
          driverProfile: config.driver_profile || config.db_type,
          catalog: node.catalog,
        })
      : undefined;
    const tabCachedTableMeta =
      existingTableMeta?.tableName === node.label && (existingTableMeta.catalog || "") === (node.catalog || "") && existingTableMeta.schema === tableSchema && existingTableMeta.tableType === tableType && existingTableMeta.columns.length > 0 && existingTableMetaAgeMs < DATA_TAB_METADATA_TTL_MS
        ? existingTableMeta
        : undefined;
    // A shared cache entry with empty columns is not a warm cache: columns=[] can't distinguish "table truly has no columns" from
    // a placeholder/error state; skipping pending and refresh as if warm would re-enable the whole-row WHERE save path
    // while row identity is unknown (#3727 review)
    const cachedTableMeta = sharedCachedTableMeta?.metadata.columns.length ? tableMetadataToDataTabMeta(sharedCachedTableMeta.metadata, { schema: tableSchema }) : tabCachedTableMeta;
    const cachedTableMetaAgeMs = sharedCachedTableMeta?.metadata.columns.length ? sharedCachedTableMeta.ageMs : existingTableMetaAgeMs;
    const cachedTableMetaSource = sharedCachedTableMeta?.metadata.columns.length ? "shared" : tabCachedTableMeta ? "tab" : undefined;
    queryStore.setTableMeta(
      tabId,
      cachedTableMeta ?? {
        catalog: node.catalog,
        database: node.database,
        schema: tableSchema,
        tableName: node.label,
        tableType,
        columns: [],
        primaryKeys: [],
      },
    );
    if (!cachedTableMeta) {
      // Cold cache: placeholder metadata has empty primaryKeys but the real keys are unknown. Hold row identity
      // pending; editing/saving stays disabled until metadata lands (setTableMeta) or fails to load,
      // so the whole-row WHERE save path isn't briefly available when the data query returns first (#3727)
      const pendingTab = queryStore.tabs.find((item) => item.id === tabId);
      if (pendingTab) pendingTab.tableMetaPending = true;
    }
    queryStore.setExecutingWithId(tabId, openDataId);
    // #13308: with the detached-open setting on, the freshly opened table moves
    // into its own window once the first load settles. Ask only after the reused
    // tab's previous result is cleared and this load is scheduled, so a stale
    // errored result cannot satisfy the settle check before the reload starts.
    if (settingsStore.editorSettings.openTablesInDetachedWindow) {
      requestDetachedTableOpen(() => queryStore.tabs.find((entry) => entry.id === tabId));
    }
    request?.registerCancel(async () => {
      const current = queryStore.tabs.find((item) => item.id === tabId);
      if (current?.isExecuting && current.executionId === openDataId) {
        await queryStore.cancelTabExecution(tabId);
      }
    });
    logPhase("state-prepared", { tabId });
    options.onOpened?.(tabId);

    // Yield to Vue's scheduler so the new tab becomes visible in the UI (tab
    // bar activates, content area switches) before the first blocking network
    // call. Without this the entire openData flow runs synchronously before the
    // browser paints, making the UI feel frozen on each table click.
    await nextTick();

    // Helper to check if this openData call is still active (not superseded by a newer click)
    const isActive = () => ownsNavigation() && queryStore.tabs.find((t) => t.id === tabId)?.executionId === openDataId;

    // Result identity after publishing: executeTabSql swaps tab.executionId for its internal
    // execution id at start, after which isActive no longer works. Post-execution errors land based on "the result
    // published by this flow is still on the tab" rather than only the navigation token, which can't detect
    // a new manual execution in the same tab replacing executionId (#13007 re-review P1).
    let publishedTab: (typeof queryStore.tabs)[number] | undefined;
    let publishedResult: (typeof queryStore.tabs)[number]["result"];
    let publishedResultGeneration: (typeof queryStore.tabs)[number]["resultViewGeneration"];
    let ownsPublishedResult = false;
    const stillOwnsPublishedResult = () => {
      if (!ownsPublishedResult) return false;
      const current = queryStore.tabs.find((item) => item.id === tabId);
      return !!current && ownsNavigation() && current === publishedTab && !current.isExecuting && current.executionId === undefined && current.result === publishedResult && current.resultViewGeneration === publishedResultGeneration;
    };

    try {
      openDataLog("info", "ensure-connected:start", { traceId, elapsed: elapsed() });
      await connectionStore.ensureConnected(node.connectionId);
      if (!isActive()) {
        logPhase("superseded-after-ensure-connected", { tabId });
        return;
      }
      openDataLog("info", "ensure-connected:done", { traceId, elapsed: elapsed() });
      logPhase("ensure-connected", { tabId });
      warmTabSessionPool(tabId);
      if (!config) throw new Error("Connection config not found");

      const limit = tableOpenPageLimit(settingsStore.editorSettings.tableOpenPageSize, dataTabTarget);
      const defaultSortMode = settingsStore.editorSettings.tableOpenSortMode ?? "none";
      const shouldRefreshTableMeta = !cachedTableMeta;
      // Dameng metadata calls must remain serialized behind the table query.
      const deferTableMetaRefresh = effectiveDbType === "dameng";
      if (cachedTableMeta) {
        openDataLog("info", "metadata:cache-hit", {
          traceId,
          tabId,
          columnCount: cachedTableMeta.columns.length,
          primaryKeyCount: cachedTableMeta.primaryKeys.length,
          source: cachedTableMetaSource,
          ageMs: Math.round(cachedTableMetaAgeMs),
          elapsed: elapsed(),
        });
      } else if (deferTableMetaRefresh) {
        logPhase("metadata-deferred", { tabId });
      } else {
        logPhase("metadata-started", { tabId });
      }

      let resolveFirstPageMetadata: ((preview: TablePreviewMetadata) => void) | undefined;
      // A confirmed MySQL primary key is sufficient for the first page and
      // large-value previews. Full metadata still owns the row-editing gate.
      const firstPageMetadataReady =
        shouldRefreshTableMeta && config?.db_type === "mysql" && effectiveDbType === "mysql" && tableType === "TABLE" && !isMysqlHttpTunnel && defaultSortMode === "none"
          ? new Promise<TablePreviewMetadata>((resolve) => {
              resolveFirstPageMetadata = resolve;
            })
          : undefined;
      const metadataRefresh =
        shouldRefreshTableMeta && !deferTableMetaRefresh && !isMysqlHttpTunnel
          ? refreshTableMetaInBackground(
              tabId,
              false,
              resolveFirstPageMetadata
                ? (columns) => {
                    const primaryKeys = physicalTablePrimaryKeys(columns, undefined, effectiveDbType);
                    if (primaryKeys.length > 0 && isActive()) resolveFirstPageMetadata?.({ columns, primaryKeys });
                  }
                : undefined,
            )
          : undefined;
      let firstPageMetadata: TablePreviewMetadata | undefined;
      if (!cachedTableMeta && (requiresEagerTableMetadataForDataOpen(effectiveDbType) || defaultSortMode !== "none")) {
        // No query is in flight yet, so deferred drivers can safely load metadata serially.
        if (deferTableMetaRefresh) await refreshTableMetaInBackground(tabId);
        if (firstPageMetadataReady && metadataRefresh) firstPageMetadata = await Promise.race([firstPageMetadataReady, metadataRefresh.then(() => undefined)]);
        else await metadataRefresh;
      }

      // Check if superseded by a newer openData call
      if (!isActive()) {
        logPhase("superseded-before-build-sql", { tabId });
        return;
      }

      const loadedTableMeta = cachedTableMeta ?? queryStore.tabs.find((item) => item.id === tabId)?.tableMeta;
      const columns = firstPageMetadata?.columns ?? loadedTableMeta?.columns ?? [];
      const primaryKeys = firstPageMetadata?.primaryKeys ?? loadedTableMeta?.primaryKeys ?? [];
      const defaultSort = resolveTableDefaultSort(settingsStore.editorSettings, effectiveDbType, loadedTableMeta?.physicalPrimaryKeys ?? physicalTablePrimaryKeys(columns, undefined, effectiveDbType), connectionStore.connectionIdentifierQuote?.(node.connectionId));
      const savedQuery = loadTableDataQueryDefaults(dataTabTarget);
      const savedOrderBy = settingsStore.editorSettings.dataGridOrderByVisible === false ? undefined : savedQuery?.orderBy;
      const initialOrderBy = savedOrderBy ?? defaultSort.orderBy;
      // #12647: the first-open path also honors the memory that "this connection's row locator was rejected by the engine", otherwise
      // a downgraded connection sends a doomed locator query every time a table is clicked again.
      const locatorTableKey = rowIdLocatorTableKey(node.connectionId, node.database, tableSchema, node.catalog, node.label);
      const includeRowId = shouldIncludeSyntheticRowId(effectiveDbType, primaryKeys, tableType, loadedTableMeta?.accessMethod) && !rowIdLocatorUnsupported(node.connectionId, locatorTableKey) && !postgresTupleLocatorUnsupportedEngine(connectionStore.getConfig(node.connectionId));
      const buildOpenSql = (withRowId: boolean, withSavedDefaults = true) =>
        buildTableSelectSql({
          databaseType: effectiveDbType,
          driverProfile: config?.driver_profile || (config?.db_type === "gbase8s" ? "gbase8s" : undefined),
          serverVersion: connectionStore.getConfig(node.connectionId)?.database_info?.productVersion,
          identifierQuote: connectionStore.connectionIdentifierQuote?.(node.connectionId),
          schema: connectionTableSqlSchema(config, tableSchema),
          database: node.database,
          tableName: node.label,
          tableType,
          catalog: node.catalog,
          columns: columns.map((column) => column.name),
          primaryKeys,
          ...tableDataLargeValuePreviewOptions(effectiveDbType, columns, primaryKeys, limit, config?.db_type === "jdbc"),
          includeDatabaseName: settingsStore.editorSettings.generateSqlIncludeDatabaseName,
          limit,
          includeRowId: withRowId,
          guardUnboundedScan: true,
          whereInput: withSavedDefaults ? savedQuery?.whereInput : undefined,
          orderBy: withSavedDefaults ? initialOrderBy : defaultSort.orderBy,
        });
      const sql = await buildOpenSql(includeRowId);
      let finalExecutedSql = sql;
      // SQL building is an async backend call: a later navigation (openData/openTableTarget)
      // taking over replaces executionId, and the old flow must not overwrite the SQL/start the query
      if (!isActive()) {
        logPhase("superseded-after-build-sql", { tabId });
        return;
      }
      openDataLog("info", "sql-built", {
        traceId,
        primaryKeyCount: primaryKeys.length,
        includeRowId,
        sqlLength: sql.length,
        elapsed: elapsed(),
      });
      logPhase("sql-built", { tabId, columnCount: columns.length, primaryKeyCount: primaryKeys.length });
      queryStore.updateSql(tabId, sql);
      const openedTab = queryStore.tabs.find((item) => item.id === tabId);
      if (openedTab) {
        if (savedQuery?.whereInput) openedTab.whereInput = savedQuery.whereInput;
        if (initialOrderBy) openedTab.orderByInput = initialOrderBy;
      }
      logPhase("sql-updated", { tabId });

      openDataLog("info", "execute:start", { traceId, tabId, elapsed: elapsed() });
      const executeOptions = { sourceTraceId: traceId, skipEnsureConnected: true, pagination: { limit, offset: 0 }, ...(firstPageMetadata ? { tablePreviewMetadata: firstPageMetadata } : {}) };
      let openExecuteError: unknown = undefined;
      let openExecutePublished: boolean | undefined;
      let landedOpenExecuteError = false;
      try {
        openExecutePublished = await queryStore.executeTabSql(tabId, sql, executeOptions);
      } catch (error) {
        openExecuteError = error;
      }
      // Downgrade when the engine rejects the row locator (#12647): first-open and reload paths share the same
      // downgrade semantics: retry once without the locator and remember the connection only on success; on failure leave the capability
      // flag alone so the real server error stays visible. A failed execution may throw or produce a result with
      // execution_error; both forms are normalized onto the result before checking.
      if (openExecuteError !== undefined) {
        const failedTab = queryStore.tabs.find((item) => item.id === tabId);
        if (ownsNavigation() && failedTab && openedTab && failedTab === openedTab && !failedTab.isExecuting && !failedTab.result) {
          queryStore.setErrorResult(tabId, openExecuteError);
          landedOpenExecuteError = true;
        }
      }
      const failedTab = queryStore.tabs.find((item) => item.id === tabId);
      if (openExecutePublished === false || !ownsNavigation() || !failedTab || !openedTab || failedTab !== openedTab || failedTab.isExecuting) return;
      // Only register the current result as this flow's result identity when it can be proven that this flow
      // published/normalized it: if execution threw and setErrorResult above didn't land (the result is taken,
      // possibly by a finished new execution in the same tab), this flow must not downgrade or
      // land errors based on the current result. On successful publish (true) or an empty result, the current result is this flow's.
      if (openExecuteError !== undefined && !landedOpenExecuteError) return;
      publishedTab = failedTab;
      publishedResult = failedTab.result;
      publishedResultGeneration = failedTab.resultViewGeneration;
      ownsPublishedResult = true;
      if (shouldRetryWithoutRowIdLocator(sql, publishedResult)) {
        try {
          const fallbackSql = await buildOpenSql(false);
          if (!stillOwnsPublishedResult()) return;
          queryStore.updateSql(tabId, fallbackSql);
          const fallbackPublished = await queryStore.executeTabSql(tabId, fallbackSql, executeOptions);
          const retryTab = queryStore.tabs.find((item) => item.id === tabId);
          if (fallbackPublished === false || !ownsNavigation() || !retryTab || retryTab !== openedTab || retryTab.isExecuting) {
            return;
          }
          finalExecutedSql = fallbackSql;
          if (shouldKeepRowIdLocatorDisabled(retryTab.result)) markRowIdLocatorUnsupportedForError(node.connectionId, locatorTableKey, queryResultErrorText(publishedResult));
        } catch {
          // Fallback execution keeps its own error result visible and must not
          // change the connection capability memory.
        }
      } else if (shouldRetryWithoutTableDataQueryDefaults(savedQuery, publishedResult)) {
        // Saved default filter/sort broke the first open (column dropped/renamed, schema drift): mirror
        // the #12647 downgrade contract: drop the stale defaults and retry once without them so the table still opens;
        // mutually exclusive with the row-locator downgrade (else-if), so one failure goes through only one downgrade path.
        try {
          removeTableDataQueryDefaults(dataTabTarget);
          const plainSql = await buildOpenSql(includeRowId, false);
          if (plainSql === sql) return; // saved defaults weren't applied (explicit whereInput etc.); keep the original error visible
          if (!stillOwnsPublishedResult()) return;
          queryStore.updateSql(tabId, plainSql);
          if (openedTab) {
            openedTab.whereInput = undefined;
            openedTab.orderByInput = defaultSort.orderBy;
          }
          const plainPublished = await queryStore.executeTabSql(tabId, plainSql, executeOptions);
          const plainTab = queryStore.tabs.find((item) => item.id === tabId);
          if (plainPublished === false || !ownsNavigation() || !plainTab || plainTab !== openedTab || plainTab.isExecuting) {
            return;
          }
          finalExecutedSql = plainSql;
        } catch {
          // Fallback execution keeps its own error result visible.
        }
      } else if (openExecuteError !== undefined) {
        throw openExecuteError;
      }
      openDataLog("info", "execute:done", { traceId, tabId, elapsed: elapsed() });
      const sortedTab = queryStore.tabs.find((item) => item.id === tabId);
      if (!savedOrderBy && (request?.isCurrent() ?? true) && sortedTab && sortedTab === openedTab && sortedTab.sql === finalExecutedSql) {
        applyTableDefaultSortResult(sortedTab, defaultSort, queryStore.sortTabResultLocally);
      }
      logPhase("execute-tab-sql", { tabId });
      if (shouldRefreshTableMeta && (deferTableMetaRefresh || isMysqlHttpTunnel) && canApplyTableMetadata(tabId)) {
        void refreshTableMetaInBackground(tabId);
        logPhase("metadata-started", { tabId, deferredForTransport: isMysqlHttpTunnel ? "mysql_http" : "driver" });
      }
    } catch (e: any) {
      // Failures in the preparation phase (connection/metadata/SQL building) still decide ownership by execution identity: a new
      // manual execution in the same tab replaces executionId, which the navigation token can't see, so the old flow must not
      // overwrite the new execution's state with setErrorResult. Failures after execution was published (the
      // openExecuteError rethrow above, result post-processing) decide by result identity.
      const ownsErrorLanding = ownsPublishedResult ? stillOwnsPublishedResult() : isActive();
      if (!ownsErrorLanding) {
        logPhase("superseded-after-error", { tabId });
        return;
      }
      openDataLog("error", "error", { traceId, elapsed: elapsed(), error: e });
      logPhase("error", { tabId });
      queryStore.setErrorResult(tabId, e);
    } finally {
      endDataTabNavigation(tabId, navigationToken);
    }
  }

  return { openData };
}
