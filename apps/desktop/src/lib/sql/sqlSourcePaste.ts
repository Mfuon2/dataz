/**
 * Restores "string-concatenated SQL" copied out of source code.
 *
 * Use case: the user copies concatenated SQL from Java / JS / TS / Python / Go / C# / Kotlin / PHP source,
 * such as
 *
 *     "SELECT * " +
 *     "FROM users \n " +
 *     "WHERE id = 1"
 *
 * and, when pasting into the SQL editor, wants the string quotes, `+` operators and `\n`
 * escapes removed automatically, leaving plain executable SQL.
 *
 * Design principles (better to not convert than to corrupt the user's content):
 * 1. Only attempt a restore when the whole text consists of string literals plus valid joiners (whitespace / + / .);
 * 2. The result must start with a SQL statement keyword, otherwise it's a false positive and the input is returned unchanged;
 * 3. Any parse failure or oversized input returns the input unchanged, and the function never throws.
 */

/** Give up parsing above this length to avoid character-by-character scans of huge text */
export const SQL_SOURCE_PASTE_MAX_LENGTH = 256 * 1024;

/** Restore result: when changed is false, sql equals the input and the caller should paste it as is */
export interface SqlSourcePasteResult {
  /** Restored SQL; equals the input when not recognized */
  sql: string;
  /** Whether a restore happened */
  changed: boolean;
}

/**
 * The result must start with a SQL statement keyword, ruling out ordinary source strings mistaken for SQL.
 * Leading whitespace, line comments and block comments are allowed.
 */
const SQL_STATEMENT_START_RE =
  /^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*(?:SELECT|WITH|INSERT|UPDATE|DELETE|MERGE|REPLACE|UPSERT|CREATE|ALTER|DROP|TRUNCATE|RENAME|CALL|EXEC|EXECUTE|EXPLAIN|SHOW|DESC|DESCRIBE|SET|USE|GRANT|REVOKE|VACUUM|ANALYZE|PRAGMA|BEGIN|START|COMMIT|ROLLBACK|SAVEPOINT|DECLARE|LOCK|UNLOCK)\b/i;

/**
 * Assignment prefix allowed before the first literal, for example:
 * `sql = `, `String sql = `, `final String SQL = `, `query := `, `const q = `.
 * A trailing opening parenthesis is allowed (covers `sql = ("..." "..." )`).
 * Quotes are not allowed in the prefix, so it never swallows the literal itself.
 * Group 1 is the prefix text before `=` and group 2 the assignment operator, used to tell
 * declarative assignments from bare identifier assignments (see DECLARATION_KEYWORD_RE).
 */
const ASSIGNMENT_PREFIX_RE = /^([A-Za-z0-9_$.[\]<>,:\s]*?)(:?=)\s*\(?\s*/;

/**
 * Whether an assignment prefix is declarative: it contains a declaration keyword (a Java/Kotlin/JS/TS/Go
 * type, or var/const/let/final/val, etc.). `:=` (Go short declaration) also counts.
 * A bare identifier assignment (e.g. `status = 'DELETE'`) is not a declaration: a single literal doesn't prove
 * the text is SQL copied from source, so it is only restored when two or more literals are concatenated,
 * to avoid rewriting a single SQL keyword string inside a condition fragment.
 */
const DECLARATION_KEYWORD_RE = /(?:^|[^A-Za-z0-9_$])(?:string|const|let|var|final|val|def|dim|static)(?:[^A-Za-z0-9_$]|$)/i;

/** Allowed trailing characters: whitespace, line continuations, closing parentheses and a statement-ending semicolon */
const TRAILING_TAIL_RE = /^[\s\\]*\)*[\s\\]*;?[\s\\]*$/;

/** Letters that may precede a quote to modify string semantics (Python r/b/f/u, C# @/$, etc.) */
const LITERAL_PREFIX_CHARS = new Set(["r", "R", "b", "B", "u", "U", "f", "F", "@", "$"]);

/** Joiners allowed between two literals: `+` in Java/JS/Go/Python, `.` in PHP/Ruby */
const CONNECTOR_CHARS = new Set(["+", "."]);

interface StringLiteralToken {
  /** Content with escapes already resolved per source-language rules */
  content: string;
  /** Position after the literal (index of the next character to parse) */
  end: number;
}

/**
 * Skip whitespace and line continuations (`\` + newline) and return the new position.
 */
function skipBlank(source: string, from: number): number {
  let pos = from;
  while (pos < source.length) {
    const ch = source[pos];
    if (/\s/.test(ch)) {
      pos += 1;
      continue;
    }
    // Line continuation: a backslash directly followed by a newline counts as whitespace
    if (ch === "\\" && pos + 1 < source.length && /[\r\n]/.test(source[pos + 1])) {
      pos += 2;
      if (source[pos - 1] === "\r" && source[pos] === "\n") pos += 1;
      continue;
    }
    break;
  }
  return pos;
}

/**
 * Unescape the escape sequences in an escaped string (common rules for non-raw Java/JS/Python literals).
 * Unknown escapes keep the backslash (JS/Python semantics), so LIKE patterns and the like aren't rewritten.
 */
function unescapeLiteralContent(raw: string): string {
  let out = "";
  for (let index = 0; index < raw.length; index += 1) {
    const ch = raw[index];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = raw[index + 1];
    if (next === undefined) {
      out += "\\";
      continue;
    }
    index += 1;
    switch (next) {
      case "n":
        out += "\n";
        break;
      case "r":
        out += "\r";
        break;
      case "t":
        out += "\t";
        break;
      case "b":
        out += "\b";
        break;
      case "f":
        out += "\f";
        break;
      case "v":
        out += "\v";
        break;
      case "0":
        out += "\0";
        break;
      case "\n":
        // Line continuation: backslash + newline produces no output
        break;
      case "u": {
        const hex = raw.slice(index + 1, index + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16));
          index += 4;
        } else {
          out += "u";
        }
        break;
      }
      case "x": {
        const hex = raw.slice(index + 1, index + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16));
          index += 2;
        } else {
          out += "x";
        }
        break;
      }
      case "'":
      case '"':
      case "`":
      case "\\":
      case "/":
        // Identity escapes for quotes/backslash/slash: drop the backslash
        out += next;
        break;
      default:
        // Unknown escape: JS/Python keep the backslash (e.g. LIKE '100\%');
        // in Java an unknown escape is a compile error anyway, so keeping the backslash stays closer to the user's text
        out += "\\" + next;
        break;
    }
  }
  return out;
}

/** In a C# verbatim string (@"...") `""` means one double quote and backslashes are not escapes */
function unescapeVerbatimContent(raw: string): string {
  return raw.replace(/""/g, '"');
}

/**
 * Whether a semantic prefix precedes the quote (e.g. `r"` / `f"` / `@$"`); returns the prefix start index.
 * It only counts as a prefix when it touches the quote, is at most 3 characters long and isn't preceded by an identifier character,
 * so content like `name"x"` isn't misread.
 */
function literalPrefixStart(source: string, quotePos: number): number {
  let start = quotePos;
  while (start > 0 && quotePos - start < 3 && LITERAL_PREFIX_CHARS.has(source[start - 1])) {
    const before = start - 2;
    if (before >= 0 && /[\w$]/.test(source[before])) break;
    start -= 1;
  }
  return start;
}

/**
 * Whether cursor is at a "prefix letters + quote" form (`r"` / `f"` / `b'` / `@$"`, etc.);
 * if so returns the quote index, otherwise null.
 */
function quoteAfterLiteralPrefix(source: string, cursor: number): number | null {
  let pos = cursor;
  while (pos < source.length && pos - cursor < 3 && LITERAL_PREFIX_CHARS.has(source[pos])) pos += 1;
  if (pos === cursor || pos >= source.length) return null;
  return source[pos] === '"' || source[pos] === "'" || source[pos] === "`" ? pos : null;
}

/**
 * Read one literal at cursor, allowing preceding modifier letters (`r"..."` / `@"..."`).
 */
function readLiteralAtCursor(source: string, cursor: number): StringLiteralToken | null {
  const directQuote = source[cursor];
  const quotePos = directQuote === '"' || directQuote === "'" || directQuote === "`" ? cursor : quoteAfterLiteralPrefix(source, cursor);
  if (quotePos === null) return null;
  return readStringLiteral(source, quotePos);
}

/**
 * Read a string literal at quotePos. Supports:
 * - single quotes / double quotes / backticks (JS template strings; `${}` kept as is);
 * - triple-quoted text blocks (Java, Python `"""` / `'''`);
 * - raw prefix (Python `r""`) and C# verbatim strings (`@"..."`).
 * Returns null when unclosed or not a literal.
 */
function readStringLiteral(source: string, quotePos: number): StringLiteralToken | null {
  const quote = source[quotePos];
  if (quote !== '"' && quote !== "'" && quote !== "`") return null;

  const prefixStart = literalPrefixStart(source, quotePos);
  const prefix = source.slice(prefixStart, quotePos);
  const isRaw = /[rR]/.test(prefix) || prefix.includes("@");
  const isVerbatim = prefix.includes("@");
  const isTriple = source.startsWith(quote.repeat(3), quotePos);
  const openLength = isTriple ? 3 : 1;

  let pos = quotePos + openLength;
  let rawContent = "";
  while (pos < source.length) {
    const ch = source[pos];
    if (!isRaw && ch === "\\") {
      // Escape sequences are handled whole by the unescape function; here we only avoid treating them as the closing quote
      rawContent += ch;
      if (pos + 1 < source.length) rawContent += source[pos + 1];
      pos += 2;
      continue;
    }
    if (isRaw && ch === "\\" && !isVerbatim) {
      // Python raw string: backslashes don't escape, but keep "backslash + quote" so the string isn't cut short
      rawContent += ch;
      if (pos + 1 < source.length) rawContent += source[pos + 1];
      pos += 2;
      continue;
    }
    if (isVerbatim && ch === quote && source[pos + 1] === quote) {
      // In a C# verbatim string `""` means one double quote, not the closing quote
      rawContent += quote + quote;
      pos += 2;
      continue;
    }
    if (isTriple ? source.startsWith(quote.repeat(3), pos) : ch === quote) {
      const end = pos + openLength;
      const content = isVerbatim ? unescapeVerbatimContent(rawContent) : isRaw ? rawContent : unescapeLiteralContent(rawContent);
      return { content, end };
    }
    rawContent += ch;
    pos += 1;
  }
  return null;
}

/**
 * Whether the text between two literals (between is its raw text) is a valid concatenation:
 * - implicit concatenation (Python/Kotlin): only whitespace, and there really is whitespace;
 * - explicit concatenation: whitespace + `+` or `.` + whitespace.
 * Anything else (e.g. `||`, `,`, function arguments) means "not source concatenation", and the restore is abandoned.
 */
function isLiteralSeparator(between: string, sawConnector: boolean): boolean {
  const compact = between.replace(/\\\s/g, "");
  if (sawConnector) return /^\s*[+.]\s*$/.test(compact);
  return compact.length > 0 && /^\s+$/.test(compact);
}

/**
 * Parse the whole "source-concatenated SQL"; on success returns the literal contents in order.
 * Returns null as soon as anything unexplained appears (the caller then pastes the original text).
 */
function parseSourceSqlLiterals(source: string): string[] | null {
  let pos = 0;
  const prefixMatch = source.match(ASSIGNMENT_PREFIX_RE);
  let bareAssignment = false;
  if (prefixMatch) {
    // Bare identifier assignment (no declaration keyword and not :=): only multi-literal concatenation counts as source SQL
    bareAssignment = prefixMatch[2] !== ":=" && !DECLARATION_KEYWORD_RE.test(prefixMatch[1]);
    pos = prefixMatch[0].length;
  }
  pos = skipBlank(source, pos);

  const first = readLiteralAtCursor(source, pos);
  if (!first) return null;
  const fragments = [first.content];
  pos = first.end;

  for (;;) {
    const gapStart = pos;
    let cursor = skipBlank(source, pos);
    let sawConnector = false;
    if (cursor < source.length && CONNECTOR_CHARS.has(source[cursor])) {
      sawConnector = true;
      cursor = skipBlank(source, cursor + 1);
    }

    const next = readLiteralAtCursor(source, cursor);
    if (!next) {
      // No more literals: only "whitespace + optional closing parenthesis/semicolon" may follow
      if (!TRAILING_TAIL_RE.test(source.slice(gapStart))) return null;
      if (bareAssignment && fragments.length < 2) return null;
      return fragments;
    }
    if (!isLiteralSeparator(source.slice(gapStart, cursor), sawConnector)) return null;
    fragments.push(next.content);
    pos = next.end;
  }
}

/**
 * Restore concatenated SQL copied from source code to plain SQL.
 *
 * @param source the original clipboard text
 * @param maxLength parse length limit; longer input is returned unchanged
 * @returns the restore result; changed false means not recognized and the caller should paste as is
 */
export function restoreSqlFromSourcePaste(source: string, maxLength: number = SQL_SOURCE_PASTE_MAX_LENGTH): SqlSourcePasteResult {
  const unchanged: SqlSourcePasteResult = { sql: source, changed: false };
  if (typeof source !== "string" || source.length === 0 || source.length > maxLength) return unchanged;

  const trimmed = source.trim();
  if (!trimmed) return unchanged;

  const fragments = parseSourceSqlLiterals(trimmed);
  if (!fragments || fragments.length === 0) return unchanged;

  const joined = fragments.join("").trim();
  // Don't rewrite when the result is empty or identical to the input (e.g. it wasn't literal concatenation)
  if (!joined || joined === trimmed) return unchanged;
  // The result must look like a SQL statement, otherwise it's a false positive
  if (!SQL_STATEMENT_START_RE.test(joined)) return unchanged;

  return { sql: joined, changed: true };
}
