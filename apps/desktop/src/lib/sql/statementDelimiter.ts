export interface StatementDelimiterDocument {
  readonly length: number;
  sliceString(from: number, to: number): string;
}

type StatementDelimiterSource = string | StatementDelimiterDocument;

export function trailingStatementDelimiterPosition(source: StatementDelimiterSource, rangeTo: number, delimiter = ";"): number | null {
  let delimiterPos = rangeTo;
  let lineBreakCount = 0;
  while (delimiterPos < source.length) {
    const char = sliceSource(source, delimiterPos, delimiterPos + 1);
    if (!/\s/u.test(char)) break;
    if (char === "\n" && ++lineBreakCount > 1) return null;
    delimiterPos += 1;
  }
  return sliceSource(source, delimiterPos, delimiterPos + delimiter.length) === delimiter ? delimiterPos : null;
}

export function cursorBelongsToTrailingStatementDelimiter(source: StatementDelimiterSource, rangeTo: number, cursorPos: number, delimiter = ";"): boolean {
  if (cursorPos < rangeTo) return false;
  const delimiterPos = trailingStatementDelimiterPosition(source, rangeTo, delimiter);
  if (delimiterPos === null) return false;
  const delimiterEnd = delimiterPos + delimiter.length;
  if (cursorPos <= delimiterEnd) return true;

  const afterDelimiter = sliceSource(source, delimiterEnd, cursorPos);
  // Between the delimiter and the cursor only whitespace or a trailing comment is allowed (e.g. `SELECT 1; -- note`).
  // Block comments may span lines, but a newline outside a comment means the cursor is on the next line;
  // otherwise a cursor after an end-of-line comment would be wrongly claimed by the next statement's leading region
  return trailingGapIsWhitespaceOrComment(afterDelimiter);
}

/**
 * Whether the gap between a statement delimiter and the cursor contains only whitespace and comments.
 * Newlines are allowed inside block comments. A newline outside a comment means the cursor has left the delimiter's line.
 */
function trailingGapIsWhitespaceOrComment(gap: string): boolean {
  let i = 0;
  while (i < gap.length) {
    const ch = gap[i] ?? "";
    const next = gap[i + 1] ?? "";

    // Skip plain whitespace
    if (ch === " " || ch === "\t" || ch === "\r") {
      i += 1;
      continue;
    }

    if (ch === "\n") return false;

    // Line comment: `--` (SQL standard) or `//` (MongoDB shell); everything to the end of the line is a comment
    if ((ch === "-" && next === "-") || (ch === "/" && next === "/")) return true;

    // `#` line comment (MySQL etc.), but `#{` is MyBatis parameter syntax, not a comment
    if (ch === "#" && next !== "{") return true;

    // Block comment /* ... */: skip it and keep checking the rest of the gap
    if (ch === "/" && next === "*") {
      const close = gap.indexOf("*/", i + 2);
      // Unclosed block comment: treat the rest as comment
      if (close === -1) return true;
      i = close + 2;
      continue;
    }

    // Any other content means there is statement text after the cursor, so it doesn't belong to the previous statement
    return false;
  }
  return true;
}

function sliceSource(source: StatementDelimiterSource, from: number, to: number): string {
  return typeof source === "string" ? source.slice(from, to) : source.sliceString(from, to);
}
