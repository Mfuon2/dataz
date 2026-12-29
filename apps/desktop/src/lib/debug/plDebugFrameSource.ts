import type { PlDebugFrame } from "@/lib/backend/pl-debug-tauri";
import type { ObjectSourceKind } from "@/types/database";

/**
 * Cross-object step-in: maps a call-stack frame to the object whose source it belongs to.
 *
 * This is a pure mapping with no network access: `StackTracePanel` fetches sources in
 * `frameSourceCandidates` order and uses `frameBelongsToTarget` to decide whether to offer
 * "View frame source"; `PlDebugSourceEditor` only renders the result. Both checks are tested on
 * their own — getting either wrong shows up as "clicking does nothing" or "breakpoint set on the wrong object".
 */

/** Minimal shape of the debug target (compatible with `PlDebugSessionTarget`). */
export interface PlDebugFrameTarget {
  /** PROCEDURE | FUNCTION | ANONYMOUS */
  objectType: string;
  objectName: string | null;
  packageName: string | null;
}

/** A dictionary object that may hold the frame's line numbers. */
export interface PlDebugFrameSourceCandidate {
  /** Object owner (schema). */
  owner: string;
  /** Object name: the package name for a package member (lines are package body lines), the routine name for a standalone routine. */
  name: string;
  /**
   * PROCEDURE means "standalone routine, PROCEDURE vs FUNCTION unknown; let the source fallback try both";
   * PACKAGE_BODY means the line numbers are in the package body.
   */
  objectType: ObjectSourceKind;
}

/**
 * Dictionary objects a frame may belong to, in the order to try.
 *
 * There are three name shapes, coming from identifiers the agent parses out of PRINT_BACKTRACE
 * (`plDebugIsProgramName` guarantees they contain only identifier characters and dots):
 *   - `SUB`: a standalone routine, or possibly a package's initialization section (package name
 *     without a dot). Try both: first as a standalone routine (the PROCEDURE→FUNCTION fallback
 *     lives in the source loader), then as a package body.
 *   - `PKG.SUB` or `OWNER.SUB`: two-part names are **ambiguous** — Oracle prints package members
 *     as `package.routine`, and standalone routines possibly as `owner.routine`. So try the package
 *     member first (the body of `PKG`), then the owner-qualified standalone routine.
 *   - `OWNER.PKG.SUB`: three parts, which can only mean owner + package + routine (a package member).
 *
 * Returns an empty array when the frame names no object (`program` is empty, or contains spaces
 * such as `ANONYMOUS BLOCK`); the caller then says "this frame has no object with loadable source"
 * instead of showing a blank view.
 */
export function frameSourceCandidates(frame: PlDebugFrame | null | undefined, fallbackOwner: string): PlDebugFrameSourceCandidate[] {
  const program = (frame?.program ?? "").trim();
  if (!program || !/^[A-Za-z_][\w$#]*(?:\.[A-Za-z_][\w$#]*)*$/.test(program)) return [];
  const parts = program.split(".");
  const owner = (frame?.programOwner ?? "").trim() || fallbackOwner;
  if (parts.length === 1) {
    return [
      { owner, name: parts[0], objectType: "PROCEDURE" },
      { owner, name: parts[0], objectType: "PACKAGE_BODY" },
    ];
  }
  if (parts.length === 2) {
    return [
      // Package member: `program` = package.routine; lines are package body lines.
      { owner, name: parts[0], objectType: "PACKAGE_BODY" },
      // Or: an owner-qualified standalone routine.
      { owner: parts[0], name: parts[1], objectType: "PROCEDURE" },
    ];
  }
  return [
    { owner: parts[0], name: parts[1], objectType: "PACKAGE_BODY" },
    { owner: parts[0], name: parts[2], objectType: "PROCEDURE" },
  ];
}

/**
 * Whether a frame's program name is the **current debug target** itself.
 *
 * Uses the same rule as `PlDebugSourceEditor` when deciding whether the current-line highlight
 * belongs to its view (target names are equal, or `PKG.SUB` ends with `.SUB`). Anonymous block
 * targets have no name: only frames **without** a program name count as the target, so routine
 * frames stepped into from an anonymous block are treated as "another object" whose source can be
 * viewed — which is the point of this feature.
 */
export function frameBelongsToTarget(frame: PlDebugFrame | null | undefined, target: PlDebugFrameTarget | null | undefined): boolean {
  if (!target) return false;
  const program = (frame?.program ?? "").trim().toUpperCase();
  if (target.objectType.toUpperCase() === "ANONYMOUS") return program === "";
  if (program === "") return false;
  const objectName = (target.objectName ?? "").trim().toUpperCase();
  if (objectName === "") return false;
  return program === objectName || program.endsWith(`.${objectName}`);
}
