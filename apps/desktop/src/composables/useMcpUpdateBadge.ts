import { ref } from "vue";
import * as api from "@/lib/backend/api";
import { beginMcpStatusRequest, isLatestMcpStatusRequest, mcpUpdateAvailability } from "@/lib/mcp/mcpUpdateStatus";

interface UseMcpUpdateBadgeOptions {
  isDesktop: boolean;
  updateNotificationsEnabled: () => boolean;
  /**
   * Component updates (especially pending update plans run automatically after Dataz restarts) are the authoritative source of MCP state.
   * Background polling pauses during the update window so stale snapshots don't relight the toolbar update button after install.
   */
  shouldDeferRefresh?: () => boolean;
}

/**
 * MCP server update badge state.
 *
 * Mirrors the app/driver badge pattern: silent background polling + computed red dot + event feedback.
 * Stale responses are ignored via an incrementing request sequence, avoiding the race where "an old scheduled check returns late and overwrites the post-upgrade result".
 */
export function useMcpUpdateBadge(options: UseMcpUpdateBadgeOptions) {
  const mcpUpdateAvailable = ref(false);

  async function refreshMcpUpdateStatus() {
    if (!options.isDesktop || !options.updateNotificationsEnabled()) return;
    // Reserve a sequence number and return: the authoritative source resyncs after the component update finishes.
    if (options.shouldDeferRefresh?.()) {
      beginMcpStatusRequest();
      return;
    }
    const requestId = beginMcpStatusRequest();
    try {
      const status = await api.checkMcpServerStatus();
      if (!isLatestMcpStatusRequest(requestId)) return;
      if (!options.updateNotificationsEnabled()) return;
      const updateAvailable = mcpUpdateAvailability(status);
      if (updateAvailable !== null) mcpUpdateAvailable.value = updateAvailable;
    } catch {
      // MCP state is only a badge hint; if it can't be fetched keep the old value and don't bother the user.
    }
  }

  /**
   * After refresh/upgrade, EditorSettingsDialog passes back the fetched update_available via an event,
   * so the root component doesn't query the npm registry again, and in-flight scheduled checks are invalidated.
   */
  function applyMcpStatus(updateAvailable: boolean, requestId?: number) {
    if (requestId !== undefined) {
      if (!isLatestMcpStatusRequest(requestId)) return;
    } else {
      beginMcpStatusRequest();
    }
    mcpUpdateAvailable.value = updateAvailable;
  }

  /**
   * Invalidate in-flight background checks. Called at authoritative state transitions such as install start/end, so an earlier
   * check returning late can't overwrite the confirmed result.
   */
  function invalidateMcpUpdateStatus() {
    beginMcpStatusRequest();
  }

  function handleMcpStatusChanged(event: Event) {
    const detail = (event as CustomEvent<{ updateAvailable?: boolean | null; requestId?: number } | null | undefined>).detail;
    if (detail && typeof detail.updateAvailable === "boolean") {
      applyMcpStatus(detail.updateAvailable, detail.requestId);
    } else if (detail && typeof detail.requestId === "number") {
      return;
    } else {
      void refreshMcpUpdateStatus();
    }
  }

  return {
    mcpUpdateAvailable,
    refreshMcpUpdateStatus,
    handleMcpStatusChanged,
    applyMcpStatus,
    invalidateMcpUpdateStatus,
  };
}
