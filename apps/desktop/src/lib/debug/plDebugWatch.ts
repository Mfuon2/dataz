/**
 * Name resolution for Watch expressions.
 *
 * The watch window does one thing: match a user-supplied name against the current frame's
 * variable list. Names come from two places — the "Add to watch" button on a variable row (uses
 * the name DBMS_DEBUG reported, as is) and manual input. Both must tolerate differences in case
 * and qualification:
 *   - DBMS_DEBUG's `*name*type*value*` text reports names in its own case (usually upper case on Oracle);
 *   - OceanBase JSON is flattened into dotted paths like `a.b.c` (see `collect_json_variables`
 *     in dataz-core), while users often type only the last segment.
 * So matching is: **full name first (case-insensitive)**, then **fall back to the last segment**;
 * if neither matches, the name is not in the current scope (`findWatchVariable` returns null) and
 * the UI shows an explicit placeholder rather than guessing a value.
 */

/** Minimal variable shape the watch window needs (an element of `plDebugStore.variables`). */
export interface PlDebugWatchVariable {
  name: string;
  value: string;
  /** Type name reported by DBMS_DEBUG; empty string when the server reports none. */
  type?: string;
}

/** Last segment of a name (`S.P_ID` → `P_ID`), used as the fallback when the full-name match fails. */
export function watchNameLeaf(name: string): string {
  const parts = name.trim().split(".");
  return (parts[parts.length - 1] ?? "").trim();
}

/**
 * The variable in the current frame matching the watch name; null when not in scope.
 *
 * null is a **result**, not an error: the variables panel yields null while the program is
 * running, after the target has finished, or when the name belongs to another stack frame, and
 * the UI then shows "not in current scope".
 */
export function findWatchVariable(name: string, variables: readonly PlDebugWatchVariable[]): PlDebugWatchVariable | null {
  const wanted = name.trim().toUpperCase();
  if (!wanted) return null;
  const exact = variables.find((entry) => entry.name.trim().toUpperCase() === wanted);
  if (exact) return exact;
  // Fall back to the last segment: the watch name may be bare while the variable is an `a.b.c` path,
  // or the other way round. Comparing the last segment of both handles pairs like `S.P_ID.LEAF` ↔ `LEAF`.
  const leaf = watchNameLeaf(wanted);
  if (!leaf) return null;
  return variables.find((entry) => watchNameLeaf(entry.name).toUpperCase() === leaf) ?? null;
}
