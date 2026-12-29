import { describe, expect, it } from "vitest";
import { filterExportTables, filterTableNames, matchTableFilter } from "../databaseExportTableFilter";

describe("databaseExportTableFilter", () => {
  const sampleTables = ["users", "user_profiles", "orders", "order_items", "products", "PRODUCT_TAGS", "accounts_bak", "system_logs_2024", "test[table]", "special*char"];

  describe("Empty and Whitespace Queries", () => {
    it("returns all tables for an empty string", () => {
      expect(filterTableNames(sampleTables, "")).toEqual(sampleTables);
      expect(filterExportTables(sampleTables, "")).toEqual(sampleTables);
      expect(matchTableFilter("users", "")).toBe(true);
    });

    it("returns all tables for a whitespace-only string", () => {
      expect(filterTableNames(sampleTables, "   ")).toEqual(sampleTables);
      expect(filterExportTables(sampleTables, " \t \n ")).toEqual(sampleTables);
      expect(matchTableFilter("orders", "   ")).toBe(true);
    });

    it("returns a shallow copy for an empty query, not the original reference", () => {
      const result = filterTableNames(sampleTables, "");
      expect(result).toEqual(sampleTables);
      expect(result).not.toBe(sampleTables);
    });
  });

  describe("Single Token Substring Matching", () => {
    it("matches case-insensitively by default", () => {
      expect(filterTableNames(sampleTables, "USER")).toEqual(["users", "user_profiles"]);
      expect(filterTableNames(sampleTables, "tags")).toEqual(["PRODUCT_TAGS"]);
      expect(matchTableFilter("PRODUCT_TAGS", "tag")).toBe(true);
      expect(matchTableFilter("orders", "order")).toBe(true);
      expect(matchTableFilter("orders", "user")).toBe(false);
    });

    it("supports the case-sensitive option (caseSensitive: true)", () => {
      expect(filterTableNames(sampleTables, "product", { caseSensitive: true })).toEqual(["products"]);
      expect(filterTableNames(sampleTables, "PRODUCT", { caseSensitive: true })).toEqual(["PRODUCT_TAGS"]);
      expect(matchTableFilter("PRODUCT_TAGS", "product", { caseSensitive: true })).toBe(false);
      expect(matchTableFilter("PRODUCT_TAGS", "PRODUCT", { caseSensitive: true })).toBe(true);
    });

    it("searches plain text containing special characters", () => {
      expect(filterTableNames(sampleTables, "[table]")).toEqual(["test[table]"]);
      expect(filterTableNames(sampleTables, "*char")).toEqual(["special*char"]);
    });
  });

  describe("Comma-separated Multiple Tokens", () => {
    it("matches multiple tables separated by ASCII commas (OR logic)", () => {
      const result = filterTableNames(sampleTables, "user,order");
      expect(result).toEqual(["users", "user_profiles", "orders", "order_items"]);
    });

    it("matches multiple tables separated by full-width Chinese commas", () => {
      const result = filterTableNames(sampleTables, "product，order");
      expect(result).toEqual(["orders", "order_items", "products", "PRODUCT_TAGS"]);
    });

    it("supports mixed ASCII and full-width comma separators", () => {
      const result = filterTableNames(sampleTables, "user, order，product");
      expect(result).toEqual(["users", "user_profiles", "orders", "order_items", "products", "PRODUCT_TAGS"]);
    });

    it("trims each token and drops empty tokens", () => {
      expect(filterTableNames(sampleTables, " , user ,  , order , ")).toEqual(["users", "user_profiles", "orders", "order_items"]);
    });

    it("treats comma-only input as an empty query and returns all tables", () => {
      expect(filterTableNames(sampleTables, ",,,")).toEqual(sampleTables);
      expect(filterTableNames(sampleTables, " , ， ,  ")).toEqual(sampleTables);
      expect(matchTableFilter("users", ",,,")).toBe(true);
    });

    it("matchTableFilter handles comma-separated conditions", () => {
      expect(matchTableFilter("users", "user, order")).toBe(true);
      expect(matchTableFilter("orders", "user, order")).toBe(true);
      expect(matchTableFilter("products", "user, order")).toBe(false);
    });
  });

  describe("Regular Expression Queries", () => {
    it("matches tables starting with a prefix /^user/", () => {
      const result = filterTableNames(sampleTables, "/^user/");
      expect(result).toEqual(["users", "user_profiles"]);
    });

    it("matches tables ending with a suffix /_bak$/i", () => {
      const result = filterTableNames(sampleTables, "/_bak$/i");
      expect(result).toEqual(["accounts_bak"]);
    });

    it("explicit vs default case flags", () => {
      // Explicit i
      expect(filterTableNames(sampleTables, "/product/i")).toEqual(["products", "PRODUCT_TAGS"]);
      // Case-insensitive by default: i is applied automatically
      expect(filterTableNames(sampleTables, "/product/")).toEqual(["products", "PRODUCT_TAGS"]);
      // Case-sensitive when options.caseSensitive is true and the regex doesn't declare i
      expect(filterTableNames(sampleTables, "/product/", { caseSensitive: true })).toEqual(["products"]);
    });

    it("mixes regexes and plain keywords in a comma-separated query", () => {
      const result = filterTableNames(sampleTables, "/^user/, order, /_bak$/");
      expect(result).toEqual(["users", "user_profiles", "orders", "order_items", "accounts_bak"]);
    });

    it("treats a regex containing commas as one pattern, e.g. /(user|order)/", () => {
      const result = filterTableNames(sampleTables, "/(user|order)/");
      expect(result).toEqual(["users", "user_profiles", "orders", "order_items"]);
    });

    it("strips stateful g and y flags so test() doesn't carry lastIndex state", () => {
      // The g flag is removed so repeated calls and filters behave consistently
      const regexQuery = "/user/g";
      expect(filterTableNames(sampleTables, regexQuery)).toEqual(["users", "user_profiles"]);
      expect(filterTableNames(sampleTables, regexQuery)).toEqual(["users", "user_profiles"]);
    });
  });

  describe("Fault-tolerant Fallback for invalid and incomplete regexes", () => {
    it("falls back to substring matching for an unclosed character class /[abc/ without throwing", () => {
      expect(() => filterTableNames(sampleTables, "/[abc/")).not.toThrow();
      expect(filterTableNames(["test/[abc/1", "normal"], "/[abc/")).toEqual(["test/[abc/1"]);
    });

    it("falls back to substring matching for unbalanced parentheses /( or /(/ without throwing", () => {
      expect(() => filterTableNames(sampleTables, "/(")).not.toThrow();
      expect(() => filterTableNames(sampleTables, "/(/")).not.toThrow();
      expect(filterTableNames(["tbl/(1", "tbl_2"], "/(")).toEqual(["tbl/(1"]);
    });

    it("falls back to substring matching for a pattern with invalid flags like /user/xyz", () => {
      expect(() => filterTableNames(sampleTables, "/user/xyz")).not.toThrow();
      expect(filterTableNames(["/user/xyz_test", "other"], "/user/xyz")).toEqual(["/user/xyz_test"]);
    });

    it("handles invalid syntax like a lone backslash /\\/ or /[a-/ gracefully", () => {
      expect(() => filterTableNames(sampleTables, "/\\/")).not.toThrow();
      expect(() => filterTableNames(sampleTables, "/[a-/")).not.toThrow();
      expect(() => matchTableFilter("users", "/[a-/")).not.toThrow();
    });

    it("falls back to plain text search for a single slash or non-regex slash format", () => {
      expect(filterTableNames(["path/to/table", "other"], "/")).toEqual(["path/to/table"]);
      expect(filterTableNames(["path/to/table", "other"], "path/to")).toEqual(["path/to/table"]);
    });
  });

  describe("Edge & Extreme Cases", () => {
    it("handles an empty table list", () => {
      expect(filterTableNames([], "users")).toEqual([]);
      expect(filterTableNames([], "")).toEqual([]);
    });

    it("handles a very long query string safely", () => {
      const longQuery = "a".repeat(1000);
      expect(() => filterTableNames(sampleTables, longQuery)).not.toThrow();
      expect(filterTableNames(sampleTables, longQuery)).toEqual([]);
    });

    it("handles many commas and consecutive spaces", () => {
      const crazyQuery = ", , ,  ,  user  , , ,  order  , , ,";
      expect(filterTableNames(sampleTables, crazyQuery)).toEqual(["users", "user_profiles", "orders", "order_items"]);
    });

    it("doesn't treat a plain string with regex special characters as a regex", () => {
      // No surrounding slashes, just contains ^, $, *, +
      expect(filterTableNames(sampleTables, "^user")).toEqual([]);
      expect(filterTableNames(sampleTables, "*char")).toEqual(["special*char"]);
      expect(filterTableNames(sampleTables, "[table]")).toEqual(["test[table]"]);
    });
  });
});
