import { describe, expect, it } from "vitest";
import { currentEditorLineNumber, resolveEditorGotoLine, type EditorGotoLineDocument } from "@/lib/editor/editorGotoLine";

/** A stub with a fixed line width (10 characters per line) instead of CodeMirror's Text. */
function makeDoc(lines: number): EditorGotoLineDocument & { lineAt(position: number): { number: number } } {
  return {
    lines,
    line: (number: number) => ({ number, from: (number - 1) * 10 }),
    lineAt: (position: number) => ({ number: Math.floor(position / 10) + 1 }),
  };
}

describe("resolveEditorGotoLine", () => {
  it("parses a valid line number and returns that line's start offset", () => {
    const doc = makeDoc(150);
    expect(resolveEditorGotoLine("1", doc)).toEqual({ ok: true, line: 1, from: 0 });
    expect(resolveEditorGotoLine("42", doc)).toEqual({ ok: true, line: 42, from: 410 });
    expect(resolveEditorGotoLine("150", doc)).toEqual({ ok: true, line: 150, from: 1490 });
  });

  it("ignores surrounding whitespace", () => {
    expect(resolveEditorGotoLine("  7  ", makeDoc(10))).toEqual({ ok: true, line: 7, from: 60 });
  });

  it("treats empty input as empty", () => {
    expect(resolveEditorGotoLine("", makeDoc(10))).toEqual({ ok: false, reason: "empty" });
    expect(resolveEditorGotoLine("   ", makeDoc(10))).toEqual({ ok: false, reason: "empty" });
  });

  it("treats non-decimal digits as invalid", () => {
    for (const value of ["abc", "1.5", "1e3", "+1", "-1", "１２", "1 2", "0x10"]) {
      expect(resolveEditorGotoLine(value, makeDoc(10))).toEqual({ ok: false, reason: "invalid" });
    }
  });

  it("treats an out-of-bounds line number as out-of-range", () => {
    const doc = makeDoc(10);
    expect(resolveEditorGotoLine("0", doc)).toEqual({ ok: false, reason: "out-of-range" });
    expect(resolveEditorGotoLine("11", doc)).toEqual({ ok: false, reason: "out-of-range" });
    expect(resolveEditorGotoLine("999999999999999999999", doc)).toEqual({ ok: false, reason: "out-of-range" });
  });

  it("a single-line document accepts only line 1", () => {
    const doc = makeDoc(1);
    expect(resolveEditorGotoLine("1", doc)).toEqual({ ok: true, line: 1, from: 0 });
    expect(resolveEditorGotoLine("2", doc)).toEqual({ ok: false, reason: "out-of-range" });
  });
});

describe("currentEditorLineNumber", () => {
  it("returns the line number at the cursor", () => {
    const doc = makeDoc(20);
    expect(currentEditorLineNumber(doc, 0)).toBe(1);
    expect(currentEditorLineNumber(doc, 95)).toBe(10);
    expect(currentEditorLineNumber(doc, 199)).toBe(20);
  });
});
