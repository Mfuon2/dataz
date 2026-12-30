import type { DatabaseType, QueryResult } from "@/types/database";
import * as api from "@/lib/backend/api";
import { escapeCsvField, type CsvQuoteMode, type CsvExportMode } from "@/lib/export/csvQuoteMode";
import { DEFAULT_CSV_NULL_LITERAL } from "@/lib/export/csvNullMode";
import type { SqlInsertDialect, SqlInsertMode } from "@/lib/export/sqlInsertMode";

export type ExportCellValue = string | number | boolean | null;

export function formatCsv(columns: string[], rows: ExportCellValue[][], mode: CsvExportMode = "all", nullLiteral: string = DEFAULT_CSV_NULL_LITERAL): string {
  const excel = mode === "allExcel" || mode === "necessaryExcel";
  const quoteMode: CsvQuoteMode = mode === "necessary" || mode === "necessaryExcel" ? "necessary" : "all";
  const header = columns.map((column) => escapeCsvField(column, quoteMode)).join(",");
  // Write NULL as a distinct literal and empty strings as empty fields, otherwise importers can't tell them apart
  // (empty strings would be turned back into NULL when written to NOT NULL DEFAULT '' columns).
  //
  // The literal is written unquoted: PostgreSQL's COPY ... FORMAT csv doesn't accept a quoted NULL (`"\N"` is an ordinary
  // string and errors on integer columns), and ClickHouse's CSV reader fails on `\N` inside quotes; only a bare `\N` is
  // the NULL they share with MySQL. The literal is quoted only when it contains the delimiter, quotes or newlines.
  const nullField = nullLiteral ? escapeCsvField(nullLiteral, "necessary") : "";
  const body = rows
    .map((row) =>
      row
        .map((cell) => {
          if (cell === null) return nullField;
          const text = String(cell);
          if (excel && text.length <= 255 && /^-?[0-9]{12,}$/.test(text)) return `"=""${text}"""`;
          return escapeCsvField(text, quoteMode);
        })
        .join(","),
    )
    .join("\n");
  return `${header}\n${body}`;
}

// Tab-separated values with a header row, mirroring Navicat's "Text File (*.txt)"
// export: fields are joined by a tab and NULL becomes the null literal. A field
// is wrapped in double quotes only when it contains a tab or a line break - the
// characters that would otherwise corrupt the TSV row/column shape. A field that
// merely contains a double quote is emitted verbatim: TSV is parsed by splitting
// on the tab alone (there is no quote state machine on paste-back), so quoting
// such a value would corrupt it (e.g. a value of `"abc"` must not become `"""abc"""`).
export function formatTsv(columns: string[], rows: ExportCellValue[][], nullLiteral: string = DEFAULT_CSV_NULL_LITERAL): string {
  const esc = (value: ExportCellValue) => {
    // Same as CSV: NULL as a literal, empty strings as empty fields, so export → import round-trips losslessly
    const text = value === null ? nullLiteral || "" : String(value);
    if (text.includes("\t") || text.includes("\n") || text.includes("\r")) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  };
  const header = columns.map(esc).join("\t");
  const body = rows.map((row) => row.map(esc).join("\t")).join("\n");
  return `${header}\n${body}`;
}

export interface FormatSqlInsertOptions {
  databaseType?: DatabaseType;
  identifierQuote?: string;
  schema?: string;
  tableName?: string;
  qualifiedTableName?: string;
  columns: string[];
  columnTypes?: Array<string | null | undefined>;
  /** Column EXTRA metadata aligned with `columns`, used to wrap identity columns in `SET IDENTITY_INSERT`. */
  columnExtras?: Array<string | null | undefined>;
  spatialColumns?: QueryResult["spatial_columns"];
  spatialValues?: QueryResult["spatial_values"];
  rows: ExportCellValue[][];
  insertMode?: SqlInsertMode;
  insertDialect?: SqlInsertDialect;
  excludeColumns?: string[];
}

export function formatSqlInsert({ insertMode = "batch", ...options }: FormatSqlInsertOptions): Promise<string> {
  return api.buildExportSqlInsert({
    ...options,
    batchSize: insertMode === "single" ? 1 : undefined,
  });
}
