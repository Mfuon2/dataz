import { describe, expect, it } from "vitest";
import { normalizeAppCornerStyle, normalizeAppThemeMode, normalizeAppThemePalette } from "@/lib/app/appTheme";

describe("app corner style", () => {
  it.each([
    [null, "small"],
    ["", "large"],
    ["invalid", "large"],
    ["none", "none"],
    ["small", "small"],
    ["large", "large"],
  ])("normalizes %s to %s", (value, expected) => {
    expect(normalizeAppCornerStyle(value)).toBe(expected);
  });
});

it("follows the system with Xcode on first launch and honors saved choices", () => {
  expect(normalizeAppThemeMode(null)).toBe("system");
  expect(normalizeAppThemePalette(null)).toBe("xcode");
  expect(normalizeAppThemeMode("light")).toBe("light");
  expect(normalizeAppThemePalette("pearl")).toBe("pearl");
});
