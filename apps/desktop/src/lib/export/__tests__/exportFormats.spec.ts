import { describe, expect, it } from "vitest";
import { csvExportMode } from "@/lib/export/csvQuoteMode";
import { formatCsv, formatTsv } from "@/lib/export/exportFormats";

describe("formatCsv NULL handling", () => {
  it("writes NULL as an unquoted marker and an empty string as an empty quoted field", () => {
    // Even with quote mode = all, the NULL literal must be unquoted: PostgreSQL/ClickHouse CSV readers
    // don't treat a quoted `"\N"` as NULL; bare `\N` is the form they and MySQL all recognise.
    expect(
      formatCsv(
        ["id", "name"],
        [
          [1, ""],
          [2, null],
        ],
        "all",
        "\\N",
      ),
    ).toBe('"id","name"\n"1",""\n"2",\\N');
  });

  it("keeps the marker unquoted when only necessary fields are quoted", () => {
    expect(
      formatCsv(
        ["id", "name"],
        [
          [1, ""],
          [2, null],
        ],
        "necessary",
        "\\N",
      ),
    ).toBe("id,name\n1,\n2,\\N");
  });

  it("quotes a marker that itself needs quoting", () => {
    // A custom literal containing the delimiter can't be written bare, so it degrades to an ordinary quoted field
    expect(formatCsv(["id", "name"], [[1, null]], "all", "a,b")).toBe('"id","name"\n"1","a,b"');
  });

  it("restores the legacy empty field when the marker is disabled", () => {
    // With literals off, NULL is a completely empty field and the empty string is `""`: CSV quoting still distinguishes them,
    // but the Dataz importer compares unquoted values, so the old format can't rely on that distinction when round-tripping.
    expect(
      formatCsv(
        ["id", "name"],
        [
          [1, ""],
          [2, null],
        ],
        "all",
        "",
      ),
    ).toBe('"id","name"\n"1",""\n"2",');
  });
});

describe("formatTsv", () => {
  it("copies a value that only contains double quotes verbatim (#10087)", () => {
    const output = formatTsv(["id", "mag"], [[1, '"9932b4d2ad1c4ff88b5bfe1690ee1bb8"']]);

    expect(output).toBe('id\tmag\n1\t"9932b4d2ad1c4ff88b5bfe1690ee1bb8"');
  });

  it("still quotes values containing a tab or newline so the TSV shape survives", () => {
    const output = formatTsv(["v"], [["a\tb"], ["c\nd"]]);

    expect(output).toBe('v\n"a\tb"\n"c\nd"');
  });

  it("renders NULL as the null literal and an empty string as an empty field", () => {
    const output = formatTsv(
      ["id", "name"],
      [
        [1, null],
        [2, ""],
      ],
    );

    expect(output).toBe("id\tname\n1\t\\N\n2\t");
  });

  it("falls back to an empty NULL field when the literal is disabled", () => {
    const output = formatTsv(["id", "name"], [[1, null]], "");

    expect(output).toBe("id\tname\n1\t");
  });
});

describe("CSV long integers for Excel", () => {
  it("keeps the existing quote preference when toggling Excel compatibility", () => {
    for (const csvQuoteMode of ["all", "necessary"] as const) {
      expect(csvExportMode({ csvQuoteMode })).toBe(csvQuoteMode);
      expect(csvExportMode({ csvQuoteMode, csvLongIntegerAsText: true })).toBe(csvQuoteMode + "Excel");
    }
  });

  it("only wraps integer cells, keeping headers, decimals and NULL unchanged", () => {
    expect(formatCsv(["123456789012", "b", "c", "d"], [["001234567890", -123456789012, "123456789012.0", null]], "necessaryExcel", "")).toBe('123456789012,b,c,d\n"=""001234567890""","=""-123456789012""",123456789012.0,');
    expect(formatCsv(["id"], [["1234567890123456789"]], "allExcel")).toBe('"id"\n"=""1234567890123456789"""');
    expect(formatCsv(["id"], [["1234567890123456789"]])).toBe('"id"\n"1234567890123456789"');
  });
});
