import { describe, expect, it } from "vitest";
import { frameBelongsToTarget, frameSourceCandidates } from "@/lib/debug/plDebugFrameSource";

/**
 * F7: call stack frame → dictionary object / whether it is the current target.
 *
 * A wrong mapping shows up as "clicking does nothing" or "points the source view at another object", so both checks are pinned case by case:
 * package members (two-part name → package body), standalone subprograms (bare name → PROCEDURE/FUNCTION fallback), three-part names (owner +
 * package + subprogram), anonymous block frames (no loadable object), and the four combinations of "same object".
 */

const PROCEDURE_TARGET = { objectType: "PROCEDURE", objectName: "P_DEMO", packageName: null };

describe("frameSourceCandidates", () => {
  it("tries a bare routine name as a standalone routine first, then as a package body", () => {
    // A bare name can be either a standalone subprogram or a package initialization section (package names have no dot); try both.
    expect(frameSourceCandidates({ program: "P_DEMO" }, "APP")).toEqual([
      { owner: "APP", name: "P_DEMO", objectType: "PROCEDURE" },
      { owner: "APP", name: "P_DEMO", objectType: "PACKAGE_BODY" },
    ]);
  });

  it("prefers the package body for a two-part name, then an owner-qualified routine", () => {
    // `PKG.SUB` and `OWNER.SUB` look identical in the backfilled text, so the order is the answer: package body first, then owner-qualified.
    expect(frameSourceCandidates({ program: "PKG.SUB" }, "APP")).toEqual([
      { owner: "APP", name: "PKG", objectType: "PACKAGE_BODY" },
      { owner: "PKG", name: "SUB", objectType: "PROCEDURE" },
    ]);
  });

  it("reads a three-part name as owner + package + member", () => {
    expect(frameSourceCandidates({ program: "SCOTT.PKG.SUB" }, "APP")).toEqual([
      { owner: "SCOTT", name: "PKG", objectType: "PACKAGE_BODY" },
      { owner: "SCOTT", name: "SUB", objectType: "PROCEDURE" },
    ]);
  });

  it("uses the frame's programOwner when the agent reported one", () => {
    expect(frameSourceCandidates({ program: "PKG.SUB", programOwner: "DBX_DEBUG" }, "APP")[0]).toMatchObject({ owner: "DBX_DEBUG" });
    expect(frameSourceCandidates({ program: "P_DEMO", programOwner: "DBX_DEBUG" }, "APP")[0]).toMatchObject({ owner: "DBX_DEBUG" });
  });

  it("offers nothing for a frame that names no object", () => {
    // Oracle puts the source line in `source` (so `program` is empty), and anonymous block frames may have no program name either.
    expect(frameSourceCandidates({ program: "", source: "  V_COUNT NUMBER := 0;" }, "APP")).toEqual([]);
    expect(frameSourceCandidates({ program: "ANONYMOUS BLOCK" }, "APP")).toEqual([]);
    expect(frameSourceCandidates({}, "APP")).toEqual([]);
    expect(frameSourceCandidates(null, "APP")).toEqual([]);
  });
});

describe("frameBelongsToTarget", () => {
  it("matches the target's own routine by name, with or without a package prefix", () => {
    expect(frameBelongsToTarget({ program: "P_DEMO" }, PROCEDURE_TARGET)).toBe(true);
    expect(frameBelongsToTarget({ program: "S.P_DEMO" }, PROCEDURE_TARGET)).toBe(true);
    expect(frameBelongsToTarget({ program: "p_demo" }, PROCEDURE_TARGET)).toBe(true);
    expect(frameBelongsToTarget({ program: "PKG.P_DEMO" }, PROCEDURE_TARGET)).toBe(true);
  });

  it("reports a different object as not the target", () => {
    expect(frameBelongsToTarget({ program: "OTHER" }, PROCEDURE_TARGET)).toBe(false);
    expect(frameBelongsToTarget({ program: "PKG.OTHER" }, PROCEDURE_TARGET)).toBe(false);
    // When a frame has no program name (Oracle puts the source line in source) it can't be identified as the target, so there's no "other object" to view.
    expect(frameBelongsToTarget({ program: "" }, PROCEDURE_TARGET)).toBe(false);
  });

  it("matches a package member target through its routine name", () => {
    const target = { objectType: "PROCEDURE", objectName: "SUB_A", packageName: "PKG" };
    expect(frameBelongsToTarget({ program: "PKG.SUB_A" }, target)).toBe(true);
    expect(frameBelongsToTarget({ program: "SUB_A" }, target)).toBe(true);
    expect(frameBelongsToTarget({ program: "PKG.SUB_B" }, target)).toBe(false);
  });

  it("treats only the unnamed frame as the anonymous block target itself", () => {
    // An anonymous block has no name: its own frame has no program name; a subprogram frame stepped into is "another object",
    // which is exactly what "view this frame's source" is meant to cover.
    const target = { objectType: "ANONYMOUS", objectName: null, packageName: null };
    expect(frameBelongsToTarget({ program: "" }, target)).toBe(true);
    expect(frameBelongsToTarget({ program: "DBX_DEBUG.P_DEMO" }, target)).toBe(false);
  });

  it("has no target to belong to without a session", () => {
    expect(frameBelongsToTarget({ program: "P_DEMO" }, null)).toBe(false);
    expect(frameBelongsToTarget({ program: "P_DEMO" }, { objectType: "PROCEDURE", objectName: "  ", packageName: null })).toBe(false);
  });
});
