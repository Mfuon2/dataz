import { describe, expect, it } from "vitest";
import { floatingPanelPlacement } from "@/lib/common/floatingPanelPlacement";

// Panel height uses ColorSpectrumPicker's estimate; gap defaults to 4, so fitting fully needs 244
const PANEL_HEIGHT = 240;

function placementAt(triggerTop: number, triggerBottom: number, boundaryTop = 0, boundaryBottom = 800): "top" | "bottom" {
  return floatingPanelPlacement({
    triggerTop,
    triggerBottom,
    panelHeight: PANEL_HEIGHT,
    boundaryTop,
    boundaryBottom,
  });
}

describe("floating panel placement", () => {
  it("pops downward when the space below fits the panel", () => {
    // 320 left below, more than 252 + 4
    expect(placementAt(100, 124)).toBe("bottom");
  });

  it("keeps popping downward when the space below exactly equals panel plus gap", () => {
    // Exactly 244 = 240 + 4 below; the boundary value should go down
    expect(placementAt(544, 568, 0, 812)).toBe("bottom");
  });

  it("flips upward when below is too tight but above fits", () => {
    // 216 below isn't enough, 560 above is
    expect(placementAt(560, 584)).toBe("top");
  });

  it("flips upward when the space above exactly equals panel plus gap", () => {
    // Exactly 244 = 240 + 4 above; the boundary value should go up
    expect(placementAt(244, 268, 0, 500)).toBe("top");
  });

  it("stays downward when neither side fits and below has more space", () => {
    // 226 below > 150 above; when neither side fits, choose below
    expect(placementAt(150, 174, 0, 400)).toBe("bottom");
  });

  it("flips upward when neither side fits and above has more space", () => {
    // 126 below < 250 above; when neither side fits, choose above
    expect(placementAt(250, 274, 0, 400)).toBe("top");
  });

  it("respects a non-zero boundary top offset", () => {
    // The clipping container top is at 200, so only 100 above the trigger; 476 below is enough
    expect(placementAt(300, 324, 200, 800)).toBe("bottom");
    // When neither below nor above fits, the side with more space wins (160 above > 116 below)
    expect(placementAt(360, 384, 200, 500)).toBe("top");
  });
});
