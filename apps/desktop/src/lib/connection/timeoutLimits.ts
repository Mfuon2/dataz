import type { DatabaseType } from "@/types/database";

export const DEFAULT_CONNECT_TIMEOUT_SECS = 10;
export const MAX_CONNECT_TIMEOUT_SECS = 300;
export const DEFAULT_QUERY_TIMEOUT_SECS = 60;
export const MAX_QUERY_TIMEOUT_SECS = 3600;
export const DEFAULT_IDLE_TIMEOUT_SECS = 60;
export const MAX_IDLE_TIMEOUT_SECS = 3600;
// Mirrors dataz-types: idle window of a manual transaction before Dataz rolls it back.
export const DEFAULT_MANUAL_TRANSACTION_TIMEOUT_SECS = 300;
export const MIN_MANUAL_TRANSACTION_TIMEOUT_SECS = 30;
export const MAX_MANUAL_TRANSACTION_TIMEOUT_SECS = 86400;
// Idle auto-disconnect is off by default (0). The max is 86400 (24 hours): for normal use that is effectively "never"
// as a connection lifetime limit; it prevents absurd values (e.g. milliseconds typed as seconds) while still covering long-idle
// sessions, and doesn't reuse idle_timeout's 3600 so pools the user keeps on purpose aren't closed too early.
export const DEFAULT_IDLE_DISCONNECT_SECS = 0;
export const MAX_IDLE_DISCONNECT_SECS = 86400;
export const DEFAULT_KEEPALIVE_INTERVAL_SECS = 30;
export const MAX_KEEPALIVE_INTERVAL_SECS = 3600;
export const DEFAULT_WRITE_TIMEOUT_SECS = 0;

export function normalizeConnectTimeoutSecs(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_CONNECT_TIMEOUT_SECS;
  return Math.min(MAX_CONNECT_TIMEOUT_SECS, Math.max(1, Math.round(value)));
}

export function normalizeQueryTimeoutSecs(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_QUERY_TIMEOUT_SECS;
  return Math.min(MAX_QUERY_TIMEOUT_SECS, Math.max(0, Math.round(value)));
}

export function normalizeIdleTimeoutSecs(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return DEFAULT_IDLE_TIMEOUT_SECS;
  return Math.min(MAX_IDLE_TIMEOUT_SECS, Math.round(value));
}

export function normalizeManualTransactionTimeoutSecs(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return DEFAULT_MANUAL_TRANSACTION_TIMEOUT_SECS;
  return Math.min(MAX_MANUAL_TRANSACTION_TIMEOUT_SECS, Math.max(MIN_MANUAL_TRANSACTION_TIMEOUT_SECS, Math.round(value)));
}

// Invalid values/NaN/negatives fall back to the default 0 (off), values above the max are clamped; 0 is valid and must be distinguished from invalid input.
export function normalizeIdleDisconnectSecs(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return DEFAULT_IDLE_DISCONNECT_SECS;
  return Math.min(MAX_IDLE_DISCONNECT_SECS, Math.round(value));
}

export function normalizeKeepaliveIntervalSecs(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return DEFAULT_KEEPALIVE_INTERVAL_SECS;
  return Math.min(MAX_KEEPALIVE_INTERVAL_SECS, Math.round(value));
}

export function normalizeWriteTimeoutSecs(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return DEFAULT_WRITE_TIMEOUT_SECS;
  return Math.min(MAX_QUERY_TIMEOUT_SECS, Math.round(value));
}

export function supportsIdleTimeout(dbType?: DatabaseType): boolean {
  return dbType === "mongodb" || dbType === "mysql" || dbType === "doris" || dbType === "starrocks" || dbType === "manticoresearch";
}
