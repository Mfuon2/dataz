import { describe, expect, it } from "vitest";
import { resolveDataGridRowNumberLabel } from "@/lib/dataGrid/dataGridRowNumber";

describe("data grid row number labels", () => {
  it("keeps the current view position by default", () => {
    expect(resolveDataGridRowNumberLabel({ displayIndex: 0, sourceRowNumbers: false, pageOffset: 0 })).toBe("1");
    expect(resolveDataGridRowNumberLabel({ displayIndex: 41, sourceIndex: 137, sourceRowNumbers: false, pageOffset: 0 })).toBe("42");
  });

  it("adds the page offset in paged results", () => {
    expect(resolveDataGridRowNumberLabel({ displayIndex: 0, sourceRowNumbers: false, pageOffset: 100 })).toBe("101");
    expect(resolveDataGridRowNumberLabel({ displayIndex: 0, sourceIndex: 0, sourceRowNumbers: true, pageOffset: 100 })).toBe("101");
  });

  it("survives filtering by reporting the original row number", () => {
    // Row 137 filtered down to row 3 of the view: source row-number mode still shows 137
    expect(resolveDataGridRowNumberLabel({ displayIndex: 2, sourceIndex: 136, sourceRowNumbers: true, pageOffset: 0 })).toBe("137");
    // With paging, sourceIndex is the index within the page, so add the page offset
    expect(resolveDataGridRowNumberLabel({ displayIndex: 2, sourceIndex: 36, sourceRowNumbers: true, pageOffset: 100 })).toBe("137");
  });

  it("uses a placeholder for rows without an original position", () => {
    // New rows have no stored position yet (sourceIndex is undefined): source row-number mode shows a "+" placeholder.
    // It must not fall back to the view index, or it would collide with the row right after it.
    expect(resolveDataGridRowNumberLabel({ displayIndex: 7, sourceRowNumbers: true, pageOffset: 0 })).toBe("+");
    expect(resolveDataGridRowNumberLabel({ displayIndex: 7, sourceRowNumbers: true, pageOffset: 100 })).toBe("+");
    // View-index mode is unaffected; new rows show their position in the list as usual
    expect(resolveDataGridRowNumberLabel({ displayIndex: 7, sourceRowNumbers: false, pageOffset: 0 })).toBe("8");
  });

  it("keeps an inserted row from colliding with the row below it", () => {
    // The new row takes display position 3 (displayIndex 2); the original row 3 right after it has sourceIndex 2
    expect(resolveDataGridRowNumberLabel({ displayIndex: 2, sourceRowNumbers: true, pageOffset: 0 })).toBe("+");
    expect(resolveDataGridRowNumberLabel({ displayIndex: 3, sourceIndex: 2, sourceRowNumbers: true, pageOffset: 0 })).toBe("3");
  });

  it("keeps the draft placeholder regardless of the mode", () => {
    expect(resolveDataGridRowNumberLabel({ displayIndex: 7, isDraft: true, sourceRowNumbers: false, pageOffset: 0 })).toBe("*");
    expect(resolveDataGridRowNumberLabel({ displayIndex: 7, sourceIndex: 3, isDraft: true, sourceRowNumbers: true, pageOffset: 100 })).toBe("*");
  });
});
