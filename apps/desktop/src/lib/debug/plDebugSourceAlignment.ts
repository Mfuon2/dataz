import type { ObjectSource, ObjectSourceKind } from "@/types/database";
import { loadObjectSourceWithRoutineFallback, type GetObjectSourceFn } from "@/lib/table/objectSourceLoad";

/**
 * Line alignment for Oracle package/package body source (debug views only).
 *
 * `get_object_source` uses `DBMS_METADATA.GET_DDL` for PACKAGE_BODY, while DBMS_DEBUG breakpoint,
 * stop and stack-frame line numbers are all **ALL_SOURCE line numbers** — where line 1 is the
 * `PACKAGE BODY X AS`/`PACKAGE X AS` header. GET_DDL emits an extra blank line before
 * `CREATE OR REPLACE ...` (measured on a real server 2026-10-13: GET_DDL 15 lines, ALL_SOURCE 14),
 * so in the debug source view **every line of a package member is off by one**: the current-line
 * highlight lands on the CREATE line, gutter breakpoints go on the line above, and stack-frame
 * source lines are shifted the same way.
 *
 * With the leading blank lines removed, editor lines map one-to-one to DBMS_DEBUG lines.
 * ALL_SOURCE-shaped source (standalone procedures/functions, or profiles that return ALL_SOURCE)
 * has a non-blank first line and passes through unchanged; anonymous block source has its own line
 * contract (the submitted text defines the lines) and does not go through this function.
 */
export function alignPlDebugSourceLines(source: string): string {
  return source.replace(/^(?:[ \t]*\r?\n)+/, "");
}

/**
 * Loads source for debug views: same backend as the object browser
 * (`loadObjectSourceWithRoutineFallback`, including the PROCEDURE/FUNCTION fallback), then aligned
 * to DBMS_DEBUG line numbers. Both debug views (debug source area and stack-frame source) use it so
 * neither forgets the alignment.
 */
export async function loadPlDebugObjectSource(getObjectSource: GetObjectSourceFn, connectionId: string, database: string, schema: string, name: string, objectType: ObjectSourceKind, signature?: string, relationName?: string): Promise<{ source: ObjectSource; objectType: ObjectSourceKind }> {
  const loaded = await loadObjectSourceWithRoutineFallback(getObjectSource, connectionId, database, schema, name, objectType, signature, relationName);
  return { source: { ...loaded.source, source: alignPlDebugSourceLines(loaded.source.source ?? "") }, objectType: loaded.objectType };
}
