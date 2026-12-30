import type { SqlSemanticToken } from "@/lib/sql/semantic/types";
import { tokenizeSqlSemantic, tokenIsIdentifier, unquoteSqlSemanticIdentifier } from "@/lib/sql/semantic/tokens";

/**
 * A subprogram header in Oracle package source.
 *
 * The same text may be a package spec (`PROCEDURE X(...);` declarations) or a package body
 * (`PROCEDURE X(...) IS ... END X;` implementations); `implemented` tells the two header shapes apart.
 */
export interface OraclePackageMemberEntry {
  /** Subprogram name without quotes, case as in the source. */
  name: string;
  /** Identifier as stored in the Oracle data dictionary. */
  databaseName: string;
  isFunction: boolean;
  /** Character offset of the `PROCEDURE` / `FUNCTION` keyword, usable directly for editor positioning. */
  offset: number;
  /** Character range of the subprogram name in the header, used to tell whether a click landed on this header. */
  nameStart: number;
  nameEnd: number;
  /** 1-based line number. */
  line: number;
  /** Parameter names (upper case, in declaration order); `[]` when there are none or the list is empty. */
  parameters: string[];
  databaseParameterNames: string[];
  /** Datatypes without parameter modes, defaults, or precision modifiers. */
  parameterTypes: string[];
  /** True when the header is followed by `IS`/`AS` (body implementation); false when followed by `;` (spec declaration). */
  implemented: boolean;
}

/** Identity of the member to locate. `signature` disambiguates overloads, using the parameter text from the data dictionary. */
export interface OraclePackageMemberQuery {
  name: string;
  kind?: "procedure" | "function";
  signature?: string;
  /** The name was quoted in the source: quoted identifiers are case-sensitive in Oracle, so don't fall back to case-insensitive matching. */
  nameQuoted?: boolean;
}

function unquoteIdentifierText(raw: string): string {
  const text = raw.trim();
  return text.length > 1 && text.startsWith('"') && text.endsWith('"') ? text.slice(1, -1).replaceAll('""', '"') : text;
}

function databaseIdentifier(token: SqlSemanticToken): string {
  const name = unquoteSqlSemanticIdentifier(token);
  return token.kind === "quoted_identifier" ? name : name.toUpperCase();
}

const PARAMETER_MODIFIERS = new Set(["in", "out", "nocopy"]);
const EXTERNAL_BODY_PREFIXES = new Set(["language c", "language java", "language javascript", "external name", "external library", "mle module"]);

function readParameter(tokens: SqlSemanticToken[], start: number, end: number): { name: string; type: string } | undefined {
  const name = tokens[start];
  if (!tokenIsIdentifier(name)) return undefined;
  let index = start + 1;
  while (index < end && (PARAMETER_MODIFIERS.has(tokens[index]!.normalized) || tokens[index]!.text === "/")) index += 1;
  const type: string[] = [];
  for (; index < end; index += 1) {
    const token = tokens[index]!;
    if (token.depth !== 1 || token.text === "(" || token.text === ")") continue;
    if (token.text === ":" || token.normalized === "default") break;
    type.push(token.kind === "quoted_identifier" ? token.text : token.text.toUpperCase());
  }
  return { name: databaseIdentifier(name), type: type.join(" ").replace(/ \. /g, ".") };
}

function readParameterList(tokens: SqlSemanticToken[], start: number) {
  const databaseParameterNames: string[] = [];
  const parameterTypes: string[] = [];
  let index = start;
  if (tokens[index]?.text === "(") {
    index += 1;
    let parameterStart = index;
    for (; index < tokens.length; index += 1) {
      const token = tokens[index]!;
      const closesList = token.depth === 0 && token.text === ")";
      if (!closesList && (token.depth !== 1 || token.text !== ",")) continue;
      if (parameterStart < index) {
        const parameter = readParameter(tokens, parameterStart, index);
        if (parameter) {
          databaseParameterNames.push(parameter.name);
          parameterTypes.push(parameter.type);
        }
      }
      parameterStart = index + 1;
      if (closesList) {
        index += 1;
        break;
      }
    }
  }
  return { parameters: databaseParameterNames.map((name) => name.toUpperCase()), databaseParameterNames, parameterTypes, index };
}

function readMemberShape(tokens: SqlSemanticToken[], start: number) {
  const { parameters, databaseParameterNames, parameterTypes, index: afterParameters } = readParameterList(tokens, start);
  let index = afterParameters;
  for (; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token.depth !== 0) continue;
    if (token.kind === "word" && (token.normalized === "is" || token.normalized === "as")) return { parameters, databaseParameterNames, parameterTypes, implemented: true, index };
    if (token.text === ";") break;
  }
  return { parameters, databaseParameterNames, parameterTypes, implemented: false, index };
}

/**
 * Most recent parse result. A large package body needs a full tokenize pass; measured on a real database (SCOTT.SALES_PKG,
 * 11459 lines / 849 KB) it takes about 180 ms, and the same source is parsed twice: once for the member outline sidebar
 * and once for cursor positioning on open. Both go through here, so the second time is a string comparison.
 *
 * One slot only: a source tab shows one object at a time, and more slots would just hold memory. The returned array is read-only;
 * callers get the same reference.
 */
let lastParsedPackage: { source: string; entries: readonly OraclePackageMemberEntry[] } | undefined;

/** All top-level subprogram headers in package spec/body source, in order of appearance. */
export function oraclePackageMemberEntries(source: string): readonly OraclePackageMemberEntry[] {
  if (lastParsedPackage?.source === source) return lastParsedPackage.entries;
  const tokens = tokenizeSqlSemantic(source, "oracle").filter((token) => token.kind !== "comment");
  const entries: OraclePackageMemberEntry[] = [];
  // Subprograms open a declarative scope before their first BEGIN. A nested
  // subprogram can end while its parent is still in that declarative scope.
  const scopes: ("declarations" | "block" | "case")[] = [];
  let line = 1;
  let lineEnd = source.indexOf("\n");
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token.kind !== "word" || token.depth !== 0) continue;
    const word = token.normalized;
    if (word === "begin") {
      if (scopes[scopes.length - 1] === "declarations") scopes.pop();
      scopes.push("block");
    } else if (word === "case") {
      scopes.push("case");
    } else if (word === "end") {
      const suffix = tokens[index + 1]?.normalized;
      // IF and LOOP always have named terminators. They do not own a BEGIN.
      if (suffix === "if" || suffix === "loop") {
        index += 1;
      } else if (scopes.length > 0) {
        scopes.pop();
        if (suffix === "case") index += 1;
      } else {
        break;
      }
    } else if (word === "procedure" || word === "function") {
      const name = tokens[index + 1];
      const next = tokens[index + 2];
      if (!next || !tokenIsIdentifier(name) || name.closed === false || tokens[index - 1]?.text === ".") continue;
      const isFunction = word === "function";
      if (next.text !== "(" && (isFunction ? next.normalized !== "return" : ![";", "is", "as"].includes(next.normalized))) continue;
      const { index: headerEnd, ...shape } = readMemberShape(tokens, index + 2);
      if (scopes.length === 0) {
        const offset = token.span.start;
        while (lineEnd !== -1 && lineEnd < offset) {
          line += 1;
          lineEnd = source.indexOf("\n", lineEnd + 1);
        }
        entries.push({ name: unquoteSqlSemanticIdentifier(name), databaseName: databaseIdentifier(name), isFunction, offset, nameStart: name.span.start, nameEnd: name.span.end, line, ...shape });
      }
      // External call specifications end at their semicolon and have no BEGIN.
      const bodyPrefix = `${tokens[headerEnd + 1]?.normalized} ${tokens[headerEnd + 2]?.normalized}`;
      if (shape.implemented && !EXTERNAL_BODY_PREFIXES.has(bodyPrefix)) scopes.push("declarations");
      index = headerEnd;
    }
  }
  lastParsedPackage = { source, entries };
  return entries;
}

/**
 * Parameter names from the data dictionary's parameter text (`VO IN PKG.T, IRET OUT VARCHAR2`).
 * Reuses the parameter list parser: wrapping it in parentheses gives the same shape.
 */
export function oracleRoutineSignatureParameters(signature: string): string[] {
  const text = signature.trim();
  if (!text) return [];
  return readSignature(text).parameters;
}

function readSignature(signature: string) {
  return readParameterList(
    tokenizeSqlSemantic(`(${signature})`, "oracle").filter((token) => token.kind !== "comment"),
    0,
  );
}

function matchingTypes(candidate: string[], wanted: string[], allowUnqualified: boolean): boolean {
  return candidate.every((type, index) => {
    const other = wanted[index]!;
    return !!type && !!other && (type === other || (allowUnqualified && (type.endsWith(`.${other}`) || other.endsWith(`.${type}`))));
  });
}

/** Prefer implementations and use datatypes to distinguish otherwise matching signatures. */
export function findOraclePackageMember(source: string, query: OraclePackageMemberQuery): OraclePackageMemberEntry | null {
  const wanted = unquoteIdentifierText(query.name);
  if (!wanted) return null;
  const all = oraclePackageMemberEntries(source).filter((entry) => !query.kind || entry.isFunction === (query.kind === "function"));
  const exactName = all.filter((entry) => entry.name === wanted);
  // Quoted identifiers are case-sensitive in Oracle: `"MyProc"` must not resolve to MYPROC, so skip the case-insensitive fallback.
  const named = exactName.length ? exactName : query.nameQuoted ? [] : all.filter((entry) => entry.name.toUpperCase() === wanted.toUpperCase());
  const signature = query.signature === undefined ? undefined : readSignature(query.signature);
  const candidates = signature ? named.filter((entry) => entry.parameters.length === signature.parameters.length && entry.parameters.every((name, index) => name === signature.parameters[index])) : named;
  if (!candidates.length) return null;
  const implemented = candidates.filter((entry) => entry.implemented);
  const pool = implemented.length ? implemented : candidates;
  if (pool.length === 1) return pool[0]!;
  if (!signature) return null;
  const exact = pool.filter((entry) => matchingTypes(entry.parameterTypes, signature.parameterTypes, false));
  if (exact.length) return exact.length === 1 ? exact[0]! : null;
  const unqualified = pool.filter((entry) => matchingTypes(entry.parameterTypes, signature.parameterTypes, true));
  return unqualified.length === 1 ? unqualified[0]! : null;
}

/**
 * The header whose subprogram name a click lands on, or null.
 *
 * Used for Ctrl+click: `PROCEDURE X(...)` in a package spec is a declaration, not a call, but clicking the name still means
 * "show me X"; it must not be looked up in the data dictionary as a standalone procedure of the same name.
 */
export function oraclePackageMemberHeaderAt(source: string, position: number): OraclePackageMemberEntry | null {
  return oraclePackageMemberEntries(source).find((entry) => position >= entry.nameStart && position <= entry.nameEnd) ?? null;
}
