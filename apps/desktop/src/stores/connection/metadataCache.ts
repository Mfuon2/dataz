import { ref, reactive, type Ref } from "vue";
import { pagesTablePartitionsWithRootPage } from "@/lib/database/databaseFeatureSupport";
import type { ConnectionConfig, ObjectInfo, TableInfo, TreeNode } from "@/types/database";
import { connectionConfigFingerprint } from "@/lib/connection/connectionDatabaseInfo";
import { createMetadataLoadTrace, logMetadataLoadTrace, MetadataLoadCoordinator, type MetadataLoadTraceLogger } from "@/lib/metadata/metadataLoadCoordinator";
import { metadataScopeKey, metadataScopeParts, type MetadataScopeInput } from "@/lib/metadata/metadataLoadScope";
import { metadataCacheInvalidationMatcher, MetadataResultCache, type MetadataCacheInvalidation } from "@/lib/metadata/metadataResultCache";
import { invalidateTableMetadataCache } from "@/lib/metadata/tableMetadataCache";
import { invalidateObjectDdlCache } from "@/lib/metadata/objectDdlCache";
import { invalidateObjectBrowserRowsCache } from "@/lib/table/objectBrowserRowsCache";
import type { LoadTreeOptions } from "./treeLoads";

const METADATA_LIST_PAGE_CACHE_TTL_MS = 30_000;
const METADATA_LIST_PAGE_CACHE_MAX_ENTRIES = 160;

type MetadataListPageResult = TableInfo[] | ObjectInfo[];

export function metadataDriverProfile(config?: ConnectionConfig): string | undefined {
  return config?.driver_profile || config?.db_type;
}

interface MetadataCacheOptions {
  connectionErrorRevision: (id?: string | null) => number;
  getConfig: (id: string) => ConnectionConfig | undefined;
  connectionStateRevision: (id: string) => number;
  clearConnectionErrorIfUnchanged: (id: string | null | undefined, revision: number) => void;
  connections: Ref<ConnectionConfig[]>;
}

export function createMetadataCache({ connectionErrorRevision, getConfig, connectionStateRevision, clearConnectionErrorIfUnchanged, connections }: MetadataCacheOptions) {
  const metadataLoadCoordinator = new MetadataLoadCoordinator((event) => {
    console.debug("[Dataz][metadata-load:coordinator]", event);
  });
  const metadataListPageCache = new MetadataResultCache<MetadataListPageResult>({
    ttlMs: METADATA_LIST_PAGE_CACHE_TTL_MS,
    maxEntries: METADATA_LIST_PAGE_CACHE_MAX_ENTRIES,
  });
  // Only the latest load of a page can publish it. Invalidating a page revokes
  // this right even if there is no completed entry to evict yet.
  const pendingPages = new Map<string, ReturnType<typeof metadataScopeParts>>();
  const sidebarObjectSearchRevision = ref(0);
  /** Set while setChildren discards shells; invalidations then defer to one revision bump. */
  let sidebarObjectSearchRevisionBatchDepth = 0;
  let sidebarObjectSearchRevisionBumpPending = false;
  const metadataTraceLogger: MetadataLoadTraceLogger = (event) => {
    console.debug("[Dataz][metadata-load:trace]", event);
  };
  const tableListSourceRevisions = new Map<string, number>();
  // TDengine and native PostgreSQL reuse persisted snapshots without a background
  // refresh. Keep invalidation/write ordering explicit; these maps hold no trees.
  const reusableTreeCacheRevisions = new Map<string, number>();

  // Loading/stale ownership stays on TreeNodeLoadRegistry (per-node generation), not the
  // coordinator: many specialty loaders bypass runTreeMetadataLoad, and coordinator would
  // otherwise need TreeNode/connected awareness. Keep coordinator for scope dedupe only.
  // connectionStateRevision remains for disconnect/error cleanup; reconnect also invalidates
  // tree loads via bump → treeNodeLoads.invalidateConnection.
  function runTreeMetadataLoad<T>(scope: MetadataScopeInput, task: () => Promise<T>, options?: LoadTreeOptions): Promise<T> {
    return metadataLoadCoordinator.run(scope, task, { force: options?.force, kind: scope.kind });
  }

  async function loadCachedMetadataListPage<T extends MetadataListPageResult>(scope: MetadataScopeInput, load: () => Promise<T>, options?: { force?: boolean; isCurrent?: () => boolean }): Promise<T> {
    const trace = createMetadataLoadTrace(scope);
    if (!options?.force) {
      const cached = metadataListPageCache.get(scope);
      if (cached) {
        logMetadataLoadTrace(metadataTraceLogger, trace, "cache-hit", {
          cacheStatus: cached.stale ? "stale" : "hit",
          resultCount: cached.value.length,
          stale: cached.stale,
        });
        return cached.value as T;
      }
    }

    logMetadataLoadTrace(metadataTraceLogger, trace, "cache-miss", { cacheStatus: options?.force ? "refresh" : "miss", force: options?.force === true });
    const errorRevision = connectionErrorRevision(scope.connectionId);
    const exactConfig = scope.extra?.exactIdentity === true && scope.connectionId ? getConfig(scope.connectionId) : undefined;
    const exactFingerprint = exactConfig ? connectionConfigFingerprint(exactConfig) : undefined;
    const key = metadataScopeKey(scope);
    const owner = metadataScopeParts(scope);
    pendingPages.set(key, owner);
    try {
      const result = await load();
      if (pendingPages.get(key) !== owner) return result;
      if (scope.extra?.exactIdentity === true && scope.connectionId) {
        const currentConfig = getConfig(scope.connectionId);
        if (
          scope.extra.connectionRevision !== connectionStateRevision(scope.connectionId) ||
          scope.extra.metadataGeneration !== metadataGenerationFor(scope.connectionId, scope.database ?? undefined) ||
          !currentConfig ||
          exactFingerprint !== connectionConfigFingerprint(currentConfig) ||
          options?.isCurrent?.() === false
        )
          return result;
      }
      clearConnectionErrorIfUnchanged(scope.connectionId, errorRevision);
      metadataListPageCache.set(scope, result);
      logMetadataLoadTrace(metadataTraceLogger, trace, "done", {
        cacheStatus: options?.force ? "refresh" : "miss",
        resultCount: result.length,
        force: options?.force === true,
      });
      return result;
    } finally {
      if (pendingPages.get(key) === owner) pendingPages.delete(key);
    }
  }

  function clearConnectionRootMetadataLoad(connectionId: string) {
    metadataLoadCoordinator.clear({
      kind: "connection-databases",
      connectionId,
      driverProfile: metadataDriverProfile(getConfig(connectionId)),
    });
  }

  function tableListSourceRevision(connectionId: string): number {
    return tableListSourceRevisions.get(connectionId) ?? 0;
  }

  function bumpTableListSourceRevision(connectionId: string): void {
    tableListSourceRevisions.set(connectionId, tableListSourceRevision(connectionId) + 1);
  }

  // Connection metadata generation: lifecycle boundaries such as disconnect / closing a database / backend dead-pool
  // reconnects bump the generation. Data tabs record the generation their tableMeta was written in
  // (QueryTab.tableMetaGeneration); a mismatch counts as a cold cache: the structure must be refetched even inside the 30s TTL
  // window, and in-flight metadata requests started before invalidation must not write stale
  // results back to the tab (issue #6623 / PR #6640 review blocker 1).
  // Semantics: the connection-level generation covers every database of the connection; the database-level one covers a single database.
  // Lookups take the newer of the two; disconnect bumps only the connection level and closeDatabaseConnection
  // only the database level, so the scopes stay isolated.
  let metadataGenerationCounter = 0;
  const metadataGenerationByConnection = reactive(new Map<string, number>());
  const metadataGenerationByDatabase = reactive(new Map<string, number>());

  function metadataGenerationFor(connectionId: string, database?: string): number {
    const connectionGeneration = metadataGenerationByConnection.get(connectionId) ?? 0;
    if (database == null) return connectionGeneration;
    return Math.max(connectionGeneration, metadataGenerationByDatabase.get(`${connectionId}\x00${database}`) ?? 0);
  }

  function bumpMetadataGeneration(connectionId: string, database?: string) {
    metadataGenerationCounter += 1;
    if (database == null) {
      metadataGenerationByConnection.set(connectionId, metadataGenerationCounter);
    } else {
      metadataGenerationByDatabase.set(`${connectionId}\x00${database}`, metadataGenerationCounter);
    }
  }

  /**
   * Connection/database lifecycle invalidation: the shared metadata cache and the monotonic generation must update synchronously,
   * so a toolbar reload right after immediately sees the generation mismatch and does not treat the old
   * tableMeta as warm. Data-tab freshness stamps are cleared through a dynamic import to avoid a
   * circular dependency with queryStore; once the generation has changed, clearing freshness slightly later is safe.
   */
  function invalidateConnectionMetadataLifetime(connectionId: string, database?: string) {
    invalidateMetadataCaches({ connectionId, database });
    bumpMetadataGeneration(connectionId, database);
    // This import is a best-effort "clear freshness later" path: after disconnecting, data tabs'
    // tableMeta no longer counts as a warm cache, so clearing late is safe. Failures must therefore be swallowed here so a
    // chunk load failure (or a torn-down test environment) does not become an unhandled rejection.
    void import("@/stores/queryStore")
      .then(({ useQueryStore }) => {
        useQueryStore().staleConnectionDataTabMetadata(connectionId, database);
      })
      .catch(() => undefined);
  }

  function batchSidebarInvalidation(update: () => void) {
    sidebarObjectSearchRevisionBatchDepth++;
    try {
      update();
    } finally {
      sidebarObjectSearchRevisionBatchDepth--;
      if (!sidebarObjectSearchRevisionBatchDepth && sidebarObjectSearchRevisionBumpPending) {
        sidebarObjectSearchRevisionBumpPending = false;
        sidebarObjectSearchRevision.value++;
      }
    }
  }

  function cachedMetadataPage(scope: MetadataScopeInput) {
    return metadataListPageCache.get(scope, { allowStale: true });
  }

  function invalidateMetadataPage(match: MetadataCacheInvalidation) {
    if (pendingPages.size) {
      const matches = metadataCacheInvalidationMatcher(match);
      for (const [key, owner] of pendingPages) if (matches(owner)) pendingPages.delete(key);
    }
    return metadataListPageCache.invalidate(match);
  }

  function pendingTreeMetadataLoad(scope: MetadataScopeInput) {
    return metadataLoadCoordinator.inFlightPromise<void>(scope);
  }

  function forgetReusableTreeRevision(connectionId: string) {
    reusableTreeCacheRevisions.delete(connectionId);
  }

  function invalidateMetadataCaches(match: MetadataCacheInvalidation): number {
    const { tableName: _tableName, ...searchMatch } = match;
    const invalidatedSearchPages = invalidateMetadataPage({ ...searchMatch, kind: "sidebar-object-search-page" });
    if (sidebarObjectSearchRevisionBatchDepth > 0) sidebarObjectSearchRevisionBumpPending = true;
    else sidebarObjectSearchRevision.value += 1;
    for (const config of connections.value) {
      if ((config.db_type === "tdengine" || isNativePostgresTreeConfig(config)) && (!match.connectionId || match.connectionId === config.id)) {
        if (isNativePostgresTreeConfig(config)) bumpTableListSourceRevision(config.id);
        reusableTreeCacheRevisions.set(config.id, (reusableTreeCacheRevisions.get(config.id) ?? 0) + 1);
      }
    }
    return invalidatedSearchPages + invalidateMetadataPage(match) + invalidateTableMetadataCache(match) + invalidateObjectBrowserRowsCache(match);
  }

  function invalidateMetadataCachesByTreePrefix(prefix: string) {
    const [connectionId, database, schema, tableName] = prefix.split(":").map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
    if (!connectionId) return;
    invalidateMetadataCaches({
      connectionId,
      database: database || undefined,
      schema: schema || undefined,
      tableName: tableName && !tableName.startsWith("__") ? tableName : undefined,
    });
  }

  function invalidateMetadataCachesForNode(node: TreeNode, options?: { skipObjectCacheInvalidation?: boolean }) {
    if (!node.connectionId) return;
    const isObjectLeaf =
      node.type === "procedure" ||
      node.type === "function" ||
      node.type === "sequence" ||
      node.type === "synonym" ||
      node.type === "event" ||
      node.type === "job" ||
      node.type === "package" ||
      node.type === "package-body" ||
      node.type === "type" ||
      node.type === "type-body" ||
      node.type === "trigger";
    const tableName = isObjectLeaf ? node.objectName || node.label : node.tableName || (node.type === "table" || node.type === "view" || node.type === "materialized_view" || node.type === "mongo-collection" || node.type === "dynamodb-table" ? node.label : undefined);
    const match = {
      connectionId: node.connectionId,
      database: node.database || undefined,
      schema: node.schema || undefined,
      tableName,
    };
    invalidateMetadataCaches(match);
    // Connection-node refresh already awaited a strict object-cache invalidation;
    // skip the fire-and-forget duplicate so no late async deletion trails it.
    if (!options?.skipObjectCacheInvalidation) void invalidateObjectDdlCache(match);
  }

  function invalidateMetadataCache(connectionId: string, database?: string, schema?: string, tableName?: string) {
    const match = { connectionId, database, schema, tableName };
    invalidateMetadataCaches(match);
    void invalidateObjectDdlCache(match);
  }

  function isNativePostgresTreeConfig(config: ConnectionConfig | undefined): boolean {
    return pagesTablePartitionsWithRootPage(config) && !config?.connection_string?.trim().toLowerCase().startsWith("jdbc:");
  }

  function reusableTreeCacheRevision(node: TreeNode): number {
    return node.connectionId ? (reusableTreeCacheRevisions.get(node.connectionId) ?? 0) : 0;
  }

  return {
    clearConnectionRootMetadataLoad,
    invalidateConnectionMetadataLifetime,
    sidebarObjectSearchRevision,
    isNativePostgresTreeConfig,
    metadataGenerationFor,
    tableListSourceRevision,
    loadCachedMetadataListPage,
    metadataTraceLogger,
    reusableTreeCacheRevision,
    invalidateMetadataCachesByTreePrefix,
    invalidateMetadataCaches,
    bumpTableListSourceRevision,
    runTreeMetadataLoad,
    invalidateMetadataCachesForNode,
    invalidateMetadataCache,
    batchSidebarInvalidation,
    forgetReusableTreeRevision,
    cachedMetadataPage,
    invalidateMetadataPage,
    pendingTreeMetadataLoad,
  };
}
