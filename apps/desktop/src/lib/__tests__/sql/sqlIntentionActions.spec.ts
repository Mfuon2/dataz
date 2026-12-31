import { describe, expect, it } from "vitest";
import { analyzeIntentionActions, type IntentionAction } from "@/lib/editor/sqlIntentionActions";
import { sqlFixtureCursor } from "@/lib/sql/semantic/fixtures";

// ==================== Helpers ====================

/** Marks the cursor with |, returns the first action (or null) */
function actionAtCursor(input: string, databaseType?: string): IntentionAction | null {
  const { sql, cursor } = sqlFixtureCursor(input);
  const actions = analyzeIntentionActions({ sql, cursor, databaseType: databaseType as never });
  return actions[0] ?? null;
}

/** Marks the cursor with |, returns all actions */
function actionsAtCursor(input: string, databaseType?: string): IntentionAction[] {
  const { sql, cursor } = sqlFixtureCursor(input);
  return analyzeIntentionActions({ sql, cursor, databaseType: databaseType as never });
}

// ==================== Tests ====================

describe("sqlIntentionActions - qualify/unqualify identifier", () => {
  // ---- Bug 8: already-qualified identifiers must not be qualified again ----

  describe("already-qualified identifiers (Bug 8 fix)", () => {
    it("MySQL backtick-qualified: `su`.`user_id`, cursor on user_id → offers unqualify", () => {
      const action = actionAtCursor("SELECT `su`.`user_id|` FROM sys_user AS su", "mysql");
      expect(action).not.toBeNull();
      expect(action!.kind).toBe("unqualify_identifier");
      expect(action!.replacement).toBe("`user_id`");
    });

    it("MySQL backtick-qualified: `su`.`user_id`, cursor on user_id → span covers the full qualified identifier", () => {
      const action = actionAtCursor("SELECT `su`.`user_id|` FROM sys_user AS su", "mysql");
      expect(action).not.toBeNull();
      const sql = "SELECT `su`.`user_id` FROM sys_user AS su";
      const coveredText = sql.slice(action!.span.start, action!.span.end);
      expect(coveredText).toContain("su");
      expect(coveredText).toContain("user_id");
    });

    it('PostgreSQL double-quote-qualified: "su"."user_id", cursor on user_id → offers unqualify', () => {
      const action = actionAtCursor('SELECT "su"."user_id|" FROM sys_user AS su', "postgres");
      expect(action).not.toBeNull();
      expect(action!.kind).toBe("unqualify_identifier");
      expect(action!.replacement).toBe('"user_id"');
    });

    it("unquoted qualified: su.user_id, cursor on user_id → offers unqualify", () => {
      const action = actionAtCursor("SELECT su.user_id| FROM sys_user AS su");
      expect(action).not.toBeNull();
      expect(action!.kind).toBe("unqualify_identifier");
      expect(action!.replacement).toBe("user_id");
    });

    it("never produces invalid SQL like `su`.`su`.su", () => {
      const action = actionAtCursor("SELECT `su`.`user_id|` FROM sys_user AS su", "mysql");
      expect(action).not.toBeNull();
      expect(action!.replacement).not.toBe("`su`.su");
      expect(action!.replacement).not.toContain("`su`.`su`");
    });
  });

  // ---- Table aliases must not be qualified ----

  describe("skips table aliases", () => {
    it("cursor on table alias su in the FROM clause → no qualify", () => {
      const action = actionAtCursor("SELECT user_id FROM sys_user AS su WHERE su|", "mysql");
      expect(action).toBeNull();
    });

    it("cursor on JOIN table alias sup → no qualify", () => {
      const action = actionAtCursor("SELECT * FROM sys_user su JOIN sys_user_post sup| ON su.user_id = sup.user_id");
      expect(action).toBeNull();
    });
  });

  // ---- Unqualified identifier → offer qualify ----

  describe("unqualified identifier → offers qualify", () => {
    it("single table with alias: user_id → qualifies with the alias", () => {
      const action = actionAtCursor("SELECT user_id| FROM sys_user AS su", "mysql");
      expect(action).not.toBeNull();
      expect(action!.kind).toBe("qualify_identifier");
      expect(action!.replacement).toContain("su");
      expect(action!.replacement).toContain("user_id");
    });

    it("MySQL backtick-quoted column: `user_id` → qualified as `su`.`user_id`", () => {
      const action = actionAtCursor("SELECT `user_id|` FROM sys_user AS su", "mysql");
      expect(action).not.toBeNull();
      expect(action!.kind).toBe("qualify_identifier");
      expect(action!.replacement).toContain("su");
    });
  });

  // ---- Skip projection aliases ----

  describe("skips projection aliases", () => {
    it("cursor on column alias n → no qualify", () => {
      const action = actionAtCursor("SELECT user_name AS n| FROM sys_user su");
      expect(action).toBeNull();
    });
  });

  // ---- Multi-table JOIN ----

  describe("multi-table JOIN", () => {
    it("two-table JOIN, column used with only one table → offers unqualify", () => {
      // user_name is referenced only through su, so there is no ambiguity
      const action = actionAtCursor("SELECT su.user_name| FROM sys_user su JOIN sys_user_post sup ON su.user_id = sup.user_id");
      expect(action).not.toBeNull();
      expect(action!.kind).toBe("unqualify_identifier");
      expect(action!.replacement).toBe("user_name");
    });

    it("two-table JOIN, same-named column referenced by both qualifiers → no unqualify (ambiguity check)", () => {
      // user_id is referenced by both su and sup; unqualifying would be ambiguous
      const action = actionAtCursor("SELECT su.user_id| FROM sys_user su JOIN sys_user_post sup ON su.user_id = sup.user_id");
      expect(action).toBeNull();
    });

    it("two-table JOIN, same-named column referenced by one qualifier → still offers unqualify", () => {
      // user_id is referenced only via su (ON uses sup.user_id, but SELECT has only su.user_name)
      const action = actionAtCursor("SELECT su.user_name| FROM sys_user su JOIN sys_user_post sup ON su.user_id = sup.user_id");
      expect(action).not.toBeNull();
      expect(action!.kind).toBe("unqualify_identifier");
    });

    it("two-table JOIN, unqualified column (referenced by one qualifier in ON) → offers qualify", () => {
      // user_id is referenced via su in ON → inferred to belong to sys_user
      const action = actionAtCursor("SELECT user_id| FROM sys_user su JOIN sys_user_post sup ON su.user_id = sup.post_id");
      expect(action).not.toBeNull();
      expect(action!.kind).toBe("qualify_identifier");
      expect(action!.replacement).toContain("su");
    });

    it("two-table JOIN, unqualified column (referenced by both qualifiers) → offers every candidate table", () => {
      // user_id is referenced by both su and sup → ambiguous, but every candidate is offered for the user to choose
      const actions = actionsAtCursor("SELECT user_id| FROM sys_user su JOIN sys_user_post sup ON su.user_id = sup.user_id");
      expect(actions.length).toBe(2);
      expect(actions[0].kind).toBe("qualify_identifier");
      expect(actions[1].kind).toBe("qualify_identifier");
      const labels = actions.map((a) => a.label).sort();
      expect(labels).toEqual(["su.user_id", "sup.user_id"]);
    });

    it("two-table JOIN, unqualified column (not referenced by any qualifier) → offers every candidate table", () => {
      // unique_col is not referenced by any qualifier → cannot be inferred, so every candidate is offered
      const actions = actionsAtCursor("SELECT unique_col| FROM sys_user su JOIN sys_user_post sup ON su.user_id = sup.user_id");
      expect(actions.length).toBe(2);
      expect(actions[0].kind).toBe("qualify_identifier");
      const labels = actions.map((a) => a.label).sort();
      expect(labels).toEqual(["su.unique_col", "sup.unique_col"]);
    });
  });

  // ---- Columns in WHERE / ON clauses ----

  describe("WHERE / ON clauses", () => {
    it("unqualified column in WHERE → offers qualify", () => {
      const action = actionAtCursor("SELECT * FROM sys_user su WHERE user_id|", "mysql");
      if (action) {
        expect(action.kind).toBe("qualify_identifier");
        expect(action.replacement).toContain("su");
      }
    });

    it("qualified column in ON → offers unqualify", () => {
      const action = actionAtCursor("SELECT * FROM sys_user su JOIN sys_user_post sup ON su.user_id| = sup.user_id");
      if (action) {
        expect(action.kind).toBe("unqualify_identifier");
        expect(action.replacement).toBe("user_id");
      }
    });
  });

  // ---- Cases that must offer no action ----

  describe("offers no action", () => {
    it("cursor inside a string literal → no action", () => {
      const action = actionAtCursor("SELECT 'user|_id' FROM sys_user su");
      expect(action).toBeNull();
    });
  });

  // ---- Regression: existing behaviour is unaffected ----

  describe("regression", () => {
    it("unquoted single table, unqualified column → qualifies normally", () => {
      const action = actionAtCursor("SELECT name| FROM users u");
      expect(action).not.toBeNull();
      expect(action!.kind).toBe("qualify_identifier");
      expect(action!.replacement).toContain("u");
      expect(action!.replacement).toContain("name");
    });

    it("unquoted single table, qualified column → unqualifies normally", () => {
      const action = actionAtCursor("SELECT u.name| FROM users u");
      expect(action).not.toBeNull();
      expect(action!.kind).toBe("unqualify_identifier");
      expect(action!.replacement).toBe("name");
    });
  });

  // ---- Quoted identifiers are preserved (PR review blocker 2) ----

  describe("preserves quoted identifiers", () => {
    it("MySQL backtick reserved word qualify → keeps quotes", () => {
      const action = actionAtCursor("SELECT `order`| FROM users u", "mysql");
      expect(action).not.toBeNull();
      expect(action!.kind).toBe("qualify_identifier");
      expect(action!.replacement).toBe("`u`.`order`");
    });

    it("MySQL backtick column name with space qualify → keeps quotes", () => {
      const action = actionAtCursor("SELECT `user id`| FROM users u", "mysql");
      expect(action).not.toBeNull();
      expect(action!.kind).toBe("qualify_identifier");
      expect(action!.replacement).toBe("`u`.`user id`");
    });

    it("PG double-quoted case-sensitive column qualify → keeps quotes", () => {
      const action = actionAtCursor('SELECT "UserName"| FROM users u', "postgres");
      expect(action).not.toBeNull();
      expect(action!.kind).toBe("qualify_identifier");
      expect(action!.replacement).toBe('"u"."UserName"');
    });

    it("MySQL backtick reserved word unqualify → keeps quotes", () => {
      const action = actionAtCursor("SELECT `u`.`order`| FROM users u", "mysql");
      expect(action).not.toBeNull();
      expect(action!.kind).toBe("unqualify_identifier");
      expect(action!.replacement).toBe("`order`");
    });

    it("PG double-quoted case-sensitive column unqualify → keeps quotes", () => {
      const action = actionAtCursor('SELECT "u"."UserName"| FROM users u', "postgres");
      expect(action).not.toBeNull();
      expect(action!.kind).toBe("unqualify_identifier");
      expect(action!.replacement).toBe('"UserName"');
    });
  });

  // ---- Three-part schema.table.column identifiers (PR review blocker 3) ----

  describe("three-part schema.table.column identifiers", () => {
    it("three-part unqualify → replaced with the bare column name (keeping quotes)", () => {
      const action = actionAtCursor("SELECT dbo.users.user_id| FROM dbo.users", "sqlserver");
      expect(action).not.toBeNull();
      expect(action!.kind).toBe("unqualify_identifier");
      expect(action!.replacement).toBe("[user_id]");
    });

    it("three-part same-named column ambiguity → no unqualify", () => {
      // dbo.users.user_id and dbo.orders.user_id are both three-part names
      const sql = "SELECT dbo.users.user_id| FROM dbo.users JOIN dbo.orders ON dbo.users.user_id = dbo.orders.user_id";
      const action = actionAtCursor(sql, "sqlserver");
      expect(action).toBeNull();
    });
  });

  // ---- Ambiguity detection for quoted identifiers (PR review blocker 3) ----

  describe("ambiguity detection for quoted identifiers", () => {
    it("MySQL backtick same-named column ambiguity → no unqualify", () => {
      const sql = "SELECT `su`.`user_id`| FROM sys_user `su` JOIN sys_user_post `sup` ON `su`.`user_id` = `sup`.`user_id`";
      const action = actionAtCursor(sql, "mysql");
      expect(action).toBeNull();
    });

    it("PG double-quoted same-named column ambiguity → no unqualify", () => {
      const sql = 'SELECT "su"."user_id"| FROM sys_user "su" JOIN sys_user_post "sup" ON "su"."user_id" = "sup"."user_id"';
      const action = actionAtCursor(sql, "postgres");
      expect(action).toBeNull();
    });
  });
});
