// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { useMcpUpdateBadge } from "@/composables/useMcpUpdateBadge";
import { beginMcpStatusRequest } from "@/lib/mcp/mcpUpdateStatus";
import type { McpServerStatus } from "@/lib/backend/tauri";

const apiMock = vi.hoisted(() => ({
  checkMcpServerStatus: vi.fn<() => Promise<McpServerStatus>>(),
}));

vi.mock("@/lib/backend/api", () => apiMock);

const mockedCheck = apiMock.checkMcpServerStatus;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: Deferred<T>["resolve"];
  let reject!: Deferred<T>["reject"];
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function makeStatus(update_available: boolean, overrides: Partial<McpServerStatus> = {}): McpServerStatus {
  return {
    installed: true,
    installation_source: "npm",
    npm_available: true,
    npm_installed: true,
    node_path: null,
    node_version: null,
    current_version: "1.0.0",
    latest_version: "1.0.0",
    update_available,
    bin_path: null,
    native_bin_path: null,
    script_path: null,
    data_dir: null,
    install_command: "",
    update_command: "",
    uninstall_command: "",
    error: null,
    ...overrides,
  };
}

function makeBadge(enabled = true, isDesktop = true) {
  return useMcpUpdateBadge({
    isDesktop,
    updateNotificationsEnabled: () => enabled,
  });
}

function makeDeferrableBadge(shouldDefer: () => boolean) {
  return useMcpUpdateBadge({
    isDesktop: true,
    updateNotificationsEnabled: () => true,
    shouldDeferRefresh: shouldDefer,
  });
}

beforeEach(() => {
  mockedCheck.mockReset();
});

describe("useMcpUpdateBadge", () => {
  it("doesn't check when update notifications are off", async () => {
    const badge = makeBadge(false);
    await badge.refreshMcpUpdateStatus();
    expect(mockedCheck).not.toHaveBeenCalled();
    expect(badge.mcpUpdateAvailable.value).toBe(false);
  });

  it("lights the red dot when update_available is true", async () => {
    mockedCheck.mockResolvedValue(makeStatus(true));
    const badge = makeBadge(true);
    await badge.refreshMcpUpdateStatus();
    expect(badge.mcpUpdateAvailable.value).toBe(true);
  });

  it("clears the red dot via the event payload after updating", () => {
    const badge = makeBadge(true);
    badge.applyMcpStatus(true);
    expect(badge.mcpUpdateAvailable.value).toBe(true);
    badge.handleMcpStatusChanged(new CustomEvent("dbx:mcp-status-changed", { detail: { updateAvailable: false } }));
    expect(badge.mcpUpdateAvailable.value).toBe(false);
  });

  it("out-of-order protection: a late old request doesn't overwrite the newer result", async () => {
    const pending = deferred<McpServerStatus>();
    mockedCheck.mockReturnValueOnce(pending.promise);
    const badge = makeBadge(true);
    const refreshA = badge.refreshMcpUpdateStatus();
    // The user upgrades and the event returns false, invalidating in-flight request A
    badge.handleMcpStatusChanged(new CustomEvent("dbx:mcp-status-changed", { detail: { updateAvailable: false } }));
    expect(badge.mcpUpdateAvailable.value).toBe(false);
    // Old request A returns true late (the pre-upgrade state) and must be ignored
    pending.resolve(makeStatus(true));
    await refreshA;
    expect(badge.mcpUpdateAvailable.value).toBe(false);
  });

  it("ignores settings page events older than the current root component request", async () => {
    const settingsRequestId = beginMcpStatusRequest();
    const pending = deferred<McpServerStatus>();
    mockedCheck.mockReturnValueOnce(pending.promise);
    const badge = makeBadge(true);
    const refresh = badge.refreshMcpUpdateStatus();

    badge.handleMcpStatusChanged(new CustomEvent("dbx-mcp-status-changed", { detail: { updateAvailable: true, requestId: settingsRequestId } }));
    expect(badge.mcpUpdateAvailable.value).toBe(false);

    pending.resolve(makeStatus(true));
    await refresh;
    expect(badge.mcpUpdateAvailable.value).toBe(true);
  });

  it("keeps a known red dot when the registry result is unknown", async () => {
    mockedCheck.mockResolvedValue(makeStatus(false, { latest_version: null }));
    const badge = makeBadge(true);
    badge.applyMcpStatus(true);

    await badge.refreshMcpUpdateStatus();

    expect(badge.mcpUpdateAvailable.value).toBe(true);
  });

  it("doesn't check on the web (non-desktop)", async () => {
    const badge = makeBadge(true, false);
    await badge.refreshMcpUpdateStatus();
    expect(mockedCheck).not.toHaveBeenCalled();
    expect(badge.mcpUpdateAvailable.value).toBe(false);
  });

  it("pauses background polling during the component update window", async () => {
    mockedCheck.mockResolvedValue(makeStatus(true));
    const badge = makeDeferrableBadge(() => true);
    badge.applyMcpStatus(false);

    await badge.refreshMcpUpdateStatus();

    expect(mockedCheck).not.toHaveBeenCalled();
    expect(badge.mcpUpdateAvailable.value).toBe(false);
  });

  it("an authoritative state change invalidates in-flight polls, so a late old snapshot doesn't relight the entry", async () => {
    const pending = deferred<McpServerStatus>();
    mockedCheck.mockReturnValueOnce(pending.promise);
    let defer = false;
    const badge = makeDeferrableBadge(() => defer);

    const refresh = badge.refreshMcpUpdateStatus();
    expect(mockedCheck).toHaveBeenCalledOnce();

    // Component update install finished: the authoritative source confirms no update and invalidates in-flight polls.
    defer = true;
    badge.applyMcpStatus(false);
    badge.invalidateMcpUpdateStatus();

    // The old pre-update snapshot returns late and must be ignored.
    pending.resolve(makeStatus(true));
    await refresh;

    expect(badge.mcpUpdateAvailable.value).toBe(false);
  });

  it("falls back to rechecking for an event without payload", async () => {
    mockedCheck.mockResolvedValue(makeStatus(true));
    const badge = makeBadge(true);
    badge.handleMcpStatusChanged(new CustomEvent("dbx:mcp-status-changed"));
    await vi.waitFor(() => expect(badge.mcpUpdateAvailable.value).toBe(true));
  });
});
