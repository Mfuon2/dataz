export interface TableFilterOptions {
  caseSensitive?: boolean;
}

/**
 * Compile a single filter token (either a /pattern/flags regex or a plain substring)
 * into a predicate (name: string) => boolean
 */
/**
 * Try to parse a string as a /pattern/flags regex
 * Returns the configured RegExp on success, otherwise null
 */
function tryParseRegex(text: string, defaultCaseSensitive: boolean): RegExp | null {
  if (!text.startsWith("/")) return null;
  const lastSlash = text.lastIndexOf("/");
  if (lastSlash <= 0) return null;

  const pattern = text.slice(1, lastSlash);
  const rawFlags = text.slice(lastSlash + 1);

  if (!/^[dgimsuvy]*$/.test(rawFlags)) return null;

  let cleanFlags = rawFlags.replace(/[gy]/g, "");
  if (!cleanFlags.includes("i") && !defaultCaseSensitive) {
    cleanFlags += "i";
  }

  try {
    return new RegExp(pattern, cleanFlags);
  } catch {
    return null;
  }
}

/**
 * Compile a single filter token (either a /pattern/flags regex or a plain substring)
 * into a predicate (name: string) => boolean
 */
function compileMatcher(token: string, defaultCaseSensitive: boolean): (name: string) => boolean {
  const trimmed = token.trim();
  if (!trimmed) {
    return () => false;
  }

  // Check for a /pattern/flags regex
  const regex = tryParseRegex(trimmed, defaultCaseSensitive);
  if (regex) {
    return (name: string) => regex.test(name);
  }

  // Plain substring match (invalid regexes, e.g. with stray slashes, fall back here)
  if (defaultCaseSensitive) {
    return (name: string) => name.includes(trimmed);
  }
  const lower = trimmed.toLowerCase();
  return (name: string) => name.toLowerCase().includes(lower);
}

/**
 * Smart token split: comma-separated, but keeps commas inside regexes
 */
function splitFilterQuery(raw: string): string[] {
  // No comma: treat as a single token
  if (!raw.includes(",") && !raw.includes("，")) {
    return [raw];
  }

  // If it looks like a regex /.../flags overall but contains commas,
  // decide whether it is one regex containing commas (e.g. `/(users|orders)/`)
  // or several comma-separated tokens (e.g. `/^user/, orders, /_bak$/`).
  // If an unescaped closing `/` appears before the first comma, or every split item is a valid standalone rule,
  // treat it as comma-separated.
  const firstComma = Math.min(raw.indexOf(",") === -1 ? Infinity : raw.indexOf(","), raw.indexOf("，") === -1 ? Infinity : raw.indexOf("，"));
  const firstSlashAfterStart = raw.indexOf("/", 1);

  // A closing slash before the comma (e.g. `/^user/, orders`) means it is definitely not a single regex
  if (firstSlashAfterStart > 0 && firstSlashAfterStart < firstComma) {
    return raw
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean);
  }

  // Check whether the whole thing is a valid regex
  const wholeRegex = tryParseRegex(raw, false);
  if (wholeRegex) {
    return [raw];
  }

  // Otherwise split on ASCII and full-width commas
  return raw
    .split(/[,，]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Whether a single table matches the filter query
 * Matching any comma-separated item or regex counts as a match (OR logic)
 */
export function matchTableFilter(tableName: string, query: string, options?: TableFilterOptions): boolean {
  const raw = query.trim();
  if (!raw) return true;

  const terms = splitFilterQuery(raw);
  if (terms.length === 0) return true;

  const matchers = terms.map((term) => compileMatcher(term, options?.caseSensitive ?? false));
  return matchers.some((matcher) => matcher(tableName));
}

/**
 * Filter a list of table names
 * Exported as both filterTableNames and filterExportTables to suit different naming habits
 */
export function filterTableNames(tables: readonly string[], query: string, options?: TableFilterOptions): string[] {
  const raw = query.trim();
  if (!raw) return [...tables];

  const terms = splitFilterQuery(raw);
  if (terms.length === 0) return [...tables];

  const matchers = terms.map((term) => compileMatcher(term, options?.caseSensitive ?? false));
  return tables.filter((name) => matchers.some((m) => m(name)));
}

/**
 * Alias, matching the method name from the architect's design
 */
export const filterExportTables = filterTableNames;
