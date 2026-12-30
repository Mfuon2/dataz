import type { ObjectSourceKind } from "@/types/database";
import { stripPlSqlComments } from "@/lib/debug/plDebugAnonymousBlock";

/**
 * Line-number resolution for routine entry breakpoints.
 *
 * DBMS_DEBUG breakpoints only accept "program + line". A routine has two candidate entry points:
 *   1. **The routine header line** (`PROCEDURE NAME(...) IS` / `FUNCTION NAME RETURN ... IS`) —
 *      the `entrypointname` arm of DBMS_DEBUG.PROGRAM_INFO treats it as the entry point, but
 *      whether the header line accepts a breakpoint on a real server is still being probed
 *      (don't treat it as settled until the result is in);
 *   2. **The first executable statement of the routine body** (first non-blank, non-comment line
 *      after `BEGIN`) — the fallback when the server rejects the header line.
 * This module returns both; callers **try the header line first, then the fallback**, and report
 * the final failure to the user verbatim.
 *
 * Parsing is plain-text and deliberately conservative: better to return null and let the caller
 * report an error than to guess a line and put the breakpoint on the wrong line (a misplaced
 * breakpoint shows up as "the program doesn't stop where expected", which is far harder to debug
 * than an explicit failure).
 *
 * **Open real-server probe**: whether the header line accepts a breakpoint (`entrypointname` arm)
 * is being verified. Until then callers always "try the header line, then the candidate line".
 * Once settled, the only thing to change is **where the entry line comes from**: if the header
 * line works, drop the caller's fallback (the attempt order in this module and in
 * `ObjectBrowser.setRoutineEntryBreakpoint`); the parsing rules stay as they are.
 */

/** Result of one entry resolution; `candidateLine` is null when the routine body has no separate statement line. */
export interface OracleRoutineEntryLines {
  /** 1-based line number of the routine header. */
  headLine: number;
  /** 1-based line number of the first non-blank, non-comment line after the body's `BEGIN`; null if none. */
  candidateLine: number | null;
}

/** Routine header: allows a `CREATE [OR REPLACE]` / `EDITIONABLE` prefix; the name may be double-quoted. */
const ROUTINE_HEADER = /^\s*(?:CREATE\s+(?:OR\s+REPLACE\s+)?)?(?:EDITIONABLE\s+|NONEDITIONABLE\s+)?(PROCEDURE|FUNCTION)\s+("?[A-Za-z_][A-Za-z0-9_$#]*"?)/i;

/** Strips surrounding double quotes from an identifier; quoted names are case-sensitive, and the caller decides how to compare. */
function unquoteIdentifier(raw: string): string {
  return raw.startsWith('"') && raw.endsWith('"') && raw.length > 1 ? raw.slice(1, -1) : raw;
}

/**
 * Finds the header line of `routineName` in the object source, plus the first executable candidate line after it.
 *
 * Returns null when the routine is not found (the caller reports an error, never silently); returns
 * `candidateLine: null` when the header is found but there is no separate statement line
 * (e.g. the whole routine is on one line).
 *
 * The source can be the ALL_SOURCE of a standalone procedure/function (`PROCEDURE NAME ...`) or a
 * package body (line numbers are then ALL_SOURCE line numbers, matching DBMS_DEBUG breakpoint lines).
 */
export function resolveRoutineEntryLine(source: string, routineName: string): OracleRoutineEntryLines | null {
  const wanted = unquoteIdentifier(routineName.trim());
  if (!wanted) return null;
  // Strip comments line by line (keeping the line count) so the resulting line numbers can be used for breakpoints directly.
  const codeLines = stripPlSqlComments(source).split(/\r?\n/);

  let headerIndex = -1;
  for (let index = 0; index < codeLines.length; index += 1) {
    const match = ROUTINE_HEADER.exec(codeLines[index]);
    if (!match) continue;
    if (unquoteIdentifier(match[2]).toUpperCase() === wanted.toUpperCase()) {
      headerIndex = index;
      break;
    }
  }
  if (headerIndex === -1) return null;

  return { headLine: headerIndex + 1, candidateLine: routineBodyCandidateLine(codeLines, headerIndex) };
}

/**
 * The first non-blank, non-comment line after the routine body's `BEGIN`.
 *
 * The hard part is **which** `BEGIN` belongs to the routine: the declaration section can declare
 * nested subprograms (`PROCEDURE INNER IS ... BEGIN ... END;`), and a package body holds sibling
 * routines. So the scan keeps a block stack:
 *   - a `PROCEDURE`/`FUNCTION` header → push a "subprogram not yet in its body" frame;
 *   - `BEGIN` → if the top frame has not entered its body, this `BEGIN` is that body (for the
 *     target frame, it is the one we want); otherwise push an anonymous block frame;
 *   - `END` (except `END IF`/`END LOOP`/`END CASE`) → pop.
 * This skips nested subprograms and nested anonymous blocks and lands on the target routine's own body.
 */
function routineBodyCandidateLine(codeLines: string[], headerIndex: number): number | null {
  type Frame = { kind: "routine" | "subprogram" | "block"; began: boolean };
  const stack: Frame[] = [{ kind: "routine", began: false }];
  let bodyIndex = -1;

  for (let index = headerIndex + 1; index < codeLines.length; index += 1) {
    const code = codeLines[index].trim();
    if (!code) continue;
    const upper = code.toUpperCase();
    if (/^(PROCEDURE|FUNCTION)\b/.test(upper)) {
      stack.push({ kind: "subprogram", began: false });
      continue;
    }
    if (/^BEGIN\b/.test(upper)) {
      const top = stack[stack.length - 1];
      if (top.began) {
        stack.push({ kind: "block", began: true });
        continue;
      }
      top.began = true;
      if (top.kind === "routine") {
        bodyIndex = index;
        break;
      }
      continue;
    }
    if (/^END\b/.test(upper)) {
      // `END IF` / `END LOOP` / `END CASE` end a statement, not a block.
      if (/^END\s+(IF|LOOP|CASE)\b/.test(upper)) continue;
      if (stack.length > 1) stack.pop();
    }
  }
  if (bodyIndex === -1) return null;

  for (let index = bodyIndex + 1; index < codeLines.length; index += 1) {
    const code = codeLines[index].trim();
    if (!code) continue;
    // This line is the body's own closing `END` (not a nested block's `END`: a nested block's opening
    // line must come before it and would already have been returned as the candidate) — the body has no statements, so there is no fallback line.
    if (/^END\b/.test(code.toUpperCase()) && !/^END\s+(IF|LOOP|CASE)\b/.test(code.toUpperCase())) return null;
    return index + 1;
  }
  return null;
}

/**
 * The dictionary object that holds a routine's line numbers: a standalone procedure/function maps to
 * itself, a package member to its package body (a member's runtime line numbers are package body
 * ALL_SOURCE line numbers, matching ODC's `getContentFromPL`).
 * Shares its source-lookup logic with `PlDebugSourceEditor` so the two don't drift apart.
 */
export function routineSourceObject(input: { objectName: string; objectType: string; packageName?: string | null }): { name: string; objectType: ObjectSourceKind } | null {
  if (input.packageName) return { name: input.packageName, objectType: "PACKAGE_BODY" };
  const kind = input.objectType.toUpperCase();
  if (kind !== "PROCEDURE" && kind !== "FUNCTION") return null;
  if (!input.objectName.trim()) return null;
  return { name: input.objectName, objectType: kind };
}

/**
 * Program name used by DBMS_DEBUG: `PKG.SUB` for a package member, the bare name for a standalone routine.
 * Same meaning as `targetProgramName` in `plDebugStore` (that one derives it from the session target, this one from the tree node).
 */
export function routineProgramName(input: { objectName: string; packageName?: string | null }): string {
  return input.packageName ? `${input.packageName}.${input.objectName}` : input.objectName;
}
