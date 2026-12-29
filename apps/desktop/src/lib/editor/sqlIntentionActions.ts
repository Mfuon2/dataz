import type { DatabaseType } from "@/types/database";
import { buildSqlSemanticModel } from "@/lib/sql/semantic/model";
import { resolveSqlSemanticNavigationTarget } from "@/lib/sql/semantic/references";
import type { SqlSemanticModel, SqlSemanticRowSource, SqlSemanticCursorIntent, SqlSemanticScope, SqlSemanticToken } from "@/lib/sql/semantic/types";
import { unquoteSqlSemanticIdentifier, tokenIsIdentifier } from "@/lib/sql/semantic/tokens";
import { quoteTableIdentifier } from "@/lib/table/tableSelectSql";
import { supportsColumnNameQuoting } from "@/lib/dataGrid/dataGridColumnNameCopy";

// ==================== Types ====================

export interface IntentionAction {
  kind: "expand_wildcard" | "qualify_identifier" | "unqualify_identifier" | "batch_qualify_identifiers";
  span: { start: number; end: number };
  replacement: string;
  /** batch_qualify_identifiers only: one replacement per identifier */
  replacements?: Array<{ span: { start: number; end: number }; replacement: string }>;
  /** Custom label (e.g. "Qualify with su" when several tables qualify) */
  label?: string;
}

export interface IntentionActionContext {
  sql: string;
  cursor: number;
  databaseType?: DatabaseType;
  dialect?: "mysql" | "postgres" | "sqlserver";
  /** Selection range; when non-empty, batch qualification takes precedence */
  selection?: { from: number; to: number };
}

// SQL keywords (lower case), skipped during batch qualification
const SQL_KEYWORDS = new Set([
  "select",
  "from",
  "where",
  "and",
  "or",
  "not",
  "in",
  "exists",
  "between",
  "like",
  "is",
  "null",
  "as",
  "on",
  "join",
  "inner",
  "left",
  "right",
  "full",
  "outer",
  "cross",
  "group",
  "by",
  "order",
  "having",
  "limit",
  "offset",
  "union",
  "all",
  "distinct",
  "case",
  "when",
  "then",
  "else",
  "end",
  "asc",
  "desc",
  "insert",
  "into",
  "values",
  "update",
  "set",
  "delete",
  "create",
  "table",
  "drop",
  "alter",
  "add",
  "column",
  "primary",
  "key",
  "foreign",
  "references",
  "default",
  "constraint",
  "unique",
  "index",
  "with",
  "recursive",
  "returning",
  "intersect",
  "except",
  "using",
  "natural",
  "lateral",
  "window",
  "over",
  "partition",
]);

// Regex constants used in hot loops, to avoid recompiling them
const WHITESPACE_RE = /\s/;
const IDENT_START_RE = /[a-zA-Z_]/;
const IDENT_PART_RE = /[a-zA-Z0-9_$]/;

// ==================== Entry Point ====================

export function analyzeIntentionActions(ctx: IntentionActionContext): IntentionAction[] {
  // P0: a selection takes precedence → batch qualification
  if (ctx.selection && ctx.selection.from < ctx.selection.to) {
    return buildBatchQualifyActions(ctx);
  }

  const model = buildSqlSemanticModel(ctx.sql, ctx.cursor, {
    databaseType: ctx.databaseType,
    dialect: ctx.dialect,
  });

  const { cursorIntent } = model;

  switch (cursorIntent.kind) {
    case "star":
      return buildExpandWildcardActions(model, cursorIntent);

    case "column":
    case "alias_column":
    case "update_column":
    case "insert_column":
    case "join_condition":
      return buildQualifierActions(model, cursorIntent, ctx.sql, ctx.databaseType);

    case "keyword":
      if (cursorIntent.qualifierParts.length > 0 || cursorIntent.replacementRange.start < cursorIntent.replacementRange.end) {
        return buildQualifierActions(model, cursorIntent, ctx.sql, ctx.databaseType);
      }
      return [];

    default:
      return [];
  }
}

// ==================== Expand Wildcard ====================

/**
 * Finds the SELECT scope at the cursor (used for wildcard expansion and context preparation).
 */
function findSelectScopeForCursor(model: SqlSemanticModel, cursorIntent: SqlSemanticCursorIntent) {
  return model.scopes.find((s) => {
    if (!s.clauseSpans.select) return false;
    const selectStart = s.clauseSpans.select.start;
    const nextClause = s.clauseSpans.from ?? s.clauseSpans.where ?? s.clauseSpans.having ?? s.clauseSpans.groupBy ?? s.clauseSpans.orderBy ?? s.clauseSpans.limit;
    const selectEnd = nextClause?.start ?? Infinity;
    return cursorIntent.replacementRange.start >= selectStart && cursorIntent.replacementRange.start < selectEnd;
  });
}

function buildExpandWildcardActions(model: SqlSemanticModel, cursorIntent: SqlSemanticCursorIntent): IntentionAction[] {
  const scope = findSelectScopeForCursor(model, cursorIntent);
  if (!scope || scope.rowSources.length === 0) return [];

  const rowSources = scope.rowSources.filter((rs) => rs.kind === "table" || rs.kind === "cte");

  if (rowSources.length === 0) return [];

  return [
    {
      kind: "expand_wildcard" as const,
      span: cursorIntent.replacementRange,
      replacement: "",
    },
  ];
}

export async function buildExpandWildcardReplacement(databaseType: DatabaseType | undefined, rowSources: SqlSemanticRowSource[], fetchColumns: (source: SqlSemanticRowSource) => Promise<string[]>): Promise<string> {
  const quote = supportsColumnNameQuoting(databaseType);
  const allColumns: string[] = [];

  for (const source of rowSources) {
    const columns = await fetchColumns(source);
    const rawName = source.alias ?? source.name;
    const qualifier = quote ? quoteTableIdentifier(databaseType, rawName) : rawName;

    for (const col of columns) {
      const quoted = quote ? quoteTableIdentifier(databaseType, col) : col;
      allColumns.push(rowSources.length > 1 ? `${qualifier}.${quoted}` : quoted);
    }
  }

  return allColumns.join(", ");
}

// ==================== Batch Qualify (P0) ====================

/**
 * Scans standalone identifiers in the selection and adds table prefixes to unqualified ones in bulk.
 */
function buildBatchQualifyActions(ctx: IntentionActionContext): IntentionAction[] {
  const { sql, selection, databaseType, dialect } = ctx;
  if (!selection) return [];

  // Build the semantic model from the selection start
  const model = buildSqlSemanticModel(sql, selection.from, {
    databaseType,
    dialect,
  });

  // Check for a multi-table scope
  const scope = model.scopes.find((s) => s.rowSources.length > 0);
  const tableSources = scope?.rowSources.filter((rs) => rs.kind === "table" || rs.kind === "cte") ?? [];
  const isMultiTable = tableSources.length > 1;

  // Single table: resolve the common table source
  let singleQualifier: string | null = null;
  if (!isMultiTable) {
    const tableTarget = resolveNavigationTarget(model, model.cursorIntent);
    if (!tableTarget) return [];
    const quote = supportsColumnNameQuoting(databaseType);
    singleQualifier = quote ? quoteTableIdentifier(databaseType, tableTarget.alias ?? tableTarget.name) : (tableTarget.alias ?? tableTarget.name);
  }

  // Scan identifiers in the selection
  const selectedText = sql.slice(selection.from, selection.to);
  const tokens = tokenizeSelectionIdentifiers(selectedText, databaseType);
  const replacements: NonNullable<IntentionAction["replacements"]> = [];
  const offset = selection.from;

  // Collect projection aliases in the current scope, to skip them
  const aliasNames = collectProjectionAliasNames(model);
  const quote = supportsColumnNameQuoting(databaseType);

  // Multiple tables: build the column → qualifiers map once instead of rescanning all tokens N times
  const qualifierMap = isMultiTable ? buildColumnQualifierMap(model) : undefined;

  for (const token of tokens) {
    // Skip qualified identifiers
    if (token.qualified) continue;
    // Skip SQL keywords
    if (SQL_KEYWORDS.has(token.text.toLowerCase())) continue;
    // Skip projection aliases (P1-2)
    if (aliasNames.has(token.text.toLowerCase())) continue;

    let qualifier: string;

    if (isMultiTable) {
      // Multiple tables: resolve the table source per token (using the cached qualifierMap)
      const tokenModel = buildSqlSemanticModel(sql, offset + token.start, {
        databaseType,
        dialect,
      });
      const tokenTarget = resolveNavigationTarget(tokenModel, tokenModel.cursorIntent, qualifierMap);
      if (!tokenTarget) continue; // Table source unknown, skip
      qualifier = quote ? quoteTableIdentifier(databaseType, tokenTarget.alias ?? tokenTarget.name) : (tokenTarget.alias ?? tokenTarget.name);
    } else {
      qualifier = singleQualifier!;
    }

    const quotedColumn = quote ? quoteTableIdentifier(databaseType, token.text) : token.text;
    replacements.push({
      span: { start: offset + token.start, end: offset + token.end },
      replacement: `${qualifier}.${quotedColumn}`,
    });
  }

  if (replacements.length === 0) return [];

  return [
    {
      kind: "batch_qualify_identifiers" as const,
      span: { start: selection.from, end: selection.to },
      replacement: "",
      replacements,
    },
  ];
}

interface SelectionToken {
  /** Start offset within the selection */
  start: number;
  /** End offset within the selection */
  end: number;
  /** Identifier text with quotes stripped */
  text: string;
  /** Whether it is qualified (contains a "." separator) */
  qualified: boolean;
}

/**
 * Scans standalone identifiers in the selected text, handling each quoting style.
 */
function tokenizeSelectionIdentifiers(text: string, databaseType?: DatabaseType): SelectionToken[] {
  const tokens: SelectionToken[] = [];
  const doubleQuoteIsIdentifier = usesDoubleQuoteIdentifier(databaseType);
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    // Skip line comments --
    if (ch === "-" && text[i + 1] === "-") {
      const nl = text.indexOf("\n", i);
      i = nl === -1 ? text.length : nl + 1;
      continue;
    }

    // Skip block comments /* */
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
      continue;
    }

    // Skip string literals (single-quoted, with '' escapes)
    if (ch === "'") {
      i++;
      while (i < text.length) {
        if (text[i] === "'" && text[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (text[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Skip double-quoted string literals (when the database does not quote identifiers with double quotes)
    if (ch === '"' && !doubleQuoteIsIdentifier) {
      const end = text.indexOf('"', i + 1);
      i = end === -1 ? text.length : end + 1;
      continue;
    }

    // Skip whitespace and punctuation (commas, parentheses, etc.)
    if (WHITESPACE_RE.test(ch) || ch === "," || ch === "(" || ch === ")" || ch === ";" || ch === "*" || ch === "+" || ch === "-" || ch === "/" || ch === "=") {
      i++;
      continue;
    }

    // Identifier start: letter, underscore, backtick, double quote, square bracket
    const identStart = i;
    let parts: string[] = [];
    let qualified = false;

    // Read qualified.identifier forms in a loop
    while (i < text.length) {
      const part = readIdentifierPart(text, i, databaseType, doubleQuoteIsIdentifier);
      if (!part) break;

      parts.push(part.text);
      i = part.end;

      // Check whether a "." follows
      if (text[i] === ".") {
        qualified = true;
        i++;
        continue;
      }
      break;
    }

    if (parts.length > 0) {
      // Use the last part as the column name (text without quotes)
      const lastPart = parts[parts.length - 1];
      if (lastPart.length > 0) {
        tokens.push({
          start: identStart,
          end: i,
          text: lastPart,
          qualified,
        });
      }
    } else {
      i++;
    }
  }

  return tokens;
}

/**
 * Whether the current database quotes identifiers with double quotes.
 * PostgreSQL/Oracle/DB2 and others do; in MySQL/SQL Server double quotes delimit string literals.
 */
function usesDoubleQuoteIdentifier(databaseType?: DatabaseType): boolean {
  if (!databaseType) return true;
  return quoteTableIdentifier(databaseType, "x").startsWith('"');
}

/**
 * Reads one identifier segment (possibly quoted) and returns its unquoted text and end position.
 * `doubleQuoteIsIdentifier` avoids calling `usesDoubleQuoteIdentifier` repeatedly in the hot loop.
 */
function readIdentifierPart(text: string, start: number, databaseType?: DatabaseType, doubleQuoteIsIdentifier?: boolean): { text: string; end: number } | null {
  const ch = text[start];

  // MySQL backticks
  if (ch === "`") {
    const end = text.indexOf("`", start + 1);
    if (end === -1) return null;
    return { text: text.slice(start + 1, end), end: end + 1 };
  }

  // Double quotes: only when the database quotes identifiers with double quotes
  const dqIsIdent = doubleQuoteIsIdentifier ?? usesDoubleQuoteIdentifier(databaseType);
  if (ch === '"' && dqIsIdent) {
    const end = text.indexOf('"', start + 1);
    if (end === -1) return null;
    return { text: text.slice(start + 1, end), end: end + 1 };
  }

  // SQL Server square brackets
  if (ch === "[") {
    const end = text.indexOf("]", start + 1);
    if (end === -1) return null;
    return { text: text.slice(start + 1, end), end: end + 1 };
  }

  // Plain identifier: letters, digits, underscore
  if (IDENT_START_RE.test(ch)) {
    let i = start;
    while (i < text.length && IDENT_PART_RE.test(text[i])) i++;
    return { text: text.slice(start, i), end: i };
  }

  return null;
}

/**
 * Collects projection aliases (lower case) from all scopes of the model, to skip alias columns.
 */
function collectProjectionAliasNames(model: SqlSemanticModel): Set<string> {
  const names = new Set<string>();
  for (const scope of model.scopes) {
    for (const proj of scope.projections) {
      if (proj.alias) {
        names.add(proj.alias.toLowerCase());
      }
    }
  }
  return names;
}

/**
 * Collects table names and aliases (lower case) of all row sources, to skip table aliases.
 * A table alias is not a column name and should not offer qualification actions.
 */
function collectTableAliasNames(model: SqlSemanticModel): Set<string> {
  const names = new Set<string>();
  for (const rs of model.rowSources) {
    if (rs.alias) names.add(rs.alias.toLowerCase());
    names.add(rs.name.toLowerCase());
  }
  return names;
}

/**
 * Normalizes a token to unquoted lower-case text, for comparison across quoting styles.
 */
function normalizeIdentifierToken(token: SqlSemanticToken): string {
  return unquoteSqlSemanticIdentifier(token).toLowerCase();
}

/**
 * Extracts the full qualifier text (handles three-part schema.table.column identifiers).
 * When tokens[i] is preceded by `schema.`, returns `schema.table`; otherwise `table`.
 */
function extractQualifier(tokens: readonly SqlSemanticToken[], i: number): string {
  // Check for 3-part: schema.table.column → qualifier = schema.table
  if (i >= 2 && tokens[i - 1]?.text === "." && tokenIsIdentifier(tokens[i - 2])) {
    return `${normalizeIdentifierToken(tokens[i - 2])}.${normalizeIdentifierToken(tokens[i])}`;
  }
  return normalizeIdentifierToken(tokens[i]);
}

/**
 * Scans `qualifier.column` patterns in the SQL and collects the distinct qualifiers referencing the given column.
 * Supports 2-part (table.column) and 3-part (schema.table.column) identifiers.
 */
function collectColumnQualifiers(model: SqlSemanticModel, columnName: string): Set<string> {
  const target = columnName.toLowerCase();
  const qualifiers = new Set<string>();
  const tokens = model.tokens;
  for (let i = 0; i < tokens.length - 2; i++) {
    if (tokenIsIdentifier(tokens[i]) && tokens[i + 1]?.text === "." && tokenIsIdentifier(tokens[i + 2])) {
      if (normalizeIdentifierToken(tokens[i + 2]) === target) {
        qualifiers.add(extractQualifier(tokens, i));
      }
    }
  }
  return qualifiers;
}

/**
 * Builds the `column → qualifiers` map in one pass, instead of rescanning all tokens N times in batch mode.
 * Supports 2-part (table.column) and 3-part (schema.table.column) identifiers.
 */
function buildColumnQualifierMap(model: SqlSemanticModel): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  const tokens = model.tokens;
  for (let i = 0; i < tokens.length - 2; i++) {
    if (tokenIsIdentifier(tokens[i]) && tokens[i + 1]?.text === "." && tokenIsIdentifier(tokens[i + 2])) {
      const col = normalizeIdentifierToken(tokens[i + 2]);
      const qual = extractQualifier(tokens, i);
      let set = map.get(col);
      if (!set) {
        set = new Set();
        map.set(col, set);
      }
      set.add(qual);
    }
  }
  return map;
}

/**
 * Checks whether removing the qualifier would make the column name ambiguous.
 * 1. Scan qualifier.column patterns in the SQL: is the same column referenced by 2+ distinct qualifiers?
 * 2. Check rowSources columns (CTE/subquery cases): does the column appear in 2+ row sources?
 */
function isColumnAmbiguous(model: SqlSemanticModel, columnName: string): boolean {
  const target = columnName.toLowerCase();

  // 1. Check rowSources columns (when CTEs/subqueries carry column info)
  let sourcesWithColumn = 0;
  for (const rs of model.rowSources) {
    if (rs.columns?.some((c) => c.toLowerCase() === target)) {
      sourcesWithColumn++;
    }
  }
  if (sourcesWithColumn >= 2) return true;

  // 2. Scan qualifier.column patterns in the tokens and collect distinct qualifiers
  const qualifiers = collectColumnQualifiers(model, columnName);
  // 2+ distinct qualifiers reference the same column → unqualifying would be ambiguous
  return qualifiers.size >= 2;
}

// ==================== Qualify / Unqualify Identifier ====================

/**
 * Finds the full identifier token at the cursor.
 * trailingIdentifier is designed for completion, so its replacementRange stops at the cursor.
 * Intention actions need the range and text of the whole token.
 */
function findFullIdentifierToken(model: SqlSemanticModel, range: { start: number; end: number }): { prefix: string; replacementRange: { start: number; end: number } } | null {
  for (const token of model.tokens) {
    if (tokenIsIdentifier(token) && token.span.start === range.start && token.span.end > range.end) {
      return {
        prefix: unquoteSqlSemanticIdentifier(token),
        replacementRange: { start: token.span.start, end: token.span.end },
      };
    }
  }
  return null;
}

function buildQualifierActions(model: SqlSemanticModel, cursorIntentIn: SqlSemanticCursorIntent, sql: string, databaseType?: DatabaseType): IntentionAction[] {
  let cursorIntent = cursorIntentIn;

  // Fix: with the cursor inside an identifier, trailingIdentifier's replacementRange stops at the cursor.
  // Extend it to the range and text of the whole token.
  const fullToken = findFullIdentifierToken(model, cursorIntent.replacementRange);
  if (fullToken) {
    cursorIntent = {
      ...cursorIntent,
      prefix: fullToken.prefix,
      replacementRange: fullToken.replacementRange,
    };
  }
  // Combine qualifierParts + prefix into the full identifier segments
  // qualifierParts holds only qualifiers (table aliases); prefix holds the column name
  let parts = cursorIntent.qualifierParts;
  if (cursorIntent.prefix) {
    parts = [...parts, cursorIntent.prefix];
  }

  // Fallback: extract from the SQL text when there is neither prefix nor qualifierParts
  if (parts.length === 0 && sql && cursorIntent.replacementRange.start < cursorIntent.replacementRange.end) {
    const text = sql.slice(cursorIntent.replacementRange.start, cursorIntent.replacementRange.end);
    if (text.length > 0) {
      parts = splitQualifiedIdentifier(text, databaseType);
    }
  }

  if (parts.length === 0) return [];

  const actions: IntentionAction[] = [];
  const lastPart = parts[parts.length - 1] ?? "";

  // P1-2: skip projection aliases
  const aliasNames = collectProjectionAliasNames(model);
  if (aliasNames.has(lastPart.toLowerCase())) return [];

  // Skip table aliases (su is an alias, not a column, so no qualification)
  const tableAliasNames = collectTableAliasNames(model);
  if (tableAliasNames.has(lastPart.toLowerCase())) return [];

  // Qualified if qualifierParts is non-empty or the fallback extracted several segments
  const isQualified = cursorIntent.qualifierParts.length > 0 || parts.length > 1;

  if (isQualified) {
    // Check whether unqualifying would be ambiguous (same-named columns across JOINed tables)
    if (isColumnAmbiguous(model, lastPart)) {
      return [];
    }

    // Qualified → offer unqualify
    // Extend the span over the whole qualified identifier (e.g. `su`.`user_id`, not just `user_id`)
    let span = cursorIntent.replacementRange;
    if (cursorIntent.qualifierParts.length > 0) {
      // Iterate backwards for the token before replacementRange (avoids allocating with filter)
      let ti = model.tokens.length - 1;
      while (ti >= 0) {
        const t = model.tokens[ti];
        if (t.span.end <= cursorIntent.replacementRange.start && t.kind !== "comment" && t.kind !== "string") break;
        ti--;
      }
      // Check whether a "." immediately precedes replacementRange
      if (ti >= 0 && model.tokens[ti].text === ".") {
        ti--;
        // Look backwards for the qualifier identifier
        while (ti >= 0) {
          const token = model.tokens[ti];
          // Skip comment/string tokens
          if (token.kind === "comment" || token.kind === "string") {
            ti--;
            continue;
          }
          if (token.kind === "word" || token.kind === "quoted_identifier") {
            span = { start: token.span.start, end: cursorIntent.replacementRange.end };
            ti--;
            // Keep looking back for a schema.table.column pattern
            if (ti >= 0 && model.tokens[ti].text === ".") {
              ti--;
              continue;
            }
          }
          break;
        }
      }
    }
    const quote = supportsColumnNameQuoting(databaseType);
    const quotedColumn = quote ? quoteTableIdentifier(databaseType, lastPart) : lastPart;
    actions.push({
      kind: "unqualify_identifier",
      span,
      replacement: quotedColumn,
    });
    return actions;
  }

  // Unqualified → offer qualify
  const target = resolveNavigationTarget(model, cursorIntent);
  if (target) {
    const quote = supportsColumnNameQuoting(databaseType);
    const qualifier = quote ? quoteTableIdentifier(databaseType, target.alias ?? target.name) : (target.alias ?? target.name);
    const quotedColumn = quote ? quoteTableIdentifier(databaseType, lastPart) : lastPart;
    actions.push({
      kind: "qualify_identifier" as const,
      span: cursorIntent.replacementRange,
      replacement: `${qualifier}.${quotedColumn}`,
    });
    return actions;
  }

  // Multiple tables: when the owning table can't be inferred, offer qualification with every candidate table
  const scope = findScopeContainingCursor(model, cursorIntent.replacementRange.start);
  if (scope) {
    const tableSources = scope.rowSources.filter((rs) => rs.kind === "table" || rs.kind === "cte");
    if (tableSources.length > 1) {
      const quote = supportsColumnNameQuoting(databaseType);
      const quotedColumn = quote ? quoteTableIdentifier(databaseType, lastPart) : lastPart;
      for (const source of tableSources) {
        const qualifierName = source.alias ?? source.name;
        const qualifier = quote ? quoteTableIdentifier(databaseType, qualifierName) : qualifierName;
        actions.push({
          kind: "qualify_identifier" as const,
          span: cursorIntent.replacementRange,
          replacement: `${qualifier}.${quotedColumn}`,
          label: `${qualifierName}.${lastPart}`,
        });
      }
    }
  }

  return actions;
}

/**
 * Splits qualified identifier text into segments, handling each quoting style.
 * For example: `su`.`user_id` → ["su", "user_id"]
 *       su.user_id → ["su", "user_id"]
 *       `user_id` → ["user_id"]
 */
function splitQualifiedIdentifier(text: string, databaseType?: DatabaseType): string[] {
  const parts: string[] = [];
  let i = 0;

  while (i < text.length) {
    const part = readIdentifierPart(text, i, databaseType);
    if (!part) {
      i++;
      continue;
    }
    parts.push(part.text);
    i = part.end;

    // Skip the "." separator
    if (text[i] === ".") {
      i++;
      continue;
    }
    break;
  }

  return parts.filter(Boolean);
}

/**
 * Finds the innermost scope containing the cursor.
 *
 * Note: each clause's end in clauseSpans only reaches the next token's start (very narrow), so it
 * cannot cover the whole clause. So the scope's statement span is preferred for deciding where the
 * cursor belongs, falling back to clauseSpans only when the statement span is unavailable.
 */
function findScopeContainingCursor(model: SqlSemanticModel, cursor: number) {
  let best: SqlSemanticScope | undefined;
  for (const s of model.scopes) {
    if (s.rowSources.length === 0) continue;
    // Prefer the statement span (covers the whole statement, so the cursor must be inside it)
    if (cursor >= s.span.start && cursor <= s.span.end) {
      best = s; // Take the last match (innermost)
      continue;
    }
    // Fallback: check clauseSpans
    const spans = [s.clauseSpans.select, s.clauseSpans.from, s.clauseSpans.where, s.clauseSpans.having, s.clauseSpans.groupBy, s.clauseSpans.orderBy, s.clauseSpans.limit].filter(Boolean) as { start: number; end: number }[];
    if (spans.some((sp) => cursor >= sp.start && cursor <= sp.end)) {
      best = s;
    }
  }
  return best;
}

function resolveNavigationTarget(model: SqlSemanticModel, cursorIntent: SqlSemanticCursorIntent, qualifierMap?: Map<string, Set<string>>): { name: string; alias?: string } | null {
  // 1. Prefer the semantic targetSourceId
  if (cursorIntent.targetSourceId) {
    const source = model.rowSources.find((rs) => rs.id === cursorIntent.targetSourceId);
    if (source) return { name: source.name, alias: source.alias };
  }

  // 2. Try resolveSqlSemanticNavigationTarget (works for qualified identifiers)
  try {
    const target = resolveSqlSemanticNavigationTarget(model, cursorIntent.qualifierParts);
    if (target) return { name: target.name, alias: target.alias };
  } catch {
    // ignore
  }

  // 3. Fallback — find the scope containing the cursor
  const scope = findScopeContainingCursor(model, cursorIntent.replacementRange.start);
  if (scope) {
    const tableSources = scope.rowSources.filter((rs) => rs.kind === "table" || rs.kind === "cte");
    // 3a. Single table → return it directly
    if (tableSources.length === 1) {
      return { name: tableSources[0].name, alias: tableSources[0].alias };
    }

    // 3b. Multiple tables → scan the SQL for qualifiers referencing the same column
    // If exactly one qualifier references the column in the SQL, that is its table
    if (cursorIntent.prefix && tableSources.length > 1) {
      const qualifiers = qualifierMap?.get(cursorIntent.prefix.toLowerCase()) ?? collectColumnQualifiers(model, cursorIntent.prefix);
      if (qualifiers.size === 1) {
        const qualifier = [...qualifiers][0];
        // Supports schema.table qualifiers
        const source = tableSources.find((rs) => {
          const alias = rs.alias?.toLowerCase();
          const name = rs.name.toLowerCase();
          if (alias === qualifier || name === qualifier) return true;
          // 3-part: qualifier = "schema.table", match against metadataTarget
          const dotIdx = qualifier.indexOf(".");
          if (dotIdx > 0) {
            const qualTable = qualifier.slice(dotIdx + 1);
            return alias === qualTable || name === qualTable;
          }
          return false;
        });
        if (source) return { name: source.name, alias: source.alias };
      }
    }
  }

  return null;
}

// ==================== Expand Wildcard Context ====================

export function prepareExpandWildcardContext(sql: string, cursor: number, databaseType?: DatabaseType, dialect?: "mysql" | "postgres" | "sqlserver"): { rowSources: SqlSemanticRowSource[]; starSpan: { start: number; end: number } } | null {
  const model = buildSqlSemanticModel(sql, cursor, { databaseType, dialect });

  if (model.cursorIntent.kind !== "star") return null;

  const { cursorIntent } = model;

  const scope = findSelectScopeForCursor(model, cursorIntent);

  if (!scope) return null;

  const rowSources = scope.rowSources.filter((rs) => rs.kind === "table" || rs.kind === "cte");

  if (rowSources.length === 0) return null;

  const starSpan = cursorIntent.replacementRange.start === cursorIntent.replacementRange.end ? { start: cursorIntent.replacementRange.start, end: cursorIntent.replacementRange.end + 1 } : cursorIntent.replacementRange;

  return { rowSources, starSpan };
}
