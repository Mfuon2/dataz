import { describe, expect, it } from "vitest";
import { createI18n } from "vue-i18n";
import en from "@/i18n/locales/en";
import ja from "@/i18n/locales/ja";
import { formatSqlText } from "@/lib/sql/sqlFormatter";
import { formatSqlFormatErrorReason, formatSqlFormatErrorToast, isFullWidthPunctuation, parseSqlFormatError } from "@/lib/sql/sqlFormatError";

function makeTranslator(locale: "en" | "ja") {
  const i18n = createI18n({
    legacy: false,
    locale,
    messages: { en, ja },
    missingWarn: false,
    fallbackWarn: false,
  });
  return (key: string, params?: Record<string, unknown>) => i18n.global.t(key, params ?? {});
}

describe("sqlFormatError", () => {
  const tEn = makeTranslator("en");
  const tJa = makeTranslator("ja");

  it("identifies a full-width comma from real sql-formatter lexer errors (#16320)", async () => {
    const sql = ["SELECT GH.MENZH 住院号,", "       YB.JIESCZY 结账id，", "       dm.daimmc 医疗类别", "FROM GHXX GH;"].join("\n");

    let caught: unknown;
    try {
      await formatSqlText(sql, "oracle");
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    const detail = parseSqlFormatError(caught);
    expect(detail).toMatchObject({
      kind: "unexpected-character",
      token: "，",
      line: 2,
      column: 23,
    });
    expect(isFullWidthPunctuation(detail.token!)).toBe(true);
    expect(formatSqlFormatErrorToast(detail, tJa)).toBe('SQLのフォーマットに失敗しました（2 行 23 列）: 全角文字 "，" が含まれています');
    expect(formatSqlFormatErrorToast(detail, tEn)).toBe('Failed to format SQL (line 2, col 23): unexpected full-width character "，"');
    expect(formatSqlFormatErrorReason(detail, tJa)).toBe('2 行 23 列: 全角文字 "，" が含まれています');
  });

  it("isolates a single full-width punctuation character even when followed by code on the same line", () => {
    const err = new Error('Parse error: Unexpected "（a, b） FRO" at line 1 column 14.\nSQL dialect used: "mysql".');
    const detail = parseSqlFormatError(err);

    expect(detail).toMatchObject({
      kind: "unexpected-character",
      token: "（",
      line: 1,
      column: 14,
    });
    expect(formatSqlFormatErrorToast(detail, tJa)).toBe('SQLのフォーマットに失敗しました（1 行 14 列）: 全角文字 "（" が含まれています');
  });

  it("keeps the first line snippet for non-full-width lexer errors such as unclosed strings", async () => {
    let caught: unknown;
    try {
      await formatSqlText("SELECT 'hello\nFROM t", "oracle");
    } catch (error) {
      caught = error;
    }

    const detail = parseSqlFormatError(caught);
    expect(detail).toMatchObject({
      kind: "unexpected-character",
      token: "'hello",
      line: 1,
      column: 8,
    });
    expect(formatSqlFormatErrorToast(detail, tJa)).toBe('SQLのフォーマットに失敗しました（1 行 8 列）: "\'hello" を解析できません');
    expect(formatSqlFormatErrorToast(detail, tEn)).toBe('Failed to format SQL (line 1, col 8): unexpected "\'hello"');
  });

  it("strips Nearley state-machine dumps for unexpected syntax tokens", async () => {
    let caught: unknown;
    try {
      await formatSqlText("SELECT 1) FROM t", "mysql");
    } catch (error) {
      caught = error;
    }

    const detail = parseSqlFormatError(caught);
    expect(detail).toMatchObject({
      kind: "unexpected-token",
      token: ")",
      line: 1,
      column: 9,
    });
    const toast = formatSqlFormatErrorToast(detail, tJa);
    expect(toast).toBe('SQLのフォーマットに失敗しました（1 行 9 列）: 予期しないトークン ")"');
    expect(toast).not.toContain("Instead, I was expecting");
  });

  it("reports unexpected EOF as an incomplete statement", async () => {
    let caught: unknown;
    try {
      await formatSqlText("SELECT (1 + 2 FROM t", "mysql");
    } catch (error) {
      caught = error;
    }

    const detail = parseSqlFormatError(caught);
    expect(detail).toMatchObject({
      kind: "unexpected-eof",
      line: 1,
      column: 21,
    });
    expect(formatSqlFormatErrorToast(detail, tJa)).toBe("SQLのフォーマットに失敗しました（1 行 21 列）: SQL 文が不完全か、予期せず終了しました");
    expect(formatSqlFormatErrorToast(detail, tEn)).toBe("Failed to format SQL (line 1, col 21): incomplete SQL or unexpected end of statement");
  });

  it("maps selection-relative line and column numbers back to document coordinates", () => {
    const firstLineErr = new Error('Parse error: Unexpected "，b" at line 1 column 5.');
    expect(parseSqlFormatError(firstLineErr, { lineOffset: 9, firstLineColumnOffset: 4 })).toMatchObject({
      kind: "unexpected-character",
      token: "，",
      line: 10,
      column: 9,
    });

    const laterLineErr = new Error('Parse error: Unexpected "，\n c" at line 3 column 7.');
    expect(parseSqlFormatError(laterLineErr, { lineOffset: 9, firstLineColumnOffset: 4 })).toMatchObject({
      kind: "unexpected-character",
      token: "，",
      line: 12,
      column: 7,
    });
  });

  it("handles oversized SQL, invalid SQL, ambiguous grammar, and generic errors cleanly", () => {
    expect(formatSqlFormatErrorToast(parseSqlFormatError(new Error("SQL is too large to format safely.")), tJa)).toBe("SQLのフォーマットに失敗しました: SQL が大きすぎるため安全にフォーマットできません");

    const ambiguous = new Error('Parse error: Ambiguous grammar\n[{"type":"statement","huge":true}]');
    expect(formatSqlFormatErrorToast(parseSqlFormatError(ambiguous), tEn)).toBe("Failed to format SQL: invalid SQL syntax");

    const generic = parseSqlFormatError(new Error("Custom error line 1\nstack trace line 2"));
    expect(formatSqlFormatErrorToast(generic, tEn)).toBe("Failed to format SQL: Custom error line 1");

    const empty = parseSqlFormatError(new Error(""));
    expect(formatSqlFormatErrorToast(empty, tEn)).toBe("Failed to format SQL");
  });
});
