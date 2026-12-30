import { initialVisibleDatabaseSelection } from "@/lib/connection/connectionVisibleDatabases";
import type { ConnectionConfig } from "@/types/database";
import { MATCH_ALL_VISIBLE_DATABASE_PATTERN, databaseNameMatchesVisiblePatterns, normalizeVisibleDatabaseSelection } from "@/lib/database/visibleDatabases";

export type VisibleDatabaseSaveAction = { type: "none" } | { type: "clear" } | { type: "set"; databaseNames: string[] | undefined; patterns: string[] };

/**
 * The match-all wildcard is derived from "show system databases + select all" and shouldn't be kept verbatim as user input:
 * otherwise, after unticking "Show system databases", the old `%` would keep system databases visible.
 */
export function visibleDatabasePatternsWithoutMatchAll(patterns: readonly string[] | undefined): string[] {
  return (patterns ?? []).filter((pattern) => pattern.trim() !== MATCH_ALL_VISIBLE_DATABASE_PATTERN);
}

/**
 * The dialog draws databases matching a wildcard as locked checked rows, so this returns only databases the user ticked.
 * Counting matches as ticked would save them as manual picks even after the wildcard is changed or removed.
 */
export function initialVisibleDatabaseDialogSelection(databaseNames: string[], connection: Pick<ConnectionConfig, "db_type" | "driver_profile" | "visible_databases" | "visible_database_patterns"> | undefined): string[] {
  if (visibleDatabasePatternsWithoutMatchAll(connection?.visible_database_patterns).length === 0) {
    return initialVisibleDatabaseSelection(databaseNames, connection?.visible_databases, connection);
  }
  return normalizeVisibleDatabaseSelection(connection?.visible_databases ?? [], databaseNames);
}

/** Databases matching a wildcard: shown whether ticked or not, drawn as locked checked rows in the dialog. */
export function visibleDatabasePatternMatches(databaseNames: readonly string[], patterns: readonly string[]): Set<string> {
  return new Set(databaseNames.filter((name) => databaseNameMatchesVisiblePatterns(name, [...patterns])));
}

/**
 * With nothing ticked and a wildcard that matches no database, the sidebar shows no databases for this connection after saving.
 * Saving is still allowed (a wildcard can be written ahead for databases created later); the user just gets a hint.
 */
export function visibleDatabaseFilterShowsNothing(selection: ReadonlySet<string>, patterns: readonly string[], patternMatches: ReadonlySet<string>): boolean {
  return selection.size === 0 && patterns.length > 0 && patternMatches.size === 0;
}

export interface VisibleDatabaseSaveInput {
  /** Database names currently ticked in the dialog. */
  selection: ReadonlySet<string>;
  /** All database names that exist on the connection (including system ones), for normalization and persistence. */
  allNames: readonly string[];
  /** Database names shown by default when unfiltered (non-system). */
  defaultVisibleNames: readonly string[];
  /** Saved visible_databases. */
  configured: readonly string[] | undefined;
  /** Saved visible_database_patterns. */
  configuredPatterns: readonly string[] | undefined;
  /** Wildcards to save this time; equals configuredPatterns when the connection dialog doesn't change them. */
  patterns: readonly string[];
}

/**
 * An explicit list is an allow-list: once saved, databases created later are not on it and won't appear automatically.
 * If what the user clicked was really "Select all", saving a snapshot of the names at that moment would hide databases added
 * later forever (users would think "I never set a filter"). So when the selection exactly equals the default visible set
 * and there are no wildcards, it's equivalent to no filter and is saved as "unfiltered".
 *
 * With "Show system databases" on, select all includes system databases, so we can't just save "unfiltered" — the unfiltered
 * default view still hides system databases. Nor can we save a name snapshot, or new databases won't appear. Use the match-all
 * wildcard `%` to mean "always show all databases", keeping system databases and later ones visible.
 */
export function resolveVisibleDatabaseSaveAction(input: VisibleDatabaseSaveInput): VisibleDatabaseSaveAction {
  const allNames = [...input.allNames];
  const selectedNames = normalizeVisibleDatabaseSelection([...input.selection], allNames);
  const nextPatterns = normalizeVisibleDatabasePatterns(input.patterns);
  const configuredNames = input.configured ? normalizeVisibleDatabaseSelection([...input.configured], allNames) : undefined;
  const configuredPatterns = normalizeVisibleDatabasePatterns(input.configuredPatterns ?? []);

  const coversDefaultVisible = nextPatterns.length === 0 && sameSelection(selectedNames, input.defaultVisibleNames);
  const coversEveryName = sameSelection(selectedNames, allNames) && !sameSelection(allNames, input.defaultVisibleNames);

  let nextNames: string[] | undefined;
  let nextPatternValues: string[] | undefined;
  if (coversDefaultVisible) {
    nextNames = undefined;
    nextPatternValues = undefined;
  } else if (coversEveryName) {
    nextNames = undefined;
    nextPatternValues = [MATCH_ALL_VISIBLE_DATABASE_PATTERN];
  } else {
    // With wildcards present the list can't be dropped: take the union, since a missing list would also hide databases not matching the wildcard.
    // With nothing ticked filter by wildcard only; an empty list would mean "show no databases", so store undefined.
    nextNames = selectedNames.length > 0 ? selectedNames : undefined;
    nextPatternValues = nextPatterns.length > 0 ? nextPatterns : undefined;
  }

  if (sameOptionalSelection(nextNames, configuredNames) && sameOptionalSelection(nextPatternValues, configuredPatterns.length > 0 ? configuredPatterns : undefined)) {
    return { type: "none" };
  }
  if (nextNames === undefined && nextPatternValues === undefined) return { type: "clear" };
  return { type: "set", databaseNames: nextNames, patterns: nextPatternValues ?? [] };
}

function normalizeVisibleDatabasePatterns(patterns: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const pattern of patterns) {
    const trimmed = pattern.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    normalized.push(trimmed);
  }
  return normalized;
}

function sameOptionalSelection(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  return sameSelection(left, right);
}

function sameSelection(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const rightSet = new Set(right);
  return left.every((name) => rightSet.has(name));
}
