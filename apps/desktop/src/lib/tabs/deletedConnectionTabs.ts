import type { DeleteConnectionTabHandlingMode } from "@/stores/settingsStore";

/**
 * Which open tabs to keep when a connection is deleted.
 *
 * Unlike "Disconnect", deletion removes the connection config from disk and it can't reconnect, so any SQL tabs
 * kept are just draft workspaces; they record the original connection name and rebind when a connection with the same name is created.
 *
 * - `none`: close all tabs
 * - `sql`: keep all SQL tabs (results cleared), close the rest
 * - `pinned-sql`: keep only pinned SQL tabs (results cleared), close the rest
 * - `all`: close nothing, keep SQL text and current results, only roll back transactions
 */
export type DeletedConnectionTabKeepMode = "none" | "sql" | "pinned-sql" | "all";

export function deletedConnectionTabKeepMode(mode: DeleteConnectionTabHandlingMode): DeletedConnectionTabKeepMode {
  if (mode === "keep-sql-tabs") return "sql";
  if (mode === "keep-pinned-sql-tabs") return "pinned-sql";
  if (mode === "keep-all-tabs") return "all";
  return "none";
}
