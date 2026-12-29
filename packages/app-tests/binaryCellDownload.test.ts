import assert from "node:assert/strict";
import { test } from "vitest";

import {
  BinaryCellImportTooLargeError,
  binaryCellDisplayText,
  binaryCellClipboardText,
  binaryCellDownloadFileName,
  binaryCellDownloadPayload,
  binaryCellTextPreview,
  canDownloadBinaryCellValue,
  formatBinaryCellByteSize,
  formatBinaryColumnValue,
  isBinaryCellColumnType,
  isBinaryFormattableColumnType,
  binaryCellUtf8Text,
  isBlobCellColumnType,
  isBlobTextPreviewDatabase,
  isByteaCellColumnType,
  isBinaryCellTextEditable,
  isBinaryCellTextPreviewColumn,
  MAX_BINARY_CELL_IMPORT_BYTES,
  parseBinaryCellBytes,
  parseBinaryCellHexValue,
  retainBinaryCellDownloadMenuForHover,
} from "../../apps/desktop/src/lib/dataGrid/binaryCellDownload.ts";

test("parseBinaryCellHexValue accepts 0x and \\x prefixed hex values", () => {
  assert.deepEqual(Array.from(parseBinaryCellHexValue("0X48656c6c6f") ?? []), [72, 101, 108, 108, 111]);
  assert.deepEqual(Array.from(parseBinaryCellHexValue("\\x00 ff") ?? []), [0, 255]);
  assert.deepEqual(Array.from(parseBinaryCellHexValue("0x") ?? []), []);
});

test("parseBinaryCellHexValue rejects non-hex and odd-length payloads", () => {
  assert.equal(parseBinaryCellHexValue("hello"), null);
  assert.equal(parseBinaryCellHexValue("0x123"), null);
  assert.equal(parseBinaryCellHexValue(null), null);
});

test("parseBinaryCellBytes accepts common driver binary shapes", () => {
  assert.deepEqual(Array.from(parseBinaryCellBytes("89504e47", "BLOB") ?? []), [137, 80, 78, 71]);
  assert.deepEqual(Array.from(parseBinaryCellBytes("0x534e2d4130303031", "VARBINARY(8)") ?? []), [83, 78, 45, 65, 48, 48, 48, 49]);
  assert.deepEqual(Array.from(parseBinaryCellBytes("0x3135303031300000", "BINARY(8)") ?? []), [49, 53, 48, 48, 49, 48, 0, 0]);
  assert.deepEqual(Array.from(parseBinaryCellBytes("\\x89\\x50\\x4e\\x47") ?? []), [137, 80, 78, 71]);
  assert.deepEqual(Array.from(parseBinaryCellBytes([0, 1, 171, 255]) ?? []), [0, 1, 171, 255]);
  assert.deepEqual(Array.from(parseBinaryCellBytes({ type: "Buffer", data: [222, 173, 190, 239] }) ?? []), [222, 173, 190, 239]);
});

test("TDengine BINARY text is not treated as unprefixed hex", () => {
  for (const value of ["66", "67", "81", "97"]) {
    assert.equal(parseBinaryCellBytes(value, "BINARY(16)", "tdengine"), null);
    assert.equal(binaryCellDisplayText(value, "BINARY(16)", undefined, "tdengine"), null);
    assert.equal(canDownloadBinaryCellValue(value, "BINARY(16)", "tdengine"), false);
  }
  assert.deepEqual(Array.from(parseBinaryCellBytes("0x3636", "BINARY(16)", "tdengine") ?? []), [54, 54]);
  assert.equal(binaryCellDisplayText("0x3636", "BINARY(16)", undefined, "tdengine"), "66");
});

test("binary cell download detects common blob and bytea column types", () => {
  assert.equal(isBinaryCellColumnType("BLOB"), true);
  assert.equal(isBinaryCellColumnType("RAW(2000)"), true);
  assert.equal(isBinaryCellColumnType("long raw"), true);
  assert.equal(isBinaryCellColumnType("bytea"), true);
  assert.equal(isBinaryCellColumnType("varchar"), false);
  assert.equal(isBlobCellColumnType("longblob"), true);
  assert.equal(isBlobCellColumnType("varbinary(255)"), false);
  assert.equal(isBlobCellColumnType("bytea"), false);
  assert.equal(isByteaCellColumnType("bytea"), true);
  assert.equal(isByteaCellColumnType("BYTEA"), true);
  assert.equal(isByteaCellColumnType("pg_catalog.bytea"), true);
  assert.equal(isByteaCellColumnType("public.bytea"), true);
  assert.equal(isByteaCellColumnType("bytea[]"), false);
  assert.equal(isByteaCellColumnType("_bytea"), false);
  assert.equal(isByteaCellColumnType("blob"), false);
});

test("binary cell download menu closes when hover moves to another cell", () => {
  const openCell = { rowIndex: 2, col: 4 };

  assert.equal(retainBinaryCellDownloadMenuForHover(openCell, { rowIndex: 3, col: 4 }), null);
  assert.equal(retainBinaryCellDownloadMenuForHover(openCell, { rowIndex: 2, col: 5 }), null);
  assert.equal(retainBinaryCellDownloadMenuForHover(openCell, { rowIndex: 2, col: 4 }), openCell);
});

test("canDownloadBinaryCellValue allows displayed binary hex strings", () => {
  assert.equal(canDownloadBinaryCellValue("0x89504e47", "BLOB"), true);
  assert.equal(canDownloadBinaryCellValue("0x89504e47"), true);
  assert.equal(canDownloadBinaryCellValue("89504e47", "BLOB"), true);
  assert.equal(canDownloadBinaryCellValue("89504e47"), false);
});

test("binaryCellDisplayText previews printable binary strings without changing their raw bytes", () => {
  assert.equal(binaryCellDisplayText("0x534e2d4130303031", "VARBINARY(8)"), "SN-A0001");
  assert.equal(binaryCellDisplayText("0x534e2d4130303031", "VARBINARY(8)", undefined, "sqlite"), "SN-A0001");
  assert.equal(binaryCellDisplayText("0x3135303031300000", "BINARY(8)"), "150010");
  assert.equal(binaryCellDisplayText("0x0000", "BINARY(2)"), "");
  assert.equal(binaryCellDisplayText("0x68690a", "VARBINARY(3)"), "hi\n");
  assert.equal(binaryCellDisplayText("0x680069", "VARBINARY(3)"), "VARBINARY [3 bytes]");
  assert.equal(binaryCellDisplayText("0xdeadbeef", "VARBINARY(4)"), "VARBINARY [4 bytes]");
  assert.equal(binaryCellDisplayText("0x48656c6c6f", "LONGBLOB", undefined, "mysql"), "Hello");
  assert.equal(binaryCellDisplayText("0xe8a1a8e8bebee5bc8f", "LONGBLOB", undefined, "mysql"), "表达式");
  assert.equal(binaryCellDisplayText("0x89504e47", "BLOB"), "BLOB [4 bytes]");
  assert.equal(binaryCellDisplayText("0x680069", "LONGBLOB", undefined, "mysql"), "BLOB [3 bytes]");
  assert.equal(binaryCellDisplayText(`0x${"00".repeat(2048)}`, "VARBINARY(2048)"), "VARBINARY [2.0 KB]");
  assert.equal(binaryCellDisplayText("0xffd8ffe000104a46...", "VARBINARY"), "VARBINARY [...]");
  assert.equal(binaryCellDisplayText("0x89504e47...", "LONGBLOB"), "BLOB [...]");
  assert.equal(binaryCellDisplayText("0xffd8ffe000104a46...", "VARBINARY", 25_143), "VARBINARY [25 KB]");
  assert.equal(binaryCellDisplayText("0x89504e47"), null);
  assert.equal(binaryCellDisplayText("0x", "VARBINARY(0)"), "");
});

test("binaryCellUtf8Text only returns strict printable text", () => {
  assert.equal(binaryCellUtf8Text("0x2332303035383035", "LONGBLOB", "mysql"), "#2005805");
  assert.equal(binaryCellUtf8Text("0xfffe", "LONGBLOB", "mysql"), null);
  assert.equal(binaryCellUtf8Text("0x0061", "LONGBLOB", "mysql"), null);
  assert.equal(binaryCellUtf8Text("0x4869", "varchar", "mysql"), null);
});

// issue #9505: GaussDB (ZenithDriver) BLOBs already reach the frontend in binary canonical form `0x<hex>`;
// what was missing is an explicit, read-only text view in the cell detail. This helper is the generic binary presentation layer;
// it is not part of the MySQL BLOB auto text-preview gate and never enters the edit/commit path.
function previewText(value: unknown, encoding: "utf8" | "gbk", columnType?: string, databaseType?: Parameters<typeof binaryCellTextPreview>[3], incomplete?: boolean): string | null {
  const result = binaryCellTextPreview(value, encoding, columnType, databaseType, incomplete);
  return result.ok ? result.text : null;
}

test("binaryCellTextPreview decodes explicit binary cells to strict UTF-8 text", () => {
  assert.deepEqual(binaryCellTextPreview("0x48656c6c6f", "utf8", "BLOB"), { ok: true, text: "Hello", encoding: "utf8", byteLength: 5 });
  // First 14 bytes of the value from the issue repro: `[[headers = {}`.
  assert.deepEqual(binaryCellTextPreview("0x5b5b68656164657273203d207b7d", "utf8", "BLOB", "gaussdb"), { ok: true, text: "[[headers = {}", encoding: "utf8", byteLength: 14 });
  // Chinese UTF-8.
  assert.equal(previewText("0xe4b8ade69687", "utf8", "BLOB"), "中文");
  // Non-MySQL connections can view explicitly too: it is a user-triggered read-only presentation.
  assert.equal(previewText("0x48656c6c6f", "utf8", "BLOB"), "Hello");
  assert.equal(previewText("0x48656c6c6f", "utf8", "BYTEA", "postgres"), "Hello");
  assert.equal(previewText("0x48656c6c6f", "utf8", "RAW(2000)", "oracle"), "Hello");
  assert.equal(previewText("0x48656c6c6f", "utf8", "LONG RAW", "oracle"), "Hello");
  assert.equal(previewText("0x48656c6c6f", "utf8", "IMAGE", "sqlserver"), "Hello");
  // Entry visibility fully reuses isBinaryCellColumnType(); this change does not loosen that gate.
  for (const type of ["BLOB", "TINYBLOB", "MEDIUMBLOB", "LONGBLOB", "BINARY(8)", "VARBINARY(255)", "BYTEA", "RAW(2000)", "LONG RAW", "IMAGE", "bytes"]) {
    assert.equal(isBinaryCellColumnType(type), true, type);
    assert.equal(previewText("0x48656c6c6f", "utf8", type), "Hello", type);
  }
  // byte[] / Buffer binary cells are supported too.
  assert.equal(previewText([72, 105], "utf8", "VARBINARY(2)"), "Hi");
  assert.equal(previewText({ type: "Buffer", data: [72, 105] }, "utf8", "VARBINARY(2)"), "Hi");
  // Trailing NUL padding of fixed-length BINARY is trimmed, consistent with the grid preview.
  assert.equal(previewText("0x3135303031300000", "utf8", "BINARY(8)"), "150010");
  // Shares the same bytes primitive as "Download as UTF-8/GBK".
  assert.deepEqual(Array.from(parseBinaryCellBytes("0x48656c6c6f", "BLOB") ?? []), Array.from(binaryCellDownloadPayload("0x48656c6c6f", "binary", "BLOB").data as Uint8Array));
});

test("binaryCellTextPreview decodes GBK bytes when the user picks GBK", () => {
  assert.equal(previewText("0xd6d0cec4", "gbk", "BLOB"), "中文");
  assert.equal(previewText("0xd6d0cec4", "gbk", "BLOB", "gaussdb"), "中文");
  // UTF-8 stays the default: GBK bytes are never passed off as text via silent replacement characters.
  assert.deepEqual(binaryCellTextPreview("0xd6d0cec4", "utf8", "BLOB"), { ok: false, error: "undecodable" });
});

// Real binary (image headers, invalid sequences, control bytes, GBK private-use area) must fail explicitly, never silently replace characters.
test("binaryCellTextPreview refuses real binary instead of silently replacing characters", () => {
  assert.deepEqual(binaryCellTextPreview("0x89504e470d0a1a0a", "utf8", "BLOB"), { ok: false, error: "undecodable" });
  assert.deepEqual(binaryCellTextPreview("0xffd8ffe0", "utf8", "LONGBLOB"), { ok: false, error: "undecodable" });
  assert.deepEqual(binaryCellTextPreview("0xfffe", "utf8", "BLOB"), { ok: false, error: "undecodable" });
  assert.deepEqual(binaryCellTextPreview("0x0061", "utf8", "BLOB"), { ok: false, error: "undecodable" });
  assert.deepEqual(binaryCellTextPreview("0x89504e470d0a1a0a", "gbk", "BLOB"), { ok: false, error: "undecodable" });
  assert.deepEqual(binaryCellTextPreview("0xffff", "gbk", "BLOB"), { ok: false, error: "undecodable" });
  assert.deepEqual(binaryCellTextPreview("0x0102", "gbk", "BLOB"), { ok: false, error: "undecodable" });
});

test("binaryCellTextPreview stays out of non-binary and incomplete cells", () => {
  assert.deepEqual(binaryCellTextPreview("0x48656c6c6f", "utf8", "varchar(20)"), { ok: false, error: "notBinary" });
  assert.deepEqual(binaryCellTextPreview("0x48656c6c6f", "utf8"), { ok: false, error: "notBinary" });
  assert.deepEqual(binaryCellTextPreview("Hello", "utf8", "BLOB"), { ok: false, error: "notBinary" });
  assert.deepEqual(binaryCellTextPreview(null, "utf8", "BLOB"), { ok: false, error: "notBinary" });
  // When the large-value gate truncates `0x<hex>` itself to `0x...`, the prefix is not complete bytes.
  assert.deepEqual(binaryCellTextPreview("0xffd8ffe000104a46...", "utf8", "LONGBLOB"), { ok: false, error: "notBinary" });
  // Do not decode partial bytes when the backend value itself is incomplete.
  assert.deepEqual(binaryCellTextPreview("0x48656c6c6f", "utf8", "BLOB", undefined, true), { ok: false, error: "incomplete" });
  // TDengine BINARY bare hex is text, not bytes.
  assert.deepEqual(binaryCellTextPreview("66", "utf8", "BINARY(16)", "tdengine"), { ok: false, error: "notBinary" });
});

test("binaryCellTextPreview never mutates the canonical binary value", () => {
  const canonical = "0x48656c6c6f";
  assert.equal(previewText(canonical, "utf8", "BLOB"), "Hello");
  assert.equal(canonical, "0x48656c6c6f");
  const bytes = [0x48, 0x69];
  assert.equal(previewText(bytes, "utf8", "VARBINARY(2)"), "Hi");
  assert.deepEqual(bytes, [0x48, 0x69]);
  const ascii = "0x534e2d4130303031";
  assert.equal(previewText(ascii, "gbk", "VARBINARY(8)"), "SN-A0001");
  assert.equal(ascii, "0x534e2d4130303031");
});

// User report: Chinese written as GBK into MySQL varbinary (Navicat displays it using the connection charset).
// After strict UTF-8 decoding fails, only MySQL binary/varbinary fall back to strict GBK on the display/copy path;
// BLOB and the edit write-back path stay pure UTF-8 (same gate as coerceMysqlBlobTextValue).
test("MySQL varbinary text preview falls back to strict GBK after UTF-8", () => {
  // GBK encoding of the date string below (26 bytes; 33 bytes in UTF-8).
  const gbkHex = "0x32303236c4ea35d4c23232c8d520d0c7c6dacee52039a3ba3330";
  assert.equal(binaryCellDisplayText(gbkHex, "VARBINARY(255)", undefined, "mysql"), "2026年5月22日 星期五 9：30");
  assert.equal(binaryCellClipboardText(gbkHex, "VARBINARY(255)", "mysql"), "2026年5月22日 星期五 9：30");
  assert.equal(binaryCellDisplayText("0xd6d0cec4", "VARBINARY(255)", undefined, "mysql"), "中文");
  assert.equal(binaryCellClipboardText("0xd6d0cec4", "VARBINARY(128)", "mysql"), "中文");
  // UTF-8 first: when both encodings can represent it the result is the same.
  assert.equal(binaryCellDisplayText("0xe4b8ade69687", "VARBINARY(128)", undefined, "mysql"), "中文");

  // GBK fallback is limited to MySQL connections.
  assert.equal(binaryCellDisplayText("0xd6d0cec4", "VARBINARY(255)", undefined, "sqlserver"), "VARBINARY [4 bytes]");
  assert.equal(binaryCellDisplayText("0xd6d0cec4", "VARBINARY(255)", undefined, undefined), "VARBINARY [4 bytes]");

  // MySQL BLOB does not use the GBK fallback (keeps display and edit consistent with the edit path).
  assert.equal(binaryCellDisplayText("0xd6d0cec4", "LONGBLOB", undefined, "mysql"), "BLOB [4 bytes]");
  assert.equal(binaryCellUtf8Text("0xd6d0cec4", "LONGBLOB", "mysql"), null);

  // Invalid GBK sequences, and decodes landing in the Unicode private-use area (real text has no PUA), still fall back to the label / keep hex.
  assert.equal(binaryCellDisplayText("0xfffe", "VARBINARY(2)", undefined, "mysql"), "VARBINARY [2 bytes]");
  assert.equal(binaryCellDisplayText("0xffff", "VARBINARY(2)", undefined, "mysql"), "VARBINARY [2 bytes]");
  assert.equal(binaryCellClipboardText("0xffff", "VARBINARY(2)", "mysql"), null);
});

// issue #7471: text payloads in MySQL VARBINARY copy as the raw string; arbitrary binary stays lossless 0x/hex.
test("binaryCellClipboardText decodes textual MySQL varbinary and preserves arbitrary bytes", () => {
  // Case 1: ASCII VARBINARY (issue example abc → 0x616263).
  assert.equal(binaryCellClipboardText("0x616263", "VARBINARY(128)", "mysql"), "abc");
  // Case 2: numeric string.
  assert.equal(binaryCellClipboardText("0x31", "VARBINARY(128)", "mysql"), "1");
  assert.equal(binaryCellClipboardText("0x6b384a39784c326d51347650", "VARBINARY(128)", "mysql"), "k8J9xL2mQ4vP");
  // Case 3: longer ASCII tokens must be copied in full.
  assert.equal(binaryCellClipboardText("0x75736572393832335f746f6b656e5f586b38396d4e32714c307750347652", "VARBINARY(128)", "mysql"), "user9823_token_Xk89mN2qL0wP4vR");
  // Case 4: UTF-8 Chinese lossless round-trip.
  assert.equal(binaryCellClipboardText("0xe4b8ade69687", "VARBINARY(128)", "mysql"), "中文");
  // emoji (multi-byte UTF-8).
  assert.equal(binaryCellClipboardText("0xf09f9880", "VARBINARY(64)", "mysql"), "😀");
  // Empty string and allowed text line breaks.
  assert.equal(binaryCellClipboardText("0x", "VARBINARY(0)", "mysql"), "");
  assert.equal(binaryCellClipboardText("0x68690a", "VARBINARY(3)", "mysql"), "hi\n");

  // Case 5: undecodable arbitrary binary (with NUL / control characters / invalid sequences) stays null → copy keeps 0x/hex, never producing � or dropping bytes.
  // Exception 0xdeadbeef: it happens to form valid GBK sequences, so the GBK fallback copies the decoded text (matching the grid display).
  assert.equal(binaryCellClipboardText("0xdeadbeef", "VARBINARY(4)", "mysql"), "蕲撅");
  assert.equal(binaryCellClipboardText("0xfffe", "VARBINARY(2)", "mysql"), null);
  assert.equal(binaryCellClipboardText("0x0061", "VARBINARY(2)", "mysql"), null); // contains NUL
  assert.equal(binaryCellClipboardText("0x0102", "VARBINARY(2)", "mysql"), null); // control characters
  assert.equal(binaryCellClipboardText("0xefbbbf616263", "VARBINARY(6)", "mysql"), null); // decoding would swallow the BOM, so it can't re-encode byte-for-byte

  // Case 6: NULL keeps its behaviour (the helper only handles hex values in string form).
  assert.equal(binaryCellClipboardText(null, "VARBINARY(128)", "mysql"), null);

  // Case 7: non-target types / non-MySQL are never rewritten (regression guard).
  // MySQL BLOB follows (#12413): the grid shows a text preview for text BLOBs, so copy must match the display;
  // like the display/edit paths, BLOB only decodes strict UTF-8, with no GBK fallback.
  assert.equal(binaryCellClipboardText("0x616263", "BLOB", "mysql"), "abc");
  assert.equal(binaryCellClipboardText("0x616263", "LONGBLOB", "mysql"), "abc");
  assert.equal(binaryCellClipboardText("0xd6d0cec4", "LONGBLOB", "mysql"), null); // BLOB has no GBK fallback (matches display)
  // Oracle-family BLOBs share the gate with the inline display preview: text BLOBs display as text, and copy must
  // restore the same text; only strict UTF-8 is decoded (no GBK fallback), undecodable bytes stay hex,
  // and databases without a text preview (e.g. sqlite) and Oracle RAW are unaffected.
  assert.equal(binaryCellClipboardText("0x616263", "BLOB", "oracle"), "abc");
  assert.equal(binaryCellClipboardText("0x616263", "BLOB", "oceanbase-oracle"), "abc");
  assert.equal(binaryCellClipboardText("0xd6d0cec4", "BLOB", "oracle"), null);
  assert.equal(binaryCellClipboardText("0x00fffe", "BLOB", "oracle"), null);
  assert.equal(binaryCellClipboardText("0x616263", "BLOB", "sqlite"), null);
  assert.equal(binaryCellClipboardText("0x616263", "RAW", "oracle"), null);
  assert.equal(binaryCellClipboardText("0x616263", "BINARY(8)", "mysql"), null); // MySQL BINARY does not follow
  assert.equal(binaryCellClipboardText("0x616263", "VARBINARY(128)", "sqlserver"), null); // SQL Server varbinary unchanged
  // PostgreSQL bytea text copy (#11987): same gate as the display preview / edit write-back
  assert.equal(binaryCellClipboardText("0x616263", "bytea", "postgres"), "abc");
  assert.equal(binaryCellClipboardText("\\x616263", "bytea", "postgres"), "abc");
  assert.equal(binaryCellClipboardText("0x89504e47", "bytea", "postgres"), null);
  assert.equal(binaryCellClipboardText("0x616263", "bytea", "sqlite"), null);
  assert.equal(binaryCellClipboardText("0x616263", "BINARY(16)", "tdengine"), null); // non-MySQL BINARY unchanged
  assert.equal(binaryCellClipboardText("0x616263", "varchar", "mysql"), null); // non-binary column unchanged
  assert.equal(binaryCellClipboardText("abcd", "VARBINARY(4)", "mysql"), null); // plain text is not guessed to be bare hex
});

// Regression: SQLite/DuckDB and others also have `blob` columns; like the edit write-back path, text preview must only be enabled for mysql,
// otherwise the cell/detail shows text while the editor shows hex.
test("BLOB and BYTEA text preview stays limited to supported database connections", () => {
  assert.equal(isBlobTextPreviewDatabase("mysql"), true);
  assert.equal(isBlobTextPreviewDatabase("oracle"), true);
  assert.equal(isBlobTextPreviewDatabase("oceanbase-oracle"), true);
  assert.equal(isBlobTextPreviewDatabase("sqlite"), false);
  assert.equal(isBlobTextPreviewDatabase("duckdb"), false);
  assert.equal(isBlobTextPreviewDatabase(undefined), false);

  assert.equal(isBinaryCellTextEditable("blob", "mysql"), true);
  assert.equal(isBinaryCellTextEditable("blob", "oracle"), true);
  assert.equal(isBinaryCellTextEditable("bytea", "postgres"), true);
  assert.equal(isBinaryCellTextEditable("bytea", "sqlite"), false);
  assert.equal(isBinaryCellTextEditable("bytea[]", "postgres"), false);

  assert.equal(isBinaryCellTextPreviewColumn("bytea", "postgres"), true);
  assert.equal(isBinaryCellTextPreviewColumn("bytea", "sqlite"), false);

  assert.equal(binaryCellUtf8Text("0x2332303035383035", "LONGBLOB", "sqlite"), null);
  assert.equal(binaryCellUtf8Text("0x2332303035383035", "BLOB", "duckdb"), null);
  assert.equal(binaryCellUtf8Text("0x2332303035383035", "LONGBLOB", undefined), null);
  assert.equal(binaryCellDisplayText("0x2332303035383035", "LONGBLOB", undefined, "sqlite"), "BLOB [8 bytes]");
  assert.equal(binaryCellDisplayText("0x2332303035383035", "BLOB", undefined, "duckdb"), "BLOB [8 bytes]");
  assert.equal(binaryCellDisplayText("0x2332303035383035", "LONGBLOB", undefined), "BLOB [8 bytes]");
  assert.equal(binaryCellDisplayText("0x2332303035383035", "LONGBLOB", undefined, "mysql"), "#2005805");

  // BLOB text preview for Oracle and OceanBase-Oracle
  assert.equal(binaryCellUtf8Text("0x48656c6c6f", "BLOB", "oracle"), "Hello");
  assert.equal(binaryCellUtf8Text("0x48656c6c6f", "BLOB", "oceanbase-oracle"), "Hello");
  assert.equal(binaryCellDisplayText("0x48656c6c6f", "BLOB", undefined, "oracle"), "Hello");
  assert.equal(binaryCellDisplayText("0x48656c6c6f", "BLOB", undefined, "oceanbase-oracle"), "Hello");
  assert.equal(binaryCellDisplayText("0x89504e47", "BLOB", undefined, "oracle"), "BLOB [4 bytes]");

  // PostgreSQL BYTEA text preview (#11987)
  assert.equal(binaryCellUtf8Text("0x48656c6c6f", "bytea", "postgres"), "Hello");
  assert.equal(binaryCellUtf8Text("\\x48656c6c6f", "bytea", "postgres"), "Hello");
  assert.equal(binaryCellDisplayText("0x48656c6c6f", "bytea", undefined, "postgres"), "Hello");
  assert.equal(binaryCellDisplayText("\\x48656c6c6f", "bytea", undefined, "postgres"), "Hello");
  assert.equal(binaryCellDisplayText("0x89504e47", "bytea", undefined, "postgres"), "BYTEA [4 bytes]");
  assert.equal(binaryCellDisplayText("\\x89504e47", "bytea", undefined, "postgres"), "BYTEA [4 bytes]");
  assert.equal(binaryCellUtf8Text("0x48656c6c6f", "bytea", "sqlite"), null);
  assert.equal(binaryCellDisplayText("0x48656c6c6f", "bytea", undefined, "sqlite"), "BYTEA [5 bytes]");

  // binary/varbinary text preview is existing behaviour (e.g. TDengine BINARY text) and is not affected by the mysql gate.
  assert.equal(binaryCellDisplayText("0x534e2d4130303031", "VARBINARY(8)", undefined, "sqlite"), "SN-A0001");
});

test("binaryCellDownloadPayload builds raw and decoded payloads", () => {
  const binary = binaryCellDownloadPayload("0x4869", "binary");
  assert.equal(binary.mimeType, "application/octet-stream");
  assert.equal(binary.extension, "bin");
  assert.deepEqual(Array.from(binary.data as Uint8Array), [72, 105]);

  const text = binaryCellDownloadPayload("0x4869", "utf8");
  assert.equal(text.mimeType, "text/plain;charset=utf-8");
  assert.equal(text.extension, "txt");
  assert.equal(text.data, "Hi");

  const paddedBinary = binaryCellDownloadPayload("0x3135303031300000", "binary", "BINARY(8)");
  assert.deepEqual(Array.from(paddedBinary.data as Uint8Array), [49, 53, 48, 48, 49, 48, 0, 0]);

  const emptyBinary = binaryCellDownloadPayload("0x", "binary", "VARBINARY(0)");
  assert.deepEqual(Array.from(emptyBinary.data as Uint8Array), []);
});

test("binaryCellDownloadPayload decodes GBK text bytes", () => {
  const payload = binaryCellDownloadPayload("0xd6d0cec4", "gbk");
  assert.equal(payload.data, "中文");
});

test("binaryCellDownloadFileName sanitizes column names", () => {
  assert.equal(binaryCellDownloadFileName({ column: "avatar/blob", rowNumber: 7, mode: "gbk", extension: "txt" }), "avatar-blob-row-7-gbk.txt");
});

test("MAX_BINARY_CELL_IMPORT_BYTES is a sane upper bound for single-cell imports", () => {
  // 16 MB: conservative cap for importing a single BLOB cell, avoiding OOM from a full readFile plus a resident 2× hex copy.
  assert.equal(MAX_BINARY_CELL_IMPORT_BYTES, 16 * 1024 * 1024);
});

test("BinaryCellImportTooLargeError carries code and byte/limit for toast formatting", () => {
  const err = new BinaryCellImportTooLargeError(20 * 1024 * 1024, MAX_BINARY_CELL_IMPORT_BYTES);
  assert.equal(err.code, "binary-import-too-large");
  assert.equal(err.bytes, 20 * 1024 * 1024);
  assert.equal(err.limit, MAX_BINARY_CELL_IMPORT_BYTES);
  assert.ok(err instanceof Error);
});

test("formatBinaryCellByteSize formats human-readable sizes for the import toast", () => {
  assert.equal(formatBinaryCellByteSize(512), "512 bytes");
  assert.equal(formatBinaryCellByteSize(2048), "2.0 KB");
  // At >= 10 MB, show whole MB (matches the existing binaryCellDisplayText format).
  assert.equal(formatBinaryCellByteSize(20 * 1024 * 1024), "20 MB");
});

test("isBinaryFormattableColumnType recognizes BINARY/VARBINARY and Oracle RAW columns", () => {
  for (const type of ["BINARY(16)", "binary", "VARBINARY(16)", "varbinary(255)", "RAW(16)", "raw(16)", "RAW( 16 )", "RAW", "raw", "RAW(32)", "RAW(2000)"]) {
    assert.equal(isBinaryFormattableColumnType(type), true, type);
  }
  for (const type of ["", undefined, "LONG RAW", "BLOB", "BYTEA", "VARCHAR2(32)", "BINARY_FLOAT", "BINARY_DOUBLE", "RAW_TEXT", "RAW(16)[]", "NUMBER"]) {
    assert.equal(isBinaryFormattableColumnType(type), false, String(type));
  }
});

test("formatBinaryColumnValue converts 16-byte Oracle RAW hex values to UUID and preserves non-16-byte values", () => {
  assert.equal(formatBinaryColumnValue("0x2aa8e2903ab140c7b5889ced0009e8c1", "binary-uuid"), "2aa8e290-3ab1-40c7-b588-9ced0009e8c1");
  assert.equal(formatBinaryColumnValue("0X2AA8E2903AB140C7B5889CED0009E8C1", "binary-uuid"), "2aa8e290-3ab1-40c7-b588-9ced0009e8c1");
  assert.equal(formatBinaryColumnValue("2AA8E2903AB140C7B5889CED0009E8C1", "binary-uuid"), "2aa8e290-3ab1-40c7-b588-9ced0009e8c1");
  assert.equal(formatBinaryColumnValue("2aa8e2903ab140c7b5889ced0009e8c1", "binary-uuid"), "2aa8e290-3ab1-40c7-b588-9ced0009e8c1");
  assert.equal(formatBinaryColumnValue("0x2aa8e2903ab140c7b5889ced0009e8c1", "binary-uuid-swapped"), "3ab140c7-e290-2aa8-b588-9ced0009e8c1");
  assert.equal(formatBinaryColumnValue("2AA8E2903AB140C7B5889CED0009E8C1", "binary-hex"), "0x2aa8e2903ab140c7b5889ced0009e8c1");
  assert.equal(formatBinaryColumnValue("0x48656c6c6f", "binary-text"), "Hello");
  // Non-16-byte binary values stay hex instead of turning into invalid UUIDs.
  assert.equal(formatBinaryColumnValue("0x1234", "binary-uuid"), "0x1234");
  assert.equal(formatBinaryColumnValue(`0x${"ab".repeat(20)}`, "binary-uuid"), `0x${"ab".repeat(20)}`);
  assert.equal(formatBinaryColumnValue("0x", "binary-uuid"), "0x");
  // Null, truncated, odd-length, or non-hex inputs return undefined so callers keep their original display.
  assert.equal(formatBinaryColumnValue(null, "binary-uuid"), undefined);
  assert.equal(formatBinaryColumnValue("0x2aa8e2903ab140c7b5889ced0009e8c1...", "binary-uuid"), undefined);
  assert.equal(formatBinaryColumnValue("0x123", "binary-uuid"), undefined);
  assert.equal(formatBinaryColumnValue("not-hex", "binary-uuid"), undefined);
});
