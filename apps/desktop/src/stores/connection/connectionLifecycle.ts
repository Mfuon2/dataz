import { createPoolWarmup } from "./poolWarmup";
import { type createConnectionStatus, CONNECTION_ATTEMPT_CANCELLED_MESSAGE, SUPERSEDED_CONNECTION_ATTEMPT_MESSAGE, connectionErrorMessage, isSupersededConnectionAttempt, isCancelledConnectionAttempt } from "./connectionStatus";
import { cancelSchemaDiffTasksForConnection } from "@/lib/schema/schemaDiffCancellation";
import { ref, type Ref } from "vue";
import { gaussdbConnectionMode } from "@/lib/database/jdbcDialect";
import type { ConnectionConfig, ConnectionIdleClosedEvent, ConnectionLivenessMessage, TreeNode } from "@/types/database";
import { connectionSidebarSearchAliases } from "@/lib/sidebar/sidebarLayout";
import * as api from "@/lib/backend/api";
import type { useTunnelProfileStore } from "@/stores/tunnelProfileStore";
import { notifyConnectionStateChanged } from "@/lib/connection/connectionStateEvents";
import { connectionAttemptOriginalErrorMessage, connectionAttemptTimeoutMessage, connectionAttemptTimeoutMs } from "@/lib/connection/connectionAttemptTimeout";
import { disposeSqlServerActivityTracesForConnection, hasSqlServerActivityTraceForConnection } from "@/lib/sqlserver/sqlServerActivityTraceRuntime";
import type { useSettingsStore } from "@/stores/settingsStore";
import { isMysqlMissingPasswordFailure, isMysqlPasswordExpiredFailure, isSqliteMissingEncryptionPasswordFailure } from "@/lib/connection/connectionErrorHints";
import { connectionNeedsPasswordPrompt, pluginConnectionNeedsPasswordPrompt } from "@/lib/connection/connectionPassword";
import { isSavedCredential } from "@/lib/security/passwordViewer";
import { createFrontendPluginRegistry } from "@/lib/plugins/frontendPlugin";
import { connectionConfigFingerprint } from "@/lib/connection/connectionDatabaseInfo";
import { cancelObjectDdlLoadsForConnection } from "@/lib/metadata/objectDdlCache";
import { cancelObjectMetadataLoadsForConnection } from "@/lib/metadata/objectMetadataCache";
import { clearMetadataRuntimeCacheForConnection } from "@/lib/metadata/metadataRuntimeCache";
import { invalidateObjectBrowserRowsCache } from "@/lib/table/objectBrowserRowsCache";
import i18n, { currentLocale } from "@/i18n";
import { useToast } from "@/composables/useToast";

const CONNECTION_HEALTH_CHECK_TTL_MS = 2000;
const CONNECTION_HEALTH_CHECK_TIMEOUT_MS = 5000;
const DISCONNECT_REQUEST_TIMEOUT_MS = 5_000;
/**
 * Passive reconnect backoff / circuit breaker (applies only to background paths explicitly marked `passive: true`; user actions are never blocked).
 * Enterprise zero-trust / secure-access clients run an authorization check for every **new connection** to a protected database
 * and show a native "warning" dialog on failure, so if panel polling, auto-refresh or tab restore keep reconnecting after a fault,
 * the user sees a screen full of dialogs. This throttles passive reconnects after failures step by step: after the 1st failure no
 * connectDb for 15s, after the 2nd 60s, after the 3rd 5min; from the 4th on **passive reconnects stop entirely**
 * until any successful connection (including a manual one) clears the backoff.
 */
const AUTOMATIC_RECONNECT_BACKOFF_MS = [15_000, 60_000, 300_000] as const;

type BeforeConnectHandler = (config: ConnectionConfig) => Promise<void>;

/** Thrown when a no-save-password connection is connected without a typed password. */
export const CONNECTION_PASSWORD_REQUIRED_MESSAGE = "Password is required for this connection";
/**
 * Thrown by passive wake-ups (callers passing `skipIfClosedByUser`) when the user
 * explicitly closed the connection in this session and nothing reconnected it since.
 * Such callers should stay in a "closed" state and let the user reconnect on purpose.
 */
export const CONNECTION_CLOSED_BY_USER_MESSAGE = "Connection was closed by the user";

interface ConnectionLifecycleOptions {
  findConnectionNode: (id: string) => TreeNode | null;
  status: Pick<ReturnType<typeof createConnectionStatus>, "connectionErrors" | "connectionStateRevision" | "isCurrentConnectionStateRevision" | "bumpConnectionStateRevision" | "recordConnectionError" | "setConnectionError" | "clearConnectionError">;
  clearConnectionRootMetadataLoad: (id: string) => void;
  getConfig: (id: string) => ConnectionConfig | undefined;
  connectedIds: Ref<Set<string>>;
  tunnelProfileStore: ReturnType<typeof useTunnelProfileStore>;
  connections: Ref<ConnectionConfig[]>;
  persistConnections: (configs?: ConnectionConfig[], removedIds?: string[]) => Promise<void>;
  rebuildTreeNodes: () => void;
  normalizeConnection: (config: ConnectionConfig) => ConnectionConfig;
  ensureSqlServerLegacyCompatibilityComponentInstalled: (config: ConnectionConfig) => Promise<void>;
  syncMongoLegacyDriverFallback: (id: string, previousConfig: ConnectionConfig) => Promise<void>;
  applyOracleConnectMode: (id: string, mode: ConnectionConfig["oracle_connection_type"], fingerprint: string) => string;
  refreshConnectedDatabaseInfo: (id: string, config: ConnectionConfig, fingerprint: string, isCurrent: () => boolean) => Promise<void>;
  activeConnectionId: Ref<string | null>;
  refreshConnectionIdentifierQuote: (id: string, config: ConnectionConfig) => Promise<void>;
  refreshConnectionDatabaseModes: (id: string, config: ConnectionConfig) => Promise<void>;
  treeNodes: Ref<TreeNode[]>;
  clearEtcdAccessCapabilities: (id: string) => void;
  clearSidebarStorageCaches: (id: string, database?: string) => void;
  clearPrimaryVisibleObjectNames: (id: string) => void;
  clearConnectionIdentifierQuote: (id: string) => void;
  invalidateCompletionCache: (id: string, database?: string, options?: { preservePersisted?: boolean }) => void;
  forgetPagedTreeLists: (id: string) => void;
  clearLoadedChildrenCache: (prefix: string, options?: { deletePersisted?: boolean }) => void;
  invalidateSidebarTableSearchIndexesForConnection: (id: string, options: { preservePersisted: boolean }) => Promise<void>;
  invalidateConnectionMetadataLifetime: (id: string, database?: string) => void;
  settingsStore: ReturnType<typeof useSettingsStore>;
  removeConnection: (id: string) => Promise<void>;
  initFromDisk: () => Promise<void>;
  isSidebarSearchLoad: (id: string) => boolean;
  recordSidebarSearchConnectionFailure: (id: string, error: unknown) => void;
}

export function createConnectionLifecycle({
  findConnectionNode,
  status: { connectionErrors, connectionStateRevision, isCurrentConnectionStateRevision, bumpConnectionStateRevision, recordConnectionError, setConnectionError, clearConnectionError },
  clearConnectionRootMetadataLoad,
  getConfig,
  connectedIds,
  tunnelProfileStore,
  connections,
  persistConnections,
  rebuildTreeNodes,
  normalizeConnection,
  ensureSqlServerLegacyCompatibilityComponentInstalled,
  syncMongoLegacyDriverFallback,
  applyOracleConnectMode,
  refreshConnectedDatabaseInfo,
  activeConnectionId,
  refreshConnectionIdentifierQuote,
  refreshConnectionDatabaseModes,
  treeNodes,
  clearEtcdAccessCapabilities,
  clearSidebarStorageCaches,
  clearPrimaryVisibleObjectNames,
  clearConnectionIdentifierQuote,
  invalidateCompletionCache,
  forgetPagedTreeLists,
  clearLoadedChildrenCache,
  invalidateSidebarTableSearchIndexesForConnection,
  invalidateConnectionMetadataLifetime,
  settingsStore,
  removeConnection,
  initFromDisk,
  isSidebarSearchLoad,
  recordSidebarSearchConnectionFailure,
}: ConnectionLifecycleOptions) {
  /**
   * Connections the user **explicitly closed** in this session (sidebar "Close connection" / "Close N selected connections" / "Close all active
   * connections" / "Disconnect and forget password") and has not reconnected since.
   *
   * Why it exists: `ensureConnected` only knows "connected / not connected", with no "the user closed it" state,
   * so any passive wake-up (tab remount/activation, toolbar and panel prefetching dropdown options, plugin tab silent
   * self-heal) would quietly reconnect a connection the user just closed.
   *
   * Semantics (read before changing):
   * - Consumed only by passive wake-ups that pass `skipIfClosedByUser`; user entry points (clicking the sidebar connection node, Run /
   *   EXPLAIN, opening table data or a query tab, the "Reconnect" button) connect as usual and clear the flag.
   * - System-side disconnects do not set the flag (plugin tab closing releases its connection, reconnect retirement after a password change, connection deletion);
   *   they must not make later user actions do nothing.
   * - Memory only: cleared naturally on page reload or restart, so restore flows (tab self-heal from dbx-plugin-ssh#144) still work.
   */
  const userClosedConnectionIds = ref<Set<string>>(new Set());
  const lastConnectionHealthCheckAt = ref<Record<string, number>>({});
  const connectionHealthChecks = new Map<string, { revision: number; promise: Promise<boolean> }>();
  const { warmConnection, clearPoolWarmup } = createPoolWarmup((id) => connectedIds.value.has(id));
  const connectingIds = ref<Set<string>>(new Set());
  const connectInFlight = new Map<string, Promise<void>>();
  // Auto-reconnect cooldown: connection id -> cooldown deadline (Unix ms) and the latest failure.
  // Only blocks automatic/passive reconnects; connect() and forceReconnect clear it.
  const automaticReconnectBlockedUntil = new Map<string, number>();
  const automaticReconnectBlockedError = new Map<string, unknown>();
  const automaticReconnectFailureCount = new Map<string, number>();
  const disconnectInFlight = new Map<string, Promise<void>>();
  const credentialCloseInFlight = new Map<string, Promise<void>>();
  const disconnectInFlightScoped = new Map<string, boolean>();
  const passwordChangeReconnectRequired = new Map<string, "retiring" | "ready">();
  const cancelDisconnectInFlight = new Map<string, Promise<void>>();
  const activeLocalConnectionAttempts = new Map<string, number>();
  const cancelledLocalConnectionAttempts = new Map<string, Set<number>>();
  const successfulLocalConnectionAttempts = new Map<string, number>();
  // Local wall-clock time (Unix ms) at which each connection last established a session. Used to detect late backend
  // idle-disconnect events: if the connect time is later than the event's `closedAtMs`, the event describes the previous session.
  const connectionConnectedAtMs = new Map<string, number>();
  const sharedConnectionStateRequests = new Map<string, number>();
  let nextLocalConnectionAttempt = 0;
  let beforeConnectHandler: BeforeConnectHandler | null = null;

  function beginLocalConnectionAttempt(connectionId: string): number {
    const attempt = ++nextLocalConnectionAttempt;
    bumpConnectionStateRevision(connectionId);
    activeLocalConnectionAttempts.set(connectionId, attempt);
    connectingIds.value.add(connectionId);
    const node = findConnectionNode(connectionId);
    if (node) node.isLoading = true;
    return attempt;
  }

  function markSuccessfulLocalConnectionAttempt(connectionId: string, attempt: number) {
    successfulLocalConnectionAttempts.set(connectionId, attempt);
  }

  function forgetSuccessfulLocalConnectionAttempt(connectionId: string) {
    successfulLocalConnectionAttempts.delete(connectionId);
  }

  function isCurrentLocalConnectionAttempt(connectionId: string, attempt: number): boolean {
    return activeLocalConnectionAttempts.get(connectionId) === attempt;
  }

  function isCancelledLocalConnectionAttempt(connectionId: string, attempt: number): boolean {
    return cancelledLocalConnectionAttempts.get(connectionId)?.has(attempt) === true;
  }

  function getLocalConnectionAttempt(connectionId: string): number | undefined {
    return activeLocalConnectionAttempts.get(connectionId);
  }

  function finishLocalConnectionAttempt(connectionId: string, attempt: number) {
    if (isCancelledLocalConnectionAttempt(connectionId, attempt)) {
      const attempts = cancelledLocalConnectionAttempts.get(connectionId);
      attempts?.delete(attempt);
      if (attempts?.size === 0) {
        cancelledLocalConnectionAttempts.delete(connectionId);
      }
    }
    if (!isCurrentLocalConnectionAttempt(connectionId, attempt)) return;
    activeLocalConnectionAttempts.delete(connectionId);
    connectingIds.value.delete(connectionId);
    clearConnectionNodeLoading(connectionId);
  }

  function cancelLocalConnectionAttempt(connectionId: string): boolean {
    const attempt = activeLocalConnectionAttempts.get(connectionId);
    if (attempt == null) return false;
    const attempts = cancelledLocalConnectionAttempts.get(connectionId) ?? new Set<number>();
    attempts.add(attempt);
    cancelledLocalConnectionAttempts.set(connectionId, attempts);
    activeLocalConnectionAttempts.delete(connectionId);
    connectingIds.value.delete(connectionId);
    clearConnectionNodeLoading(connectionId);
    clearConnectionRootMetadataLoad(connectionId);
    connectInFlight.delete(connectionId);
    return true;
  }

  function getBlockingDisconnectInFlight(connectionId: string): Promise<void> | undefined {
    const credentialClose = credentialCloseInFlight.get(connectionId);
    if (credentialClose) return credentialClose;
    return disconnectInFlightScoped.get(connectionId) ? undefined : disconnectInFlight.get(connectionId);
  }

  /** True while any disconnect for the connection is in flight (full or scoped). */
  function hasDisconnectInFlight(connectionId: string): boolean {
    return credentialCloseInFlight.has(connectionId) || disconnectInFlight.has(connectionId);
  }

  /** Connections the user explicitly closed and has not reconnected since (see `userClosedConnectionIds`). */
  function isConnectionClosedByUser(connectionId: string): boolean {
    return !!connectionId && userClosedConnectionIds.value.has(connectionId);
  }

  function markConnectionClosedByUser(connectionId: string): void {
    if (!connectionId || userClosedConnectionIds.value.has(connectionId)) return;
    const next = new Set(userClosedConnectionIds.value);
    next.add(connectionId);
    userClosedConnectionIds.value = next;
  }

  /**
   * Once the connection is actually up the flag must go, otherwise the tab UI stays stuck on the "connection closed" empty state:
   * after the user reconnects from the sidebar, presses Run, or enters the password in the dialog, the flag must stop blocking passive wake-ups.
   */
  function clearConnectionClosedByUser(connectionId: string): void {
    if (!connectionId || !userClosedConnectionIds.value.has(connectionId)) return;
    const next = new Set(userClosedConnectionIds.value);
    next.delete(connectionId);
    userClosedConnectionIds.value = next;
  }

  async function waitForBlockingDisconnectInFlight(connectionId: string): Promise<void> {
    const pending = getBlockingDisconnectInFlight(connectionId);
    if (pending) await pending;
  }

  function trackDisconnectRequest(connectionId: string, request: Promise<void>, scoped: boolean): Promise<void> {
    const bounded = withDisconnectRequestTimeout(connectionId, request);
    const tracked = bounded
      .catch((error) => {
        console.warn("[Dataz][connection:disconnect-error]", { connectionId, error });
      })
      .finally(() => {
        if (disconnectInFlight.get(connectionId) === tracked) {
          disconnectInFlight.delete(connectionId);
          disconnectInFlightScoped.delete(connectionId);
        }
      });
    disconnectInFlight.set(connectionId, tracked);
    disconnectInFlightScoped.set(connectionId, scoped);
    return bounded;
  }

  function startDisconnectRequest(connectionId: string, metadataDrain?: Promise<void>, expectedConfigFingerprint?: string, beforeDisconnect?: () => Promise<void>): Promise<void> {
    const pendingCredentialClose = credentialCloseInFlight.get(connectionId);
    if (pendingCredentialClose) return pendingCredentialClose;
    const clientAttempt = activeLocalConnectionAttempts.get(connectionId) ?? successfulLocalConnectionAttempts.get(connectionId);
    const disconnectIfCurrent = () => {
      const config = getConfig(connectionId);
      if (expectedConfigFingerprint && (!config || connectionConfigFingerprint(config) !== expectedConfigFingerprint)) return;
      return api.disconnectDb(connectionId, clientAttempt);
    };
    if (beforeDisconnect) {
      // Register before any asynchronous retirement work. A scoped pool teardown
      // may normally overlap reconnect, but a pending forget must never do so.
      const request = Promise.resolve().then(async () => {
        let retirementFailed = false;
        let retirementError: unknown;
        try {
          await beforeDisconnect();
        } catch (error) {
          retirementFailed = true;
          retirementError = error;
        }
        try {
          const poolRequest = metadataDrain ? metadataDrain.then(disconnectIfCurrent) : Promise.resolve(disconnectIfCurrent());
          await trackDisconnectRequest(connectionId, poolRequest, clientAttempt != null);
        } catch (error) {
          if (!retirementFailed) throw error;
        }
        if (retirementFailed) throw retirementError;
      });
      const tracked = request.finally(() => {
        if (credentialCloseInFlight.get(connectionId) === tracked) credentialCloseInFlight.delete(connectionId);
      });
      // Disconnect also awaits UI persistence; observe an early rejection now.
      void tracked.catch(() => undefined);
      credentialCloseInFlight.set(connectionId, tracked);
      return tracked;
    }
    let request: Promise<void>;
    try {
      request = metadataDrain ? metadataDrain.then(disconnectIfCurrent) : Promise.resolve(disconnectIfCurrent());
    } catch (error) {
      request = Promise.reject(error);
    }
    return trackDisconnectRequest(connectionId, request, clientAttempt != null);
  }

  function cancelDisconnectKey(connectionId: string, attempt: number): string {
    return `${connectionId}:${attempt}`;
  }

  function startCancelDisconnectRequest(connectionId: string, attempt: number): Promise<void> {
    const key = cancelDisconnectKey(connectionId, attempt);
    const existing = cancelDisconnectInFlight.get(key);
    if (existing) return existing;
    let request: Promise<void>;
    try {
      request = api.disconnectDb(connectionId, attempt);
    } catch (error) {
      request = Promise.reject(error);
    }
    const tracked = withDisconnectRequestTimeout(connectionId, request)
      .catch((error) => {
        console.warn("[Dataz][connection:cancel-disconnect-error]", { connectionId, attempt, error });
        throw error;
      })
      .finally(() => {
        if (cancelDisconnectInFlight.get(key) === tracked) {
          cancelDisconnectInFlight.delete(key);
        }
      });
    cancelDisconnectInFlight.set(key, tracked);
    return tracked;
  }

  async function cleanupResolvedCancelledConnectionAttempt(connectionId: string, attempt: number) {
    try {
      // A cancel request can reach the backend before connect_db registers the
      // attempt, so clean again if that cancelled connect later returns a pool.
      await withDisconnectRequestTimeout(connectionId, api.disconnectDb(connectionId, attempt));
    } catch (error) {
      console.warn("[Dataz][connection:cancel-result-cleanup-error]", { connectionId, attempt, error });
    }
  }

  async function ensureLocalConnectionAttemptActiveAfterConnectResult(connectionId: string, attempt: number, cleanupConnectionId: string) {
    if (isCancelledLocalConnectionAttempt(connectionId, attempt)) {
      await cleanupResolvedCancelledConnectionAttempt(cleanupConnectionId, attempt);
      throw new Error(CONNECTION_ATTEMPT_CANCELLED_MESSAGE);
    }
    ensureLocalConnectionAttemptActive(connectionId, attempt);
  }

  function ensureLocalConnectionAttemptActive(connectionId: string, attempt: number) {
    if (isCancelledLocalConnectionAttempt(connectionId, attempt)) {
      throw new Error(CONNECTION_ATTEMPT_CANCELLED_MESSAGE);
    }
    if (!isCurrentLocalConnectionAttempt(connectionId, attempt)) {
      throw new Error(SUPERSEDED_CONNECTION_ATTEMPT_MESSAGE);
    }
  }

  function markConnectionHealthChecked(connectionId: string) {
    lastConnectionHealthCheckAt.value[connectionId] = Date.now();
  }

  function clearConnectionPoolState(connectionId: string) {
    clearPoolWarmup(connectionId);
    if (!lastConnectionHealthCheckAt.value[connectionId]) return;
    delete lastConnectionHealthCheckAt.value[connectionId];
  }

  function hasRecentConnectionHealthCheck(connectionId: string) {
    const checkedAt = lastConnectionHealthCheckAt.value[connectionId];
    return typeof checkedAt === "number" && Date.now() - checkedAt < CONNECTION_HEALTH_CHECK_TTL_MS;
  }

  function clearConnectionNodeLoading(connectionId: string) {
    const node = findConnectionNode(connectionId);
    if (node) node.isLoading = false;
  }

  async function checkConnectionHealthWithTimeout(connectionId: string): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        api.checkConnectionHealth(connectionId),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`Connection health check timed out after ${Math.ceil(CONNECTION_HEALTH_CHECK_TIMEOUT_MS / 1000)}s.`));
          }, CONNECTION_HEALTH_CHECK_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function withDisconnectRequestTimeout(connectionId: string, promise: Promise<void>): Promise<void> {
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void promise.catch((error) => {
      if (timedOut) console.warn("[Dataz][connection:disconnect-late-error]", { connectionId, error });
    });
    try {
      await Promise.race([
        promise,
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            timedOut = true;
            console.warn("[Dataz][connection:disconnect-timeout]", { connectionId, timeoutMs: DISCONNECT_REQUEST_TIMEOUT_MS });
            resolve();
          }, DISCONNECT_REQUEST_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** In auto-reconnect backoff? (only for reconnects not explicitly triggered by the user; see ensureConnected) */
  function automaticReconnectCooldownRemainingMs(connectionId: string): number {
    return Math.max(0, (automaticReconnectBlockedUntil.get(connectionId) ?? 0) - Date.now());
  }

  function clearAutomaticReconnectCooldown(connectionId: string) {
    automaticReconnectBlockedUntil.delete(connectionId);
    automaticReconnectBlockedError.delete(connectionId);
    automaticReconnectFailureCount.delete(connectionId);
  }

  function noteAutomaticReconnectFailure(connectionId: string, error: unknown) {
    const failures = (automaticReconnectFailureCount.get(connectionId) ?? 0) + 1;
    automaticReconnectFailureCount.set(connectionId, failures);
    automaticReconnectBlockedError.set(connectionId, error);
    if (failures > AUTOMATIC_RECONNECT_BACKOFF_MS.length) {
      // Repeated failures: stop auto-reconnecting and wait for an explicit user retry (avoids endlessly triggering third-party security clients).
      automaticReconnectBlockedUntil.set(connectionId, Number.POSITIVE_INFINITY);
      return;
    }
    automaticReconnectBlockedUntil.set(connectionId, Date.now() + AUTOMATIC_RECONNECT_BACKOFF_MS[failures - 1]);
  }

  function automaticReconnectCooldownError(connectionId: string): Error {
    const lastError = automaticReconnectBlockedError.get(connectionId);
    return lastError instanceof Error ? lastError : new Error(connectionErrorMessage(lastError));
  }

  async function withConnectionAttemptTimeout<T>(promise: Promise<T>, config: ConnectionConfig): Promise<T> {
    const timeoutMs = connectionAttemptTimeoutMs(config, tunnelProfileStore.profileById);
    const timeoutMessage = connectionAttemptTimeoutMessage(timeoutMs);
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void promise.then(
      (connectionId) => {
        if (!timedOut) return;
        const cleanupConnectionId = typeof connectionId === "string" && connectionId ? connectionId : config.id;
        if (connectedIds.value.has(cleanupConnectionId)) return;
        void api.disconnectDb(cleanupConnectionId).catch((error) => {
          console.warn("[Dataz][connection:timeout-cleanup-failed]", { connectionId: cleanupConnectionId, error });
        });
      },
      (error) => {
        if (!timedOut) return;
        const current = connectionErrors.value[config.id];
        if (!current || (current !== timeoutMessage && !current.startsWith(`${timeoutMessage}\n\n`))) return;
        recordConnectionError(config.id, connectionAttemptOriginalErrorMessage(timeoutMessage, connectionErrorMessage(error)));
      },
    );
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            reject(new Error(timeoutMessage));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Query whether this connection already has a transient password stored in the
   * backend session-credential store (a `save_password === false` connection that
   * was connected once this run). Used to skip the interactive password prompt on
   * later connects. Only returns a boolean — the password itself never leaves the
   * backend process memory.
   */
  async function hasSessionCredential(connectionId: string): Promise<boolean> {
    try {
      return await api.sessionCredentialStatus(connectionId);
    } catch {
      // Status query failure is treated as "no credential": falling back to the
      // interactive prompt is the safe, well-known path.
      return false;
    }
  }

  async function retireSessionCredentialIfPresent(connectionId: string): Promise<void> {
    if (!(await api.sessionCredentialStatus(connectionId))) return;
    try {
      await api.forgetSessionCredential(connectionId);
    } catch (error) {
      const alreadyGone = `Connection has no transient session credential to forget: ${connectionId}`;
      if (connectionErrorMessage(error) === alreadyGone && !(await api.sessionCredentialStatus(connectionId))) return;
      throw error;
    }
  }

  /**
   * Prompt for a transient password when saving is disabled, or when a server
   * confirms that a metadata-only synced connection sent no password. The
   * password is used for the immediate `connectDb` call and is persisted only
   * after a successful connection when the user selects "remember password".
   */
  async function ensureConnectionPassword(config: ConnectionConfig, force = false): Promise<{ config: ConnectionConfig; rememberPassword: boolean }> {
    if (!force && (config.save_password !== false || (config.password && !isSavedCredential(config.password)))) return { config, rememberPassword: false };
    const { useConnectionPasswordPromptStore } = await import("@/stores/connectionPasswordPromptStore");
    const result = await useConnectionPasswordPromptStore().requestPassword({
      connectionId: config.id,
      connectionName: config.name,
    });
    if (!result) throw new Error(CONNECTION_PASSWORD_REQUIRED_MESSAGE);
    return { config: { ...config, password: result.password }, rememberPassword: result.rememberPassword };
  }

  /**
   * Manifest re-check for plugin connections that the save_password heuristic
   * already flagged. The prompt can only fill the `password`-bound field, so
   * when the manifest does not require it for the connection's external_config
   * (SSH private-key / agent auth), connecting proceeds without prompting
   * instead of failing with "Password is required". Non-plugin configs always
   * prompt (the heuristic decided already). Callers must evaluate
   * `connectionNeedsPasswordPrompt` synchronously first so the common
   * no-prompt path keeps its microtask cadence.
   */
  async function pluginConnectionPasswordPromptNeeded(config: ConnectionConfig): Promise<boolean> {
    if (config.db_type !== "plugin") return true;
    if (!config.plugin_id || !config.plugin_connection_provider) return false;
    try {
      const registry = createFrontendPluginRegistry(await api.listPlugins(), currentLocale());
      const provider = registry.listConnectionProviders().find((entry) => entry.plugin.manifest.id === config.plugin_id && entry.contribution.id === config.plugin_connection_provider);
      if (!provider) return false;
      return pluginConnectionNeedsPasswordPrompt(provider.contribution.fields, config.external_config);
    } catch {
      // Manifest unavailable: keep the pre-manifest behavior (prompt) instead of
      // silently connecting a connection that may genuinely need a password.
      return true;
    }
  }

  async function persistRememberedConnectionPassword(config: ConnectionConfig, rememberPassword: boolean, expectedConfigFingerprint: string, localAttempt: number): Promise<string | undefined> {
    if (!rememberPassword || !isCurrentLocalConnectionAttempt(config.id, localAttempt)) return;
    const index = connections.value.findIndex((connection) => connection.id === config.id);
    if (index < 0) return;
    if (connectionConfigFingerprint(connections.value[index]) !== expectedConfigFingerprint) return;
    const nextConnections = [...connections.value];
    nextConnections[index] = { ...nextConnections[index], password: config.password, save_password: true };
    await persistConnections(nextConnections);
    const current = getConfig(config.id);
    if (!isCurrentLocalConnectionAttempt(config.id, localAttempt) || !current || connectionConfigFingerprint(current) !== expectedConfigFingerprint) {
      await persistConnections();
      return;
    }
    connections.value = nextConnections;
    rebuildTreeNodes();
    return connectionConfigFingerprint(nextConnections[index]!);
  }

  async function retryConnectAfterExpiredPassword(config: ConnectionConfig, localAttempt: number, error: unknown, defaultRememberPassword: boolean): Promise<{ config: ConnectionConfig; id: string; rememberPassword: boolean; overrideRememberPassword: boolean }> {
    const message = connectionErrorMessage(error);
    if (!isMysqlPasswordExpiredFailure(config, message)) throw error;
    const { useExpiredPasswordPromptStore } = await import("@/stores/expiredPasswordPromptStore");
    const prompted = await useExpiredPasswordPromptStore().requestPasswordReset({
      connectionId: config.id,
      connectionName: config.name,
      username: config.username || undefined,
      defaultUpdateSavedPassword: config.save_password !== false || defaultRememberPassword,
      onSubmit: (newPassword) => api.changeExpiredPassword(config, newPassword),
    });
    if (!prompted) throw error;
    const updatedConfig = { ...config, password: prompted.newPassword };
    ensureLocalConnectionAttemptActive(updatedConfig.id, localAttempt);
    const id = await withConnectionAttemptTimeout(api.connectDb(updatedConfig, localAttempt), updatedConfig);
    return {
      config: updatedConfig,
      id,
      rememberPassword: prompted.updateSavedPassword,
      overrideRememberPassword: true,
    };
  }

  async function connectDbWithPasswordRetry(
    config: ConnectionConfig,
    localAttempt: number,
    defaultRememberPassword = false,
  ): Promise<{ config: ConnectionConfig; id: string; rememberPassword: boolean; overrideRememberPassword?: boolean; oracleConnectVariant?: ConnectionConfig["oracle_connection_type"] }> {
    if (config.db_type === "oracle" && !config.one_time && config.oracle_connection_type !== "tns" && !config.connection_string?.trim()) {
      const result = await withConnectionAttemptTimeout(api.connectDbWithInfo(config, localAttempt), config);
      return { config, id: result.id, rememberPassword: false, oracleConnectVariant: result.oracleConnectVariant };
    }
    try {
      const id = await withConnectionAttemptTimeout(api.connectDb(config, localAttempt), config);
      return { config, id, rememberPassword: false };
    } catch (error) {
      const message = connectionErrorMessage(error);
      if (isMysqlPasswordExpiredFailure(config, message)) {
        return retryConnectAfterExpiredPassword(config, localAttempt, error, defaultRememberPassword);
      }
      if (!isMysqlMissingPasswordFailure(config, message) && !isSqliteMissingEncryptionPasswordFailure(config, message)) throw error;
      const prompted = await ensureConnectionPassword(config, true);
      config = prompted.config;
      ensureLocalConnectionAttemptActive(config.id, localAttempt);
      try {
        const id = await withConnectionAttemptTimeout(api.connectDb(config, localAttempt), config);
        return { config, id, rememberPassword: prompted.rememberPassword };
      } catch (retryError) {
        if (isMysqlPasswordExpiredFailure(config, connectionErrorMessage(retryError))) {
          return retryConnectAfterExpiredPassword(config, localAttempt, retryError, defaultRememberPassword || prompted.rememberPassword);
        }
        throw retryError;
      }
    }
  }

  async function connect(config: ConnectionConfig) {
    config = normalizeConnection(config);
    const passwordChangeState = passwordChangeReconnectRequired.get(config.id);
    if (passwordChangeState === "retiring") throw new Error(i18n.global.t("userAdmin.passwordChangedCleanupFailed"));
    let expectedConfigFingerprint = connectionConfigFingerprint(getConfig(config.id) ?? config);
    if (getBlockingDisconnectInFlight(config.id)) await waitForBlockingDisconnectInFlight(config.id);
    if (passwordChangeReconnectRequired.get(config.id) !== passwordChangeState) throw new Error(i18n.global.t("userAdmin.passwordChangedReconnect"));
    // Explicit user connect: clear the auto-reconnect cooldown so "connect/retry" always really tries again.
    clearAutomaticReconnectCooldown(config.id);
    const localAttempt = beginLocalConnectionAttempt(config.id);
    const metadataRevision = connectionStateRevision(config.id);
    try {
      let rememberPassword = false;
      if (passwordChangeState === "ready") {
        const prompted = await ensureConnectionPassword({ ...config, password: "", save_password: false }, true);
        config = prompted.config;
        rememberPassword = prompted.rememberPassword;
      } else if (connectionNeedsPasswordPrompt(config) && (await pluginConnectionPasswordPromptNeeded(config)) && (isConnectionClosedByUser(config.id) || !(await hasSessionCredential(config.id)))) {
        const prompted = await ensureConnectionPassword(config);
        config = prompted.config;
        rememberPassword = prompted.rememberPassword;
      }
      await beforeConnectHandler?.(config);
      if (config.db_type === "sqlserver") {
        await ensureSqlServerLegacyCompatibilityComponentInstalled(config);
      }
      ensureLocalConnectionAttemptActive(config.id, localAttempt);
      const connection = await connectDbWithPasswordRetry(config, localAttempt, rememberPassword);
      config = connection.config;
      rememberPassword = connection.overrideRememberPassword ? connection.rememberPassword : rememberPassword || connection.rememberPassword;
      const id = connection.id;
      const isCurrentMetadata = () => isCurrentConnectionStateRevision(config.id, metadataRevision) && (isCurrentLocalConnectionAttempt(config.id, localAttempt) || (successfulLocalConnectionAttempts.get(config.id) === localAttempt && connectedIds.value.has(id)));
      await ensureLocalConnectionAttemptActiveAfterConnectResult(config.id, localAttempt, id);
      await syncMongoLegacyDriverFallback(id, config);
      await ensureLocalConnectionAttemptActiveAfterConnectResult(config.id, localAttempt, id);
      expectedConfigFingerprint = applyOracleConnectMode(id, connection.oracleConnectVariant, expectedConfigFingerprint);
      const refreshMetadataBeforeReady = config.db_type === "kingbase" || (config.db_type === "gaussdb" && gaussdbConnectionMode(config) === "dws");
      if (config.db_type !== "plugin" && refreshMetadataBeforeReady) {
        // Kingbase parsing needs the live mode; DWS needs the current product version.
        // Metadata remains optional: refreshConnectedDatabaseInfo swallows failures.
        await refreshConnectedDatabaseInfo(id, { ...config, id }, expectedConfigFingerprint, isCurrentMetadata);
        await ensureLocalConnectionAttemptActiveAfterConnectResult(config.id, localAttempt, id);
      }
      passwordChangeReconnectRequired.delete(config.id);
      activeConnectionId.value = id;
      markConnectionConnected(id);
      // A successful explicit connect ends the "closed by user" state, so later passive wake-ups from the tab UI can take part again.
      clearConnectionClosedByUser(config.id);
      clearConnectionClosedByUser(id);
      if (config.db_type !== "plugin") {
        await refreshConnectionIdentifierQuote(id, { ...config, id });
        ensureLocalConnectionAttemptActive(config.id, localAttempt);
        // Compatibility modes warm asynchronously; the QueryEditor watcher and the
        // backend's own A-mode/EXISTS validation make a cold map safe.
        void refreshConnectionDatabaseModes(id, { ...config, id });
      }
      if (id !== config.id) markSuccessfulLocalConnectionAttempt(config.id, localAttempt);
      markSuccessfulLocalConnectionAttempt(id, localAttempt);
      markConnectionHealthChecked(id);
      clearConnectionError(config.id);
      if (id !== config.id) clearConnectionError(id);
      clearAutomaticReconnectCooldown(config.id);
      if (id !== config.id) clearAutomaticReconnectCooldown(id);

      const existing = findConnectionNode(id);
      if (existing) {
        existing.label = config.name;
        existing.type = "connection";
        existing.searchAliases = connectionSidebarSearchAliases(config);
        existing.connectionId = id;
        existing.comment = config.note || null;
        existing.children = existing.children || [];
      } else {
        treeNodes.value.push({
          id,
          label: config.name,
          type: "connection",
          searchAliases: connectionSidebarSearchAliases(config),
          connectionId: id,
          isExpanded: false,
          children: [],
          comment: config.note || null,
        });
      }
      let metadataConfigFingerprint = expectedConfigFingerprint;
      try {
        metadataConfigFingerprint = (await persistRememberedConnectionPassword(config, rememberPassword, expectedConfigFingerprint, localAttempt)) ?? expectedConfigFingerprint;
      } catch (error) {
        if (isCurrentLocalConnectionAttempt(config.id, localAttempt)) setConnectionError(id, i18n.global.t("connection.rememberPasswordSaveFailed", { message: connectionErrorMessage(error) }));
      }
      ensureLocalConnectionAttemptActive(config.id, localAttempt);
      if (config.db_type !== "plugin" && !refreshMetadataBeforeReady) void refreshConnectedDatabaseInfo(id, { ...config, id }, metadataConfigFingerprint, isCurrentMetadata);
      return id;
    } catch (e) {
      if (isCancelledLocalConnectionAttempt(config.id, localAttempt)) {
        throw new Error(CONNECTION_ATTEMPT_CANCELLED_MESSAGE);
      }
      if (isCancelledConnectionAttempt(e) || isSupersededConnectionAttempt(e)) {
        if (isCurrentLocalConnectionAttempt(config.id, localAttempt)) clearConnectionError(config.id);
      } else {
        recordConnectionError(config.id, e);
      }
      throw e;
    } finally {
      finishLocalConnectionAttempt(config.id, localAttempt);
    }
  }

  async function cancelConnecting(connectionId: string): Promise<boolean> {
    const localAttempt = getLocalConnectionAttempt(connectionId);
    if (localAttempt == null) return false;
    const disconnectRequest = startCancelDisconnectRequest(connectionId, localAttempt);
    const cancelled = cancelLocalConnectionAttempt(connectionId);
    if (!cancelled) return false;
    clearConnectionError(connectionId);
    connectedIds.value.delete(connectionId);
    clearEtcdAccessCapabilities(connectionId);
    clearSidebarStorageCaches(connectionId);
    clearPrimaryVisibleObjectNames(connectionId);
    clearConnectionIdentifierQuote(connectionId);
    clearConnectionPoolState(connectionId);
    if (activeConnectionId.value === connectionId) activeConnectionId.value = null;
    invalidateCompletionCache(connectionId, undefined, { preservePersisted: true });
    cancelObjectDdlLoadsForConnection(connectionId);
    cancelObjectMetadataLoadsForConnection(connectionId);
    await disconnectRequest;
    return true;
  }

  /**
   * Marks a connection offline in the sidebar without the full teardown that
   * `disconnect` performs (no tab closing, no pool teardown). Used when a
   * plugin reports its live session died (e.g. `ssh/session/state
   * disconnected`) so the tree reflects the real transport state.
   */
  function markConnectionOffline(connectionId: string) {
    connectedIds.value.delete(connectionId);
    const node = findConnectionNode(connectionId);
    if (node) {
      node.isLoading = false;
    }
    clearConnectionPoolState(connectionId);
  }

  /**
   * Re-check one connection against the backend and grey it out when it has no pool left.
   *
   * The confirmation is the read-only `api.connectionIsOpen`, never `checkConnectionHealth`:
   * the latter removes unhealthy pools and is the path `ensureConnected` uses to reconnect, so
   * confirming with it would turn a background probe into a reconnect and an error banner.
   *
   * A failed confirm says nothing about the connection, so it leaves the sidebar untouched.
   */
  async function confirmConnectionLiveness(connectionId: string): Promise<void> {
    if (!connectionId || !connectedIds.value.has(connectionId)) return;
    const stateRevision = connectionStateRevision(connectionId);
    let open: boolean;
    try {
      open = await api.connectionIsOpen(connectionId);
    } catch (error) {
      console.warn("[Dataz] connection liveness confirm failed:", error);
      return;
    }
    if (open) return;
    // A late confirm must not undo an explicit disconnect or a newer reconnect.
    if (!isCurrentConnectionStateRevision(connectionId, stateRevision)) return;
    if (!connectedIds.value.has(connectionId)) return;
    markConnectionOffline(connectionId);
  }

  /**
   * Apply a message from the backend connection-liveness channel (#4339).
   *
   * `lost` is published only once the connection has no pools left, but it is asynchronous, so
   * it is confirmed before the sidebar changes: a message generated before a reconnect but
   * delivered after it confirms as "open" and is dropped.
   *
   * `resync` is sent when the transport skipped messages. Those are gone for good, so every
   * connection this frontend still shows as connected is re-checked. Without it a dropped loss
   * would leave its sidebar green until the user happened to touch that connection — the very
   * bug this channel exists to fix.
   */
  async function handleConnectionLivenessMessage(message: ConnectionLivenessMessage): Promise<void> {
    if (!message) return;
    if (message.kind === "resync") {
      // Sequential on purpose: resync only happens after a transport lag, and one probe in
      // flight at a time keeps a large connected set from stampeding the backend.
      // Snapshot the ids: the confirm below removes entries from this set as it flips them.
      for (const connectionId of Array.from(connectedIds.value)) {
        await confirmConnectionLiveness(connectionId);
      }
      return;
    }
    // Defensive against a newer backend sending a kind this build does not know.
    if (message.kind !== "lost") return;
    await confirmConnectionLiveness(message.connectionId);
  }

  /**
   * Mark the connection as connected and record the local wall-clock time this session was established.
   *
   * Every "connected" path must go through here, otherwise `handleConnectionIdleClosed` cannot tell whether a backend event
   * predates the current session (see the "late event" note on that function).
   */
  function markConnectionConnected(connectionId: string, notifyOtherWindows = true): void {
    connectedIds.value.add(connectionId);
    connectionConnectedAtMs.set(connectionId, Date.now());
    if (notifyOtherWindows) void notifyConnectionStateChanged({ connectionId });
  }

  async function syncSharedConnectionState(connectionId: string, closedByUser = false): Promise<void> {
    const config = getConfig(connectionId);
    if (!config || connectingIds.value.has(connectionId) || hasDisconnectInFlight(connectionId)) return;
    const revision = connectionStateRevision(connectionId);
    const fingerprint = connectionConfigFingerprint(config);
    const request = (sharedConnectionStateRequests.get(connectionId) ?? 0) + 1;
    sharedConnectionStateRequests.set(connectionId, request);
    let open: boolean;
    try {
      open = await api.connectionIsOpen(connectionId);
    } catch (error) {
      console.warn("[Dataz][connection:state-confirm]", error);
      return;
    }
    const current = getConfig(connectionId);
    if (!current || connectionConfigFingerprint(current) !== fingerprint || !isCurrentConnectionStateRevision(connectionId, revision) || sharedConnectionStateRequests.get(connectionId) !== request || connectingIds.value.has(connectionId) || hasDisconnectInFlight(connectionId)) return;
    // Remote notifications are hints. Read the shared backend pool without
    // connecting, closing tabs, expanding the tree, or changing the selection.
    if (open) {
      if (!connectedIds.value.has(connectionId)) {
        markConnectionConnected(connectionId, false);
        clearConnectionError(connectionId);
        clearAutomaticReconnectCooldown(connectionId);
      }
      clearConnectionClosedByUser(connectionId);
    } else {
      if (connectedIds.value.has(connectionId)) {
        bumpConnectionStateRevision(connectionId);
        markConnectionOffline(connectionId);
      }
      if (closedByUser) markConnectionClosedByUser(connectionId);
    }
  }

  /**
   * Handle the backend "idle auto-disconnect" event (issue #12112): the connection's pool was idle longer than
   * `idle_disconnect_secs` and the backend closed it.
   *
   * This is a system-triggered disconnect, not a user close, so it reuses `disconnect` with
   * `skipTabHandling: true` to skip tab policy handling: whatever `disconnectTabHandlingMode` the user configured,
   * the connection's open query tabs and results are kept (same idea as the "delete connection" flow); it also passes
   * `markClosedByUser: false` so no "closed by user" flag is written and the tab can reconnect automatically through the existing
   * `ensureConnected` the next time it is triggered.
   *
   * Null and idempotency guards: if connectionId is missing, the connection config was deleted, or the connection is not in the connected set,
   * return without throwing or showing another notice (the backend may send the same disconnect event more than once).
   *
   * Late event guard: the event channel (especially web SSE) may buffer, so the event can arrive after the connection was re-established;
   * it then describes the previous session and is ignored. Otherwise it would tear down the fresh session and show
   * a misleading "disconnected while idle" notice. Without `closedAtMs` (older backends) the old behaviour applies.
   */
  async function handleConnectionIdleClosed(payload: ConnectionIdleClosedEvent): Promise<void> {
    const connectionId = payload?.connectionId;
    if (!connectionId) return;
    // Ignore it if the connection is no longer in the connected set (the user disconnected manually, or the event was already handled) to avoid duplicate toasts.
    if (!connectedIds.value.has(connectionId)) return;
    const closedAtMs = Number(payload.closedAtMs);
    const connectedAtMs = connectionConnectedAtMs.get(connectionId);
    if (Number.isFinite(closedAtMs) && connectedAtMs !== undefined && connectedAtMs > closedAtMs) return;
    const config = getConfig(connectionId);
    if (!config) return;
    await disconnect(connectionId, { skipTabHandling: true, markClosedByUser: false });
    const seconds = config.idle_disconnect_secs ?? 0;
    useToast().toast(i18n.global.t("connection.idleDisconnectToast", { name: config.name || connectionId, seconds }), 5000);
  }

  /**
   * Disconnect.
   *
   * `options.skipTabHandling` is for the "delete connection" flow: tabs were already handled per
   * `deleteConnectionTabHandlingMode`, so only session cleanup happens here; applying
   * `disconnectTabHandlingMode` again would close the SQL tabs that were just kept.
   *
   * `options.markClosedByUser` defaults to true: callers here are almost always the user pressing
   * "Close connection" in the sidebar. System-side releases (reclaiming a connection after its plugin tab closes, retirement after a password change, connection deletion) must
   * pass false, otherwise reopening that tab later fails to connect because of the flag (see `userClosedConnectionIds`).
   */
  async function disconnect(connectionId: string, options: { skipTabHandling?: boolean; markClosedByUser?: boolean; expectedConfigFingerprint?: string } = {}) {
    const isExpectedConfigCurrent = () => {
      const config = getConfig(connectionId);
      return !options.expectedConfigFingerprint || (!!config && connectionConfigFingerprint(config) === options.expectedConfigFingerprint);
    };
    if (!isExpectedConfigCurrent()) return;
    const metadataDrain = cancelSchemaDiffTasksForConnection(connectionId, new Error(i18n.global.t("schemaDiff.connectionDisconnected")));
    const stateRevision = bumpConnectionStateRevision(connectionId);
    // Set the flag before cleaning up: tabs that survive cleanup (unsaved drafts, keep-tabs mode) and get
    // remounted must not reconnect at this moment either.
    if (options.markClosedByUser !== false) markConnectionClosedByUser(connectionId);
    const shouldRemoveOneTimeConnection = getConfig(connectionId)?.one_time === true;
    const shouldRetireCredential = options.markClosedByUser !== false && getConfig(connectionId)?.save_password === false;
    if (!shouldRetireCredential && hasSqlServerActivityTraceForConnection(connectionId)) {
      await disposeSqlServerActivityTracesForConnection(connectionId);
      if (!isExpectedConfigCurrent()) return;
    }
    const beforeDisconnect = shouldRetireCredential
      ? async () => {
          await retireSessionCredentialIfPresent(connectionId);
          if (hasSqlServerActivityTraceForConnection(connectionId)) await disposeSqlServerActivityTracesForConnection(connectionId);
        }
      : undefined;
    const disconnectRequest = startDisconnectRequest(connectionId, metadataDrain, options.expectedConfigFingerprint, beforeDisconnect);
    cancelLocalConnectionAttempt(connectionId);

    connectedIds.value.delete(connectionId);
    clearEtcdAccessCapabilities(connectionId);
    clearSidebarStorageCaches(connectionId);
    clearPrimaryVisibleObjectNames(connectionId);
    forgetPagedTreeLists(connectionId);
    clearConnectionIdentifierQuote(connectionId);
    forgetSuccessfulLocalConnectionAttempt(connectionId);
    clearConnectionPoolState(connectionId);
    const node = findConnectionNode(connectionId);
    if (node) {
      node.isLoading = false;
      node.isExpanded = false;
      node.children = [];
    }
    clearConnectionRootMetadataLoad(connectionId);
    cancelObjectDdlLoadsForConnection(connectionId);
    cancelObjectMetadataLoadsForConnection(connectionId);
    clearMetadataRuntimeCacheForConnection(connectionId);
    // Disconnecting only tears down the live session. Keep the schema snapshot so
    // reconnecting can render databases and table names before the remote refresh.
    clearLoadedChildrenCache(connectionId, { deletePersisted: false });
    if (activeConnectionId.value === connectionId) {
      activeConnectionId.value = null;
    }
    invalidateCompletionCache(connectionId, undefined, { preservePersisted: true });
    invalidateObjectBrowserRowsCache({ connectionId });
    await invalidateSidebarTableSearchIndexesForConnection(connectionId, { preservePersisted: true });
    if (!isExpectedConfigCurrent()) return;
    const { useQueryStore } = await import("@/stores/queryStore");
    if (!isExpectedConfigCurrent()) return;
    const queryStore = useQueryStore();
    // Disconnecting is an explicit metadata freshness boundary: data tabs keep their display/edit state, but
    // their tableMeta must no longer count as a warm cache (issue #6623: reopening the same table after reconnect
    // must refetch the structure). Completion/object-browser caches were cleared above;
    // the shared helper here bumps the connection generation and clears data-tab freshness.
    invalidateConnectionMetadataLifetime(connectionId);
    if (!options.skipTabHandling) {
      switch (settingsStore.editorSettings.disconnectTabHandlingMode) {
        case "close-tabs":
          queryStore.closeConnectionTabs(connectionId);
          break;
        case "keep-tabs-clear-results":
          queryStore.releaseConnectionTabs(connectionId);
          break;
        case "keep-tabs-keep-results":
          queryStore.rollbackConnectionTransactions(connectionId);
          break;
      }
    }
    if (!isExpectedConfigCurrent()) return;
    // Tab handling is synchronous in memory, but persistence is debounced. Flush
    // the scoped tab state before disconnect returns so a quick reconnect/restart
    // cannot restore tabs that the selected policy already removed.
    await queryStore.flushPendingPersist().catch(() => undefined);
    if (!isExpectedConfigCurrent()) return;
    await disconnectRequest;
    if (isCurrentConnectionStateRevision(connectionId, stateRevision)) {
      clearConnectionError(connectionId);
      void notifyConnectionStateChanged({ connectionId, closedByUser: options.markClosedByUser !== false });
    }
    if (shouldRemoveOneTimeConnection && isCurrentConnectionStateRevision(connectionId, stateRevision)) {
      await removeConnection(connectionId);
    }
  }

  /**
   * "Disconnect and forget password": close the connection pool (keeping the saved credentials of other connections) and clear this
   * `save_password === false` connection's session password for this run, so the next connect must prompt again.
   * Safe to repeat when a normal close already cleared the credentials; real API errors still propagate to the caller.
   */
  async function disconnectAndForgetConnectionPassword(connectionId: string) {
    await disconnect(connectionId);
    if (getConfig(connectionId)?.save_password !== false) await retireSessionCredentialIfPresent(connectionId);
  }

  async function retirePasswordAfterChange(connectionId: string, expectedConfigFingerprint?: string): Promise<{ status: "retired"; fingerprint: string } | { status: "skipped" }> {
    const originalConfig = getConfig(connectionId);
    if (expectedConfigFingerprint && (!originalConfig || connectionConfigFingerprint(originalConfig) !== expectedConfigFingerprint)) return { status: "skipped" };
    passwordChangeReconnectRequired.set(connectionId, "retiring");
    connections.value = connections.value.map((config) => (config.id === connectionId ? { ...config, password: "", save_password: false } : config));
    const retiredConfigFingerprint = connectionConfigFingerprint(getConfig(connectionId)!);
    const isRetiredConfigCurrent = () => {
      const current = getConfig(connectionId);
      return !expectedConfigFingerprint || (!!current && connectionConfigFingerprint(current) === retiredConfigFingerprint);
    };
    const stopRetirementForChangedConfig = () => {
      if (passwordChangeReconnectRequired.get(connectionId) === "retiring") passwordChangeReconnectRequired.delete(connectionId);
      return { status: "skipped" as const };
    };
    // Retirement after a password change is a system-side disconnect: the user reconnects explicitly next, and a "closed by user" flag would only
    // make the tab UI sit in an extra empty state during the reconnect.
    const results = await Promise.allSettled([disconnect(connectionId, { markClosedByUser: false, expectedConfigFingerprint: retiredConfigFingerprint }), persistConnections()]);
    if (!isRetiredConfigCurrent()) return stopRetirementForChangedConfig();
    try {
      const hasCredential = await api.sessionCredentialStatus(connectionId);
      if (!isRetiredConfigCurrent()) return stopRetirementForChangedConfig();
      if (hasCredential) {
        await api.forgetSessionCredential(connectionId);
        if (!isRetiredConfigCurrent()) return stopRetirementForChangedConfig();
      }
      if (results.some((result) => result.status === "rejected")) throw new Error();
      passwordChangeReconnectRequired.set(connectionId, "ready");
      setConnectionError(connectionId, i18n.global.t("userAdmin.passwordChangedReconnect"));
    } catch {
      if (!isRetiredConfigCurrent()) return stopRetirementForChangedConfig();
      setConnectionError(connectionId, i18n.global.t("userAdmin.passwordChangedCleanupFailed"));
      throw new Error(i18n.global.t("userAdmin.passwordChangedCleanupFailed"));
    }
    return { status: "retired", fingerprint: retiredConfigFingerprint };
  }

  function checkConnectedPool(connectionId: string, revision: number): Promise<boolean> {
    const pending = connectionHealthChecks.get(connectionId);
    if (pending?.revision === revision) return pending.promise;

    const promise = (async () => {
      const healthy = await checkConnectionHealthWithTimeout(connectionId).then(
        () => true,
        () => false,
      );
      // A late probe must not undo an explicit disconnect or a newer reconnect.
      if (!isCurrentConnectionStateRevision(connectionId, revision)) throw new Error(CONNECTION_ATTEMPT_CANCELLED_MESSAGE);
      if (healthy) {
        markConnectionHealthChecked(connectionId);
      } else {
        clearConnectionNodeLoading(connectionId);
        cancelObjectDdlLoadsForConnection(connectionId);
        cancelObjectMetadataLoadsForConnection(connectionId);
        clearMetadataRuntimeCacheForConnection(connectionId);
        connectedIds.value.delete(connectionId);
        clearEtcdAccessCapabilities(connectionId);
        clearPrimaryVisibleObjectNames(connectionId);
        clearConnectionPoolState(connectionId);
        // A replacement pool must not reuse metadata from the dead pool (#6623).
        invalidateConnectionMetadataLifetime(connectionId);
      }
      return healthy;
    })().finally(() => {
      if (connectionHealthChecks.get(connectionId)?.promise === promise) connectionHealthChecks.delete(connectionId);
    });
    connectionHealthChecks.set(connectionId, { revision, promise });
    return promise;
  }

  /**
   * Ensure the connection is usable. The default meaning is "connect if needed"; user entry points (clicking a sidebar connection, Run, opening table data)
   * keep that meaning.
   *
   * `options.skipIfClosedByUser` is for **passive wake-ups**: tab remount/activation, toolbar and panel prefetching
   * dropdown options, plugin tab silent self-heal. A connection the user just closed in the sidebar throws
   * `CONNECTION_CLOSED_BY_USER_MESSAGE` here, so the caller stays on the "connection closed" empty state instead of quietly
   * reconnecting (the root cause of "the connection came back by itself after I closed it" reports).
   */
  async function ensureConnected(connectionId: string, options: { activate?: boolean; verifyHealth?: boolean; forceReconnect?: boolean; allowPasswordPrompt?: boolean; skipIfClosedByUser?: boolean; passive?: boolean } = {}) {
    if (options.skipIfClosedByUser && isConnectionClosedByUser(connectionId)) throw new Error(CONNECTION_CLOSED_BY_USER_MESSAGE);
    if (passwordChangeReconnectRequired.has(connectionId)) throw new Error(i18n.global.t("userAdmin.passwordChangedReconnect"));
    if (!options.forceReconnect && connectedIds.value.has(connectionId)) {
      // Pure navigation can safely trust the existing connected state. Its
      // destination will perform the real API request, while blocking here on
      // a health probe makes an otherwise local tab switch take up to 5s.
      if (options.verifyHealth === false) return;
      if (hasRecentConnectionHealthCheck(connectionId)) return;
      const stateRevision = connectionStateRevision(connectionId);
      const healthy = await checkConnectedPool(connectionId, stateRevision);
      if (!isCurrentConnectionStateRevision(connectionId, stateRevision)) {
        // Another waiter may already be reconnecting after the shared failure.
        if (healthy || !connectInFlight.has(connectionId)) throw new Error(CONNECTION_ATTEMPT_CANCELLED_MESSAGE);
      }
      if (healthy) return;
      if (options.activate !== false && activeConnectionId.value === connectionId) activeConnectionId.value = null;
    }
    let config = getConfig(connectionId);
    if (!config) {
      await initFromDisk();
      config = getConfig(connectionId);
    }
    if (!config) {
      const error = new Error("Connection config not found");
      recordConnectionError(connectionId, error);
      throw error;
    }
    let expectedConfigFingerprint = connectionConfigFingerprint(config);
    if (getBlockingDisconnectInFlight(connectionId)) await waitForBlockingDisconnectInFlight(connectionId);
    if (passwordChangeReconnectRequired.has(connectionId)) throw new Error(i18n.global.t("userAdmin.passwordChangedReconnect"));
    const existingConnect = connectInFlight.get(connectionId);
    if (existingConnect) {
      await existingConnect;
      if (options.activate !== false) activeConnectionId.value = connectionId;
      return;
    }
    // Passive reconnect backoff: after a fault, background paths (panel polling/auto-refresh/tab restore; callers pass passive explicitly)
    // start no new connectDb within the window. Manual clicks/explicit retries never go through here and are never blocked.
    // Third-party security/zero-trust clients run an authorization check and show a native dialog for every new connection; this turns
    // "reconnect once per background tick" into a few failures instead of a screen full of dialogs.
    if (options.passive && !options.forceReconnect && automaticReconnectCooldownRemainingMs(connectionId) > 0) {
      throw automaticReconnectCooldownError(connectionId);
    }
    const localAttempt = beginLocalConnectionAttempt(connectionId);
    const metadataRevision = connectionStateRevision(connectionId);
    const connectPromise = (async () => {
      let rememberPassword = false;
      // Fast-path the common case (password saved or no password needed) so the
      // in-flight dedup above keeps its exact microtask cadence; only await the
      // interactive prompt when the connection actually needs a typed password.
      if (connectionNeedsPasswordPrompt(config) && (await pluginConnectionPasswordPromptNeeded(config)) && (isConnectionClosedByUser(connectionId) || !(await hasSessionCredential(connectionId)))) {
        if (options.allowPasswordPrompt === false) throw new Error(CONNECTION_PASSWORD_REQUIRED_MESSAGE);
        const prompted = await ensureConnectionPassword(config);
        config = prompted.config;
        rememberPassword = prompted.rememberPassword;
      }
      await beforeConnectHandler?.(config);
      if (config.db_type === "sqlserver") {
        await ensureSqlServerLegacyCompatibilityComponentInstalled(config);
      }
      ensureLocalConnectionAttemptActive(connectionId, localAttempt);
      const connection = await connectDbWithPasswordRetry(config, localAttempt, rememberPassword);
      config = connection.config;
      rememberPassword = connection.overrideRememberPassword ? connection.rememberPassword : rememberPassword || connection.rememberPassword;
      const id = connection.id;
      const isCurrentMetadata = () => isCurrentConnectionStateRevision(connectionId, metadataRevision) && (isCurrentLocalConnectionAttempt(connectionId, localAttempt) || (successfulLocalConnectionAttempts.get(connectionId) === localAttempt && connectedIds.value.has(connectionId)));
      await ensureLocalConnectionAttemptActiveAfterConnectResult(connectionId, localAttempt, id);
      await syncMongoLegacyDriverFallback(connectionId, config);
      await ensureLocalConnectionAttemptActiveAfterConnectResult(connectionId, localAttempt, id);
      expectedConfigFingerprint = applyOracleConnectMode(connectionId, connection.oracleConnectVariant, expectedConfigFingerprint);
      const refreshMetadataBeforeReady = config.db_type === "kingbase" || (config.db_type === "gaussdb" && gaussdbConnectionMode(config) === "dws");
      if (config.db_type !== "plugin" && refreshMetadataBeforeReady) {
        // Refresh mode/version before reconnect completion, never infer mode from version.
        await refreshConnectedDatabaseInfo(connectionId, config, expectedConfigFingerprint, isCurrentMetadata);
        await ensureLocalConnectionAttemptActiveAfterConnectResult(connectionId, localAttempt, id);
      }
      markConnectionConnected(connectionId);
      // Once any path actually connects, the "closed by user" flag must stop blocking later passive wake-ups.
      clearConnectionClosedByUser(connectionId);
      if (config.db_type !== "plugin") {
        await refreshConnectionIdentifierQuote(connectionId, config);
        ensureLocalConnectionAttemptActive(connectionId, localAttempt);
        void refreshConnectionDatabaseModes(connectionId, config);
      }
      markSuccessfulLocalConnectionAttempt(connectionId, localAttempt);
      markConnectionHealthChecked(connectionId);
      clearConnectionError(connectionId);
      let metadataConfigFingerprint = expectedConfigFingerprint;
      try {
        metadataConfigFingerprint = (await persistRememberedConnectionPassword(config, rememberPassword, expectedConfigFingerprint, localAttempt)) ?? expectedConfigFingerprint;
      } catch (error) {
        if (isCurrentLocalConnectionAttempt(connectionId, localAttempt)) setConnectionError(connectionId, i18n.global.t("connection.rememberPasswordSaveFailed", { message: connectionErrorMessage(error) }));
      }
      ensureLocalConnectionAttemptActive(connectionId, localAttempt);
      if (config.db_type !== "plugin" && !refreshMetadataBeforeReady) void refreshConnectedDatabaseInfo(connectionId, config, metadataConfigFingerprint, isCurrentMetadata);
    })();
    connectInFlight.set(connectionId, connectPromise);
    try {
      await connectPromise;
      clearAutomaticReconnectCooldown(connectionId);
      ensureLocalConnectionAttemptActive(connectionId, localAttempt);
      if (options.activate !== false) activeConnectionId.value = connectionId;
    } catch (e) {
      if (isCancelledLocalConnectionAttempt(connectionId, localAttempt)) {
        throw new Error(CONNECTION_ATTEMPT_CANCELLED_MESSAGE);
      }
      if (isCancelledConnectionAttempt(e)) {
        if (isCurrentLocalConnectionAttempt(connectionId, localAttempt)) clearConnectionError(connectionId);
        throw e;
      }
      if (isSupersededConnectionAttempt(e) && connectedIds.value.has(connectionId)) {
        return;
      }
      // A reconnect failure triggered by background search leaves only a one-line note, so the full driver error (e.g. old SQL Server's TLS message)
      // is not recorded on the connection node and search does not report the same error every round.
      if (isSidebarSearchLoad(connectionId) && !isSupersededConnectionAttempt(e)) recordSidebarSearchConnectionFailure(connectionId, e);
      else recordConnectionError(connectionId, e);
      // Only failures on background/passive paths count toward backoff; user-initiated failures do not penalize later user actions.
      if (options.passive && !isSupersededConnectionAttempt(e)) noteAutomaticReconnectFailure(connectionId, e);
      clearConnectionNodeLoading(connectionId);
      throw e;
    } finally {
      if (connectInFlight.get(connectionId) === connectPromise) {
        connectInFlight.delete(connectionId);
      }
      finishLocalConnectionAttempt(connectionId, localAttempt);
    }
  }

  function setBeforeConnectHandler(handler: BeforeConnectHandler | null) {
    beforeConnectHandler = handler;
  }

  return {
    ensureConnected,
    trackDisconnectRequest,
    clearConnectionNodeLoading,
    clearConnectionPoolState,
    isConnectionClosedByUser,
    clearConnectionClosedByUser,
    disconnect,
    pluginConnectionPasswordPromptNeeded,
    hasSessionCredential,
    startDisconnectRequest,
    hasRecentConnectionHealthCheck,
    markConnectionConnected,
    markConnectionHealthChecked,
    connectingIds,
    userClosedConnectionIds,
    connect,
    cancelConnecting,
    hasDisconnectInFlight,
    markConnectionOffline,
    handleConnectionLivenessMessage,
    handleConnectionIdleClosed,
    syncSharedConnectionState,
    disconnectAndForgetConnectionPassword,
    retirePasswordAfterChange,
    warmConnection,
    clearPoolWarmup,
    setBeforeConnectHandler,
  };
}
