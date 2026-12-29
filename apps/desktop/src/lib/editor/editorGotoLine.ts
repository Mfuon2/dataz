/**
 * Input parsing for "Go to line".
 *
 * Does just two things: parses what the user typed in the go-to box into a line number, and returns that line's start
 * offset in the document. Decoupled from CodeMirror (depends only on the `lines` / `line()` members), so it can take a
 * `Text` directly and unit tests can cover edge cases with minimal stubs.
 */

export interface EditorGotoLineDocument {
  readonly lines: number;
  line(number: number): { readonly number: number; readonly from: number };
}

export type EditorGotoLineFailure = "empty" | "invalid" | "out-of-range";

export type EditorGotoLineResolution = { ok: true; line: number; from: number } | { ok: false; reason: EditorGotoLineFailure };

/** Accepts decimal digits only: `+1`, `1.5`, `1e3`, full-width digits, etc. are all invalid input. */
const DECIMAL_DIGITS = /^\d+$/;

export function resolveEditorGotoLine(input: string, doc: EditorGotoLineDocument): EditorGotoLineResolution {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  if (!DECIMAL_DIGITS.test(trimmed)) return { ok: false, reason: "invalid" };
  const line = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(line) || line < 1 || line > doc.lines) return { ok: false, reason: "out-of-range" };
  return { ok: true, line, from: doc.line(line).from };
}

/** Prefill for the go-to box: the cursor's current line (same as VS Code; pressing Enter stays put). */
export function currentEditorLineNumber(doc: EditorGotoLineDocument & { lineAt(position: number): { readonly number: number } }, position: number): number {
  return doc.lineAt(position).number;
}
