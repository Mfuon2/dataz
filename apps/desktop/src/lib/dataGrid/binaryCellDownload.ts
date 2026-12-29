import type { CellValue } from "@/lib/dataGrid/cellValue";
import { isTauriRuntime } from "@/lib/backend/tauriRuntime";
import type { DatabaseType } from "@/types/database";
import { isUuidColumnType } from "@/lib/dataGrid/dataGridColumnType";

export type BinaryCellDownloadMode = "binary" | "utf8" | "gbk";

export interface BinaryCellPosition {
  rowIndex: number;
  col: number;
}

export interface BinaryCellDownloadPayload {
  data: Uint8Array | string;
  mimeType: string;
  extension: string;
}

export interface BinaryCellDownloadResult {
  kind: "saved" | "browser-download" | "cancelled";
  path?: string;
  fileName?: string;
}

export const BINARY_CELL_DOWNLOAD_MODES: BinaryCellDownloadMode[] = ["binary", "utf8", "gbk"];

/**
 * Maximum bytes imported from a file into a single BLOB/BYTEA cell.
 *
 * Why the limit: the import path reads the whole file with `@tauri-apps/plugin-fs` `readFile(path)`
 * into a `Uint8Array` returned over IPC, then `binaryCellBytesToHexValue` turns it into a
 * `0x<hex>` string (about twice the file size) held in memory as a dirty value until saved or discarded.
 * A BLOB of a few hundred MB can cause OOM or a freeze, so files are rejected by size before readFile + hex conversion.
 * 16 MB is plenty for a single cell; chunked streaming + backend parameter binding is a larger change, out of scope here.
 */
export const MAX_BINARY_CELL_IMPORT_BYTES = 16 * 1024 * 1024;

/**
 * Error thrown when a file exceeds {@link MAX_BINARY_CELL_IMPORT_BYTES}.
 * Callers check `code === "binary-import-too-large"` to pick a dedicated message;
 * other failures use the generic error message.
 */
export class BinaryCellImportTooLargeError extends Error {
  readonly code = "binary-import-too-large" as const;
  readonly bytes: number;
  readonly limit: number;
  constructor(bytes: number, limit: number) {
    super(`File is ${bytes} bytes, exceeds the ${limit}-byte import limit.`);
    this.name = "BinaryCellImportTooLargeError";
    this.bytes = bytes;
    this.limit = limit;
  }
}

export function binaryCellBytesToHexValue(bytes: Uint8Array): string {
  let hex = "0x";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

export const BINARY_COLUMN_FORMATS = ["binary-hex", "binary-text", "binary-uuid", "binary-uuid-swapped"] as const;
export type BinaryColumnFormat = (typeof BINARY_COLUMN_FORMATS)[number];

export function isBinaryColumnFormat(value: unknown): value is BinaryColumnFormat {
  return BINARY_COLUMN_FORMATS.some((format) => format === value);
}

export function isBinaryFormattableColumnType(columnType?: string | null): boolean {
  const type = (columnType ?? "").trim();
  return !!type && (BINARY_STRING_TYPE_RE.test(type) || ORACLE_RAW_TYPE_RE.test(type));
}

export function formatBinaryColumnValue(value: CellValue, format: BinaryColumnFormat): string | undefined {
  const bytes = parseBinaryCellBytes(value, "binary");
  if (!bytes) return undefined;
  const hex = binaryCellBytesToHexValue(bytes);
  if (format === "binary-hex") return hex;
  if (format === "binary-text") return printableUtf8Text(bytes) ?? hex;
  if (bytes.length !== 16) return hex;
  if (format === "binary-uuid") return decodeBinaryUuidText(hex, "uuid") ?? hex;
  // MySQL UUID_TO_BIN(uuid, 1) stores the time fields high, middle, low.
  const swapped = hex.slice(2);
  const standard = swapped.slice(8, 16) + swapped.slice(4, 8) + swapped.slice(0, 4) + swapped.slice(16);
  return decodeBinaryUuidText(`0x${standard}`, "uuid") ?? hex;
}

function openBinaryCellFileInBrowser(): Promise<Uint8Array | undefined> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.onchange = async () => {
      try {
        const file = input.files?.[0];
        if (!file) {
          resolve(undefined);
          return;
        }
        // Size gate: File.size is available before reading, so large files never reach the arrayBuffer + hex path.
        if (file.size > MAX_BINARY_CELL_IMPORT_BYTES) {
          reject(new BinaryCellImportTooLargeError(file.size, MAX_BINARY_CELL_IMPORT_BYTES));
          return;
        }
        resolve(new Uint8Array(await file.arrayBuffer()));
      } catch (error) {
        reject(error);
      }
    };
    input.click();
  });
}

export async function openBinaryCellFile(): Promise<Uint8Array | undefined> {
  if (!isTauriRuntime()) return openBinaryCellFileInBrowser();

  const [{ open }, { readFile, stat }] = await Promise.all([import("@tauri-apps/plugin-dialog"), import("@tauri-apps/plugin-fs")]);
  const selected = await open({ multiple: false });
  const path = Array.isArray(selected) ? selected[0] : selected;
  if (!path) return undefined;
  // Size gate: stat the file before readFile so large files are never read fully into memory.
  // If stat is unavailable (permissions, platform differences, etc.), don't block: keep the old readFile behaviour so the feature still works.
  try {
    const info = await stat(path);
    if (info.size > MAX_BINARY_CELL_IMPORT_BYTES) {
      throw new BinaryCellImportTooLargeError(info.size, MAX_BINARY_CELL_IMPORT_BYTES);
    }
  } catch (error) {
    if (error instanceof BinaryCellImportTooLargeError) throw error;
    console.warn("[binaryCellDownload] stat failed, skipping size gate:", error);
  }
  return readFile(path);
}

export function retainBinaryCellDownloadMenuForHover(openCell: BinaryCellPosition | null, hoveredCell: BinaryCellPosition): BinaryCellPosition | null {
  return openCell?.rowIndex === hoveredCell.rowIndex && openCell.col === hoveredCell.col ? openCell : null;
}

const HEX_VALUE_RE = /^(?:0[xX]|\\x)([0-9a-fA-F\s]*)$/;
const TRUNCATED_HEX_VALUE_RE = /^(?:0[xX]|\\x)[0-9a-fA-F\s]+\.\.\.$/;
const BARE_HEX_RE = /^[0-9a-fA-F\s]+$/;
const HEX_ESCAPE_RE = /^(?:\\x[0-9a-fA-F]{2}|\s)+$/;
const UUID_HEX_ASCII_RE = /^(?:0[xX])([0-9a-fA-F]{72})$/;
const UUID_HEX_RAW_RE = /^(?:0[xX])([0-9a-fA-F]{32})$/;
const UUID_CANONICAL_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BINARY_TYPE_RE = /^(?:blob|tinyblob|mediumblob|longblob|bytea|bytes|binary|varbinary|image|raw|long\s+raw)(?:\b|\()/i;
const ORACLE_RAW_TYPE_RE = /^raw(?:\s*\(\s*\d+\s*\))?$/i;
const MAX_INLINE_ORACLE_RAW_BYTES = 16;
const FIXED_BINARY_TYPE_RE = /^binary(?:\b|\()/i;
const BINARY_STRING_TYPE_RE = /^(?:binary|varbinary)(?:\b|\()/i;
const VARBINARY_TYPE_RE = /^varbinary(?:\b|\()/i;
const BLOB_TYPE_RE = /^(?:blob|tinyblob|mediumblob|longblob)(?:\b|\()/i;
const BYTEA_TYPE_RE = /^(?:[a-zA-Z0-9_]+\.)?bytea(?:\b|\()/i;
const MYSQL_FILE_IMPORT_TYPE_RE = /^(?:blob|tinyblob|mediumblob|longblob|binary|varbinary)(?:\b|\()/i;
const OPAQUE_AGG_STATE_TYPE_RE = /^agg_state\s*<\s*[^>\s][^>]*>$/i;

function copyBytesForBlob(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(bytes);
}

export function parseBinaryCellHexValue(value: CellValue): Uint8Array | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(HEX_VALUE_RE);
  if (!match) return null;

  return bytesFromHex(match[1]);
}

export function decodeBinaryUuidText(value: unknown, columnType?: string): string | null {
  if (!isUuidColumnType(columnType)) return null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();

  const matchAscii = trimmed.match(UUID_HEX_ASCII_RE);
  if (matchAscii) {
    const bytes = parseBinaryCellHexValue(trimmed);
    if (bytes && bytes.length === 36) {
      try {
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (UUID_CANONICAL_RE.test(decoded)) return decoded;
      } catch {
        // Not valid UTF-8
      }
    }
  }

  const matchRaw = trimmed.match(UUID_HEX_RAW_RE);
  if (matchRaw) {
    const hex = matchRaw[1].toLowerCase();
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  }

  return null;
}

function bytesFromHex(value: string): Uint8Array | null {
  const hex = value.replace(/\s+/g, "");
  if (hex.length === 0) return new Uint8Array();
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;

  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    const parsed = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(parsed)) return null;
    bytes[i] = parsed;
  }
  return bytes;
}

function bytesFromByteArray(value: unknown): Uint8Array | null {
  if (!Array.isArray(value)) return null;
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (!Number.isInteger(item) || item < 0 || item > 255) return null;
    bytes[i] = item;
  }
  return bytes;
}

function bytesFromBufferLikeObject(value: unknown): Uint8Array | null {
  if (!value || typeof value !== "object") return null;
  const data = (value as { data?: unknown }).data;
  return bytesFromByteArray(data);
}

export function parseBinaryCellBytes(value: unknown, columnType?: string, databaseType?: DatabaseType): Uint8Array | null {
  if (typeof value === "string") {
    const prefixed = parseBinaryCellHexValue(value);
    if (prefixed) return prefixed;

    const trimmed = value.trim();
    if (HEX_ESCAPE_RE.test(trimmed)) {
      return bytesFromHex(trimmed.replace(/\\x/gi, ""));
    }

    if (databaseType !== "tdengine" && isBinaryCellColumnType(columnType) && BARE_HEX_RE.test(trimmed)) {
      return bytesFromHex(trimmed);
    }
  }

  return bytesFromByteArray(value) ?? bytesFromBufferLikeObject(value);
}

export function isBinaryCellColumnType(columnType?: string): boolean {
  const type = (columnType ?? "").trim();
  return !!type && (BINARY_TYPE_RE.test(type) || OPAQUE_AGG_STATE_TYPE_RE.test(type));
}

export function isOpaqueAggregateStateColumnType(columnType?: string): boolean {
  return OPAQUE_AGG_STATE_TYPE_RE.test((columnType ?? "").trim());
}

export function hasUnsafeOpaqueAggregateStatePredicate(columnTypes: readonly (string | undefined)[], row: readonly CellValue[]): boolean {
  return columnTypes.some((columnType, index) => isOpaqueAggregateStateColumnType(columnType) && row[index] !== null);
}

export function mergeOpaqueReadonlyColumnIndexes(readonlyColumnIndexes: readonly number[] | undefined, columnTypes: readonly (string | undefined)[]): ReadonlySet<number> | undefined {
  const merged = new Set(readonlyColumnIndexes ?? []);
  columnTypes.forEach((columnType, index) => {
    if (isOpaqueAggregateStateColumnType(columnType)) merged.add(index);
  });
  return merged.size ? merged : undefined;
}

export function isBlobCellColumnType(columnType?: string): boolean {
  const type = (columnType ?? "").trim();
  return !!type && BLOB_TYPE_RE.test(type);
}

export function isByteaCellColumnType(columnType?: string): boolean {
  const type = (columnType ?? "").trim();
  return !!type && !type.endsWith("[]") && !type.startsWith("_") && BYTEA_TYPE_RE.test(type);
}

export function canImportBinaryCellFile(databaseType?: DatabaseType, columnType?: string): boolean {
  const type = (columnType ?? "").trim();
  if (databaseType === "postgres") return isByteaCellColumnType(type);
  if (databaseType === "mysql") return MYSQL_FILE_IMPORT_TYPE_RE.test(type);
  if (databaseType === "oracle" || databaseType === "oceanbase-oracle") return type.toUpperCase() === "BLOB";
  return false;
}

export function canDownloadBinaryCellValue(value: unknown, columnType?: string, databaseType?: DatabaseType): boolean {
  return !!parseBinaryCellBytes(value, columnType, databaseType);
}

export function binaryCellDisplayText(value: unknown, columnType?: string, originalBytes?: number, databaseType?: DatabaseType): string | null {
  if (typeof value === "string" && isBinaryCellColumnType(columnType) && TRUNCATED_HEX_VALUE_RE.test(value.trim())) {
    const size = originalBytes === undefined ? "..." : formatBinaryCellByteSize(originalBytes);
    return `${binaryCellDisplayLabel(columnType)} [${size}]`;
  }
  const uuidText = decodeBinaryUuidText(value, columnType);
  if (uuidText !== null) return uuidText;
  const bytes = parseBinaryCellBytes(value, columnType, databaseType);
  if (!bytes || !isBinaryCellColumnType(columnType)) return null;
  // SYS_GUID() is a complete 16-byte RAW value and fits as inline hex.
  if (databaseType === "oracle" && ORACLE_RAW_TYPE_RE.test(columnType?.trim() ?? "") && bytes.length > 0 && bytes.length <= MAX_INLINE_ORACLE_RAW_BYTES && (originalBytes === undefined || originalBytes === bytes.length)) {
    return binaryCellBytesToHexValue(bytes);
  }
  if (isBinaryCellTextPreviewColumn(columnType, databaseType)) {
    const text = binaryCellTextPreviewBytes(bytes, columnType, databaseType);
    if (text !== null) return text;
  }
  return `${binaryCellDisplayLabel(columnType)} [${formatBinaryCellByteSize(bytes.length)}]`;
}

export function binaryCellUtf8Text(value: unknown, columnType?: string, databaseType?: DatabaseType): string | null {
  if (!isBinaryCellColumnType(columnType) || !isBinaryCellTextPreviewColumn(columnType, databaseType)) return null;
  const bytes = parseBinaryCellBytes(value, columnType, databaseType);
  if (!bytes) return null;
  return binaryCellUtf8TextBytes(bytes, columnType);
}

/** Charsets available for "View as text" in the cell detail. */
export type BinaryCellTextEncoding = "utf8" | "gbk";

export const BINARY_CELL_TEXT_ENCODINGS: BinaryCellTextEncoding[] = ["utf8", "gbk"];

/**
 * Why an explicit text preview ("View as text") failed; callers show a different message for each:
 *
 * - `notBinary`: the value is not in binary canonical form (including truncated hex or a non-binary column type);
 * - `incomplete`: the large-value preview gate truncated the raw value, so the bytes are incomplete and decoding would show partial content as text;
 * - `undecodable`: the bytes are complete but strict decoding failed (invalid sequences, or control characters from binary data such as images/archives).
 */
export type BinaryCellTextPreviewError = "notBinary" | "incomplete" | "undecodable";

export type BinaryCellTextPreviewResult = { ok: true; text: string; encoding: BinaryCellTextEncoding; byteLength: number } | { ok: false; error: BinaryCellTextPreviewError };

/**
 * issue #9505: decode a binary canonical value (`0x<hex>`) into **read-only** text using the charset the user picked.
 *
 * Shares the bytes primitives with "Download as UTF-8/GBK" ({@link parseBinaryCellBytes} +
 * `binaryPreviewBytes`), but deliberately avoids the lenient `TextDecoder` of `binaryCellDownloadPayload`:
 * the preview must decode strictly (see {@link binaryCellUtf8TextBytes} / {@link printableGbkText}),
 * otherwise real binary such as image headers would pass as "normal text" via replacement characters.
 *
 * Unlike `binaryCellUtf8Text`, there is **no database allowlist**: automatic MySQL BLOB text preview is only enabled for mysql
 * connections (display and edit semantics must match), whereas this is an explicit user click in the cell detail and read-only presentation,
 * so any binary column recognised by `isBinaryCellColumnType()` (BLOB/TINYBLOB/MEDIUMBLOB/LONGBLOB,
 * BINARY/VARBINARY, BYTEA, BYTES, IMAGE, RAW/LONG RAW…) can be viewed, and it takes part in no write-back path beyond the decode gate.
 * Entry visibility reuses `isBinaryCellColumnType()` as is; this change does not relax that gate for unknown type names.
 *
 * The result is display-only: the raw `0x<hex>`, `detail.value` / `rawValue`, edit drafts and database bytes are untouched.
 */
export function binaryCellTextPreview(value: unknown, encoding: BinaryCellTextEncoding, columnType?: string, databaseType?: DatabaseType, incomplete?: boolean): BinaryCellTextPreviewResult {
  if (incomplete) return { ok: false, error: "incomplete" };
  if (!isBinaryCellColumnType(columnType)) return { ok: false, error: "notBinary" };
  // The large-value gate truncates `0x<hex>` itself to `0x...`; the parseable prefix is then not the full bytes, so it must not be decoded.
  if (typeof value === "string" && TRUNCATED_HEX_VALUE_RE.test(value.trim())) return { ok: false, error: "notBinary" };
  const bytes = parseBinaryCellBytes(value, columnType, databaseType);
  if (!bytes) return { ok: false, error: "notBinary" };
  const preview = binaryPreviewBytes(bytes, columnType);
  const text = encoding === "gbk" ? printableGbkText(preview) : printableUtf8Text(preview);
  if (text === null) return { ok: false, error: "undecodable" };
  return { ok: true, text, encoding, byteLength: bytes.length };
}

// When copying to the clipboard, restore a "textual" MySQL VARBINARY cell to its original string.
// The Dataz backend serialises the value as `0x<hex>` to preserve arbitrary bytes; the frontend copies the payload
// (e.g. a token) as text only if it decodes as strict UTF-8, has no control characters and re-encodes to identical bytes;
// if UTF-8 decoding fails it tries GBK with the same gate as the grid preview, so "cells shown as GBK text copy as
// their original string". Otherwise it returns null and the caller keeps lossless hex. Strictly limited to MySQL
// VARBINARY, to avoid changing existing semantics for MySQL BINARY/BLOB, SQL Server VARBINARY, PostgreSQL BYTEA,
// Oracle RAW, etc.
export function binaryCellClipboardText(value: unknown, columnType?: string, databaseType?: DatabaseType): string | null {
  const uuidText = decodeBinaryUuidText(value, columnType);
  if (uuidText !== null) return uuidText;
  // Supersedes the "strictly VARBINARY" scope in the comment above (#12413): the grid already shows a text preview for textual BLOBs
  // (MySQL and the Oracle family; expression results like AES_DECRYPT are often reported as BLOB),
  // and for PostgreSQL BYTEA (#11987); showing `secret` but copying hex contradicts the preview, so they share the same gate;
  // the strict round-trip check and hex fallback are unchanged, and MySQL BINARY, Oracle RAW, blob/bytea of non-preview databases keep their semantics.
  const editableBinary = isBinaryCellTextEditable(columnType, databaseType);
  // Blob columns follow the grid's inline text-preview gate: MySQL and the
  // Oracle family preview text-like blobs as text, and PostgreSQL previews
  // text-like bytea (#11987), so copying hex from such a cell contradicts what
  // the cell shows (#12413). MySQL VARBINARY keeps its #7471 contract; every
  // other column stays lossless hex.
  const decodableType = (databaseType === "mysql" && VARBINARY_TYPE_RE.test((columnType ?? "").trim())) || editableBinary;
  if (!decodableType) return null;
  // MySQL QueryResult's binary canonical form is `0x<hex>`; don't guess plain even-length
  // text (e.g. "abcd") to be hex bytes.
  const bytes = typeof value === "string" ? parseBinaryCellHexValue(value) : null;
  if (!bytes) return null;
  const text = binaryCellUtf8TextBytes(bytes, columnType);
  if (text !== null) {
    const encoded = new TextEncoder().encode(text);
    // Decodes as UTF-8 but can't re-encode byte-for-byte (e.g. a BOM the decoder drops): stay null,
    // unrelated to the GBK fallback; keep hex.
    return encoded.length === bytes.length && encoded.every((byte, index) => byte === bytes[index]) ? text : null;
  }
  // The BLOB and BYTEA families share the gate with the display/edit path: strict UTF-8 only, no GBK fallback.
  if (editableBinary) return null;
  return printableGbkText(binaryPreviewBytes(bytes, columnType));
}

export function isBlobTextPreviewDatabase(databaseType?: DatabaseType): boolean {
  return databaseType === "mysql" || databaseType === "oracle" || databaseType === "oceanbase-oracle";
}

export function isBinaryCellTextEditable(columnType?: string, databaseType?: DatabaseType): boolean {
  if (databaseType === "postgres" && isByteaCellColumnType(columnType)) return true;
  return isBlobCellColumnType(columnType) && isBlobTextPreviewDatabase(databaseType);
}

// Text preview for MySQL and Oracle (including OceanBase-Oracle) BLOB, and PostgreSQL BYTEA, must use the same gate as the edit write-back path (coerceBlobTextValue):
// SQLite/DuckDB/H2/Firebird etc. also expose `blob` columns; previewing them all as text would cause
// "shown as text but edited as hex" inconsistencies, so blob / bytea text preview is only enabled for supported connections.
// Text preview for binary/varbinary predates this feature (e.g. TDengine BINARY text) and stays enabled for all databases.
export function isBinaryCellTextPreviewColumn(columnType: string | undefined, databaseType: DatabaseType | undefined): boolean {
  if (isOpaqueAggregateStateColumnType(columnType)) return false;
  if (BINARY_STRING_TYPE_RE.test((columnType ?? "").trim())) return true;
  return isBinaryCellTextEditable(columnType, databaseType);
}

// Decode chain for display/copy: strict UTF-8 first, then strict GBK only for binary/varbinary on MySQL connections
// (legacy Chinese databases often write GBK into varbinary, and tools like Navicat show it using the connection charset);
// trying UTF-8 first keeps ASCII/UTF-8 data unaffected. Two places deliberately don't use it:
// 1) the edit write-back path (dataGridCellEditorText/coerceMysqlBlobTextValue) stays pure UTF-8:
//    saving re-encodes the text as UTF-8, so allowing GBK text there would silently flip the cell's byte encoding;
// 2) MySQL BLOB columns, whose text preview shares a gate with the edit path (see isBinaryCellTextPreviewColumn);
//    a GBK fallback would break that gate. The "show text, edit hex" asymmetry for varbinary is existing behaviour and unaffected.
function binaryCellTextPreviewBytes(bytes: Uint8Array, columnType?: string, databaseType?: DatabaseType): string | null {
  const utf8Text = binaryCellUtf8TextBytes(bytes, columnType);
  if (utf8Text !== null) return utf8Text;
  if (databaseType !== "mysql" || isBlobCellColumnType(columnType)) return null;
  return printableGbkText(binaryPreviewBytes(bytes, columnType));
}

function binaryCellUtf8TextBytes(bytes: Uint8Array, columnType?: string): string | null {
  return printableUtf8Text(binaryPreviewBytes(bytes, columnType));
}

function binaryPreviewBytes(bytes: Uint8Array, columnType?: string): Uint8Array {
  return FIXED_BINARY_TYPE_RE.test((columnType ?? "").trim()) ? trimTrailingNullBytes(bytes) : bytes;
}

function trimTrailingNullBytes(bytes: Uint8Array): Uint8Array {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  return bytes.subarray(0, end);
}

function printableUtf8Text(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  return printableText(text) ? text : null;
}

// Decode gate for the GBK fallback: fatal decoding rejects invalid sequences, the printable filter drops control characters, and we also reject
// the Unicode Private Use Area (real text has no PUA, while high GBK sequences from bytes like 0xFF often land there, a strong
// sign of random binary). TextEncoder only does UTF-8, so GBK has no encode side and can't do a round-trip check like the UTF-8
// branch; but fatal decoding is a bijection on valid sequences. Random binary can still happen to form valid
// GBK (e.g. 0xdeadbeef → two URO ideographs); display/copy then output the decoded text consistently with the grid preview,
// and the raw bytes are kept losslessly in the 0x<hex> value.
function printableGbkText(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder("gbk", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  if (!printableText(text)) return null;
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (codePoint >= 0xe000 && codePoint <= 0xf8ff) return null;
  }
  return text;
}

function printableText(text: string): boolean {
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    const allowedWhitespace = codePoint === 9 || codePoint === 10 || codePoint === 13;
    if (!allowedWhitespace && (codePoint <= 31 || (codePoint >= 127 && codePoint <= 159))) return false;
  }
  return true;
}

function binaryCellDisplayLabel(columnType?: string): string {
  if (isOpaqueAggregateStateColumnType(columnType)) return "AGG_STATE";
  const base = (columnType ?? "")
    .trim()
    .split(/[(:\s]/)[0]
    .toUpperCase();
  if (!base) return "BLOB";
  if (base.includes("BLOB")) return "BLOB";
  return base;
}

export function formatBinaryCellByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

export function binaryCellDownloadPayload(value: unknown, mode: BinaryCellDownloadMode, columnType?: string, databaseType?: DatabaseType): BinaryCellDownloadPayload {
  const bytes = parseBinaryCellBytes(value, columnType, databaseType);
  if (!bytes) {
    throw new Error("Cell value is not a downloadable binary value.");
  }

  if (mode === "binary") {
    return {
      data: bytes,
      mimeType: "application/octet-stream",
      extension: "bin",
    };
  }

  const decoder = new TextDecoder(mode === "gbk" ? "gbk" : "utf-8", { fatal: false });
  return {
    data: decoder.decode(bytes),
    mimeType: "text/plain;charset=utf-8",
    extension: "txt",
  };
}

export function binaryCellDownloadFileName(options: { column: string; rowNumber: number; mode: BinaryCellDownloadMode; extension: string }): string {
  const column = options.column
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "_")
    .slice(0, 48);
  const safeColumn = column || "cell";
  const suffix = options.mode === "binary" ? "" : `-${options.mode}`;
  return `${safeColumn}-row-${options.rowNumber}${suffix}.${options.extension}`;
}

export async function downloadBinaryCellPayload(payload: BinaryCellDownloadPayload, fileName: string): Promise<BinaryCellDownloadResult> {
  if (isTauriRuntime()) {
    const [{ save }, fs] = await Promise.all([import("@tauri-apps/plugin-dialog"), import("@tauri-apps/plugin-fs")]);
    const path = await save({
      defaultPath: fileName,
      filters: [{ name: payload.extension.toUpperCase(), extensions: [payload.extension] }],
    });
    if (!path) return { kind: "cancelled" };
    if (typeof payload.data === "string") {
      await fs.writeTextFile(path, payload.data);
    } else {
      await fs.writeFile(path, payload.data);
    }
    return { kind: "saved", path };
  }

  const blob = new Blob([typeof payload.data === "string" ? payload.data : copyBytesForBlob(payload.data)], {
    type: payload.mimeType,
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return { kind: "browser-download", fileName };
}
