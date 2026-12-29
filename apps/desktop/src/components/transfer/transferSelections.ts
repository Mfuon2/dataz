import type { TransferObjectKind, TransferRequest } from "@/lib/backend/api";

export interface TransferObjectSelectionPayload {
  objectType: TransferObjectKind;
  names: string[];
}

/** Counts table and non-table selections represented by a transfer request. */
export function countTransferObjects(request: Pick<TransferRequest, "tables" | "objects">): number {
  return request.tables.length + request.objects.reduce((total, selection) => total + selection.names.length, 0);
}

/**
 * Builds the `objects` payload of a transfer request from the tree
 * selection state. TABLE is handled by `tables`, and object types that
 * are currently disabled for this transfer (data-only mode, or kinds the
 * cross-family matrix does not allow) are dropped at the request boundary
 * even if stale selections are still present in the tree.
 */
export function buildTransferObjectSelectionField(selectedObjects: Partial<Record<TransferObjectKind, Set<string>>>, disabledGroups: TransferObjectKind[]): { objects: TransferObjectSelectionPayload[] } {
  return { objects: buildTransferObjectSelections(selectedObjects, disabledGroups) };
}

export function buildTransferObjectSelections(selectedObjects: Partial<Record<TransferObjectKind, Set<string>>>, disabledGroups: TransferObjectKind[]): TransferObjectSelectionPayload[] {
  return (Object.keys(selectedObjects) as TransferObjectKind[])
    .filter((kind) => kind !== "TABLE" && !disabledGroups.includes(kind))
    .map((kind) => ({
      objectType: kind,
      names: [...(selectedObjects[kind] ?? [])],
    }));
}

/**
 * Object groups that "bulk entry" can match: kind is the object type, items are all object names of that type.
 * Mirrors ObjectSelectionTree's ObjectTreeGroup, keeping only the fields matching needs.
 */
export interface BulkObjectNameGroup {
  kind: string;
  items: string[];
}

/** "Bulk entry" match result */
export interface BulkObjectNameMatchResult {
  /** Matched objects: kind -> name list (original spelling from the list, in list order) */
  matched: Record<string, string[]>;
  /** Number of objects actually checked, i.e. the total names in matched */
  matchedCount: number;
  /** Unmatched names, keeping the user's original spelling, deduplicated in input order */
  unmatchedNames: string[];
}

// Separators supported by bulk entry: newline, comma, semicolon, tab
const BULK_NAME_SEPARATOR = /[\r\n,;\t]+/;

// Quotes that wrap identifiers in pairs: "orders" / 'orders' / `orders` / [orders]
const IDENTIFIER_WRAPPERS: Array<[string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ["`", "`"],
  ["[", "]"],
];

function identifierWrapper(value: string): [string, string] | undefined {
  return IDENTIFIER_WRAPPERS.find(([open, close]) => value.length >= 2 && value.startsWith(open) && value.endsWith(close));
}

/**
 * Strip paired quotes around an identifier. Only strips when the leading and trailing quotes match,
 * so incomplete input like a."b isn't turned into a different name.
 */
function stripIdentifierQuotes(value: string): string {
  const trimmed = value.trim();
  const wrapper = identifierWrapper(trimmed);
  return wrapper ? trimmed.slice(1, -1).trim() : trimmed;
}

/**
 * Normalize a name ignoring quotes and case, for bulk-match comparison.
 */
function normalizeBulkName(value: string): string {
  return stripIdentifierQuotes(value).toLowerCase();
}

/**
 * Split "bulk entry" text into names: newline, comma, semicolon and tab separated,
 * ignoring blank lines and surrounding whitespace.
 */
export function parseBulkObjectNames(text: string): string[] {
  return text
    .split(BULK_NAME_SEPARATOR)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

interface BulkNameToken {
  /** The user's original spelling (trimmed), for the unmatched hint */
  raw: string;
  /** Normalized object name; null when the schema prefix isn't accepted (treated as unmatched) */
  key: string | null;
}

/**
 * Parse one input item. Supports schema.table / catalog.schema.table prefixes:
 * the last segment is the object name, and the prefix must match the current source database/schema (ignoring case and quotes);
 * if the caller provides no usable prefix (e.g. empty source schema), fall back to matching by object name.
 * When wholly quoted (e.g. "my.table"), it is treated as a literal name and the prefix is not split.
 */
function resolveBulkToken(token: string, qualifiers: readonly string[]): BulkNameToken {
  const raw = token.trim();
  if (!raw) return { raw, key: null };

  if (identifierWrapper(raw)) {
    const name = normalizeBulkName(raw);
    return { raw, key: name.length > 0 ? name : null };
  }

  if (raw.includes(".")) {
    const segments = raw.split(".");
    const namePart = segments.pop() ?? "";
    const accepted = qualifiers.length === 0 || segments.some((segment) => qualifierMatches(segment, qualifiers));
    if (!accepted) return { raw, key: null };
    const name = normalizeBulkName(namePart);
    return { raw, key: name.length > 0 ? name : null };
  }

  const name = normalizeBulkName(raw);
  return { raw, key: name.length > 0 ? name : null };
}

/**
 * Whether a prefix segment (db / schema / catalog) matches the current source.
 */
function qualifierMatches(segment: string, qualifiers: readonly string[]): boolean {
  const normalized = normalizeBulkName(segment);
  if (!normalized) return false;
  return qualifiers.some((qualifier) => normalizeBulkName(qualifier) === normalized);
}

/**
 * Match "bulk entry" text against the object list to get the objects to check.
 *
 * Matching rules:
 * - ignore case and paired quotes;
 * - schema.table / catalog.schema.table prefixes are supported; entries whose prefix doesn't match the current source database/schema are unmatched;
 * - a name is checked only in the first matching group of the list (so tables and views with the same name aren't both checked);
 * - disabled object types (unsupported by the current transfer) are skipped.
 *
 * @param text raw text pasted by the user
 * @param groups the full object list (unaffected by the current search filter)
 * @param disabledKinds object types unsupported by the current transfer, to skip
 * @param qualifiers accepted object-name prefixes (current source catalog / database / schema)
 */
export function matchBulkObjectNames(text: string, groups: BulkObjectNameGroup[], disabledKinds: readonly string[] = [], qualifiers: readonly string[] = []): BulkObjectNameMatchResult {
  const tokens = parseBulkObjectNames(text).map((token) => resolveBulkToken(token, qualifiers));

  // Normalized name -> first original spelling in the input; removed from pending once matched, for dedup and unmatched detection
  const pending = new Map<string, string>();
  for (const token of tokens) {
    if (token.key !== null && !pending.has(token.key)) pending.set(token.key, token.raw);
  }

  const matched: Record<string, string[]> = {};
  let matchedCount = 0;
  for (const group of groups) {
    if (disabledKinds.includes(group.kind)) continue;
    for (const item of group.items) {
      const key = normalizeBulkName(item);
      if (!pending.has(key)) continue;
      pending.delete(key);
      if (!matched[group.kind]) matched[group.kind] = [];
      matched[group.kind].push(item);
      matchedCount += 1;
    }
  }

  // Unmatched = entries with rejected prefixes + entries not in the list, deduplicated in input order
  const unmatchedNames: string[] = [];
  const seenUnmatched = new Set<string>();
  for (const token of tokens) {
    const isUnmatched = token.key === null || pending.has(token.key);
    if (!isUnmatched) continue;
    const dedupeKey = token.key ?? `#${token.raw.toLowerCase()}`;
    if (seenUnmatched.has(dedupeKey)) continue;
    seenUnmatched.add(dedupeKey);
    unmatchedNames.push(token.raw);
  }

  return { matched, matchedCount, unmatchedNames };
}
