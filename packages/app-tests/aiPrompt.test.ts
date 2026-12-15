import { strict as assert } from "node:assert";
import { test } from "vitest";
import type { AiContext } from "../../apps/desktop/src/lib/ai/ai.ts";

class MemoryStorage {
  private values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }

  removeItem(key: string) {
    this.values.delete(key);
  }

  clear() {
    this.values.clear();
  }
}

const localStorage = new MemoryStorage();
localStorage.setItem("dbx-locale", "zh-CN");

Object.defineProperty(globalThis, "localStorage", {
  value: localStorage,
  configurable: true,
});

const { buildSystemPrompt, isVectorDbType, buildUserPrompt } = await import("../../apps/desktop/src/lib/ai/ai.ts");

function context(overrides: Partial<AiContext> = {}): AiContext {
  return {
    connectionId: "conn-1",
    connectionName: "prod-analytics",
    databaseType: "postgres",
    database: "app",
    currentSql: "",
    tables: [
      {
        schema: "public",
        name: "orders",
        tableType: "TABLE",
        columns: [
          { name: "id", data_type: "uuid", is_nullable: false, is_primary_key: true },
          { name: "user_id", data_type: "uuid", is_nullable: false },
          { name: "total", data_type: "numeric", is_nullable: false },
        ],
        indexes: [{ name: "idx_orders_user_id", columns: ["user_id"], is_unique: false, is_primary: false }],
        foreignKeys: [{ column: "user_id", ref_table: "users", ref_column: "id" }],
      },
    ],
    sqlFiles: [],
    truncated: false,
    ...overrides,
  };
}

test("agent mode prompt makes the first SQL block the executable recommendation", () => {
  const prompt = buildSystemPrompt("generate", context(), "agent");

  assert.match(prompt, /Agent mode/);
  assert.match(prompt, /put only the final recommended SQL in the first ```sql code block/);
  assert.match(prompt, /execute_query/);
});

test("ask mode prompt forbids auto-execution assumptions", () => {
  const prompt = buildSystemPrompt("generate", context(), "ask");

  assert.match(prompt, /Ask mode/);
  assert.match(prompt, /Generate SQL and explanations only/);
  assert.match(prompt, /do not imply that anything has run or will auto-run/);
  assert.match(prompt, /get_current_time/);
  assert.match(prompt, /utc_offset_minutes/);
  assert.match(prompt, /timezone/);
});

test("prompt gives explicit guidance for truncated schema context", () => {
  const prompt = buildSystemPrompt("generate", context({ truncated: true }), "ask");

  assert.match(prompt, /Schema context is truncated/);
  assert.match(prompt, /if the request may involve tables or columns not shown, do not guess/);
  assert.match(prompt, /@table/);
});

test("focused table context is not presented as a complete table list", () => {
  const prompt = buildSystemPrompt("generate", context({ schemaScope: "focused_table" }), "agent");

  assert.match(prompt, /focused table only; not a complete database table list/);
  assert.match(prompt, /currently opened table/);
  assert.match(prompt, /read-only metadata query/);
  assert.doesNotMatch(prompt, /Schema context is complete\./);
});

// #11660: with several databases selected a mention names its own database, so
// the prompt has to document that form and scope the "prioritized" claim to the
// databases this request may actually read.
test("prompt documents database-qualified table mentions within the run scope", () => {
  const prompt = buildSystemPrompt("generate", context(), "ask");

  assert.match(prompt, /@table, @schema\.table or @database\.schema\.table/);
  assert.match(prompt, /those within the databases available to this request are prioritized in the schema context/);
});

test("prompt enforces database dialect and single executable statement safety", () => {
  const prompt = buildSystemPrompt("generate", context({ databaseType: "sqlserver" }), "agent");

  assert.match(prompt, /Strictly use the active database dialect/);
  assert.match(prompt, /pagination, date functions, string concatenation/);
  assert.match(prompt, /Do not generate multi-statement SQL/);
  assert.match(prompt, /Do not mix SELECT statements and write operations in the same answer/);
});

test("prompt includes referenced SQL library files as additional context", () => {
  const prompt = buildSystemPrompt(
    "generate",
    context({
      sqlFiles: [
        {
          id: "sql-1",
          name: "monthly-orders.sql",
          sql: "select date_trunc('month', created_at) as month, count(*) from public.orders group by 1",
        },
      ],
    }),
    "ask",
  );

  assert.match(prompt, /SQL library files are additional context/);
  assert.match(prompt, /Referenced SQL library files:/);
  assert.match(prompt, /File: monthly-orders\.sql/);
  assert.match(prompt, /date_trunc\('month', created_at\)/);
});

// Vector database tests

function vectorContext(overrides: Partial<AiContext> = {}): AiContext {
  return {
    connectionId: "conn-1",
    connectionName: "my-qdrant",
    databaseType: "qdrant",
    database: "default",
    currentSql: "articles",
    tables: [
      {
        name: "articles",
        tableType: "COLLECTION",
        comment: "384d vector",
        columns: [],
      },
    ],
    sqlFiles: [],
    truncated: false,
    ...overrides,
  };
}

test("isVectorDbType returns true for vector databases", () => {
  assert.equal(isVectorDbType("qdrant"), true);
  assert.equal(isVectorDbType("milvus"), true);
  assert.equal(isVectorDbType("weaviate"), true);
  assert.equal(isVectorDbType("chromadb"), true);
});

test("isVectorDbType returns false for SQL databases", () => {
  assert.equal(isVectorDbType("mysql"), false);
  assert.equal(isVectorDbType("postgres"), false);
  assert.equal(isVectorDbType("sqlserver"), false);
});

test("vector system prompt does not contain SQL references", () => {
  const prompt = buildSystemPrompt("generate", vectorContext(), "ask");

  assert.doesNotMatch(prompt, /```sql/);
  assert.doesNotMatch(prompt, /execute_query/);
  assert.match(prompt, /collection/);
  assert.match(prompt, /REST API/);
});

test("vector agent mode lists vector tools", () => {
  const prompt = buildSystemPrompt("generate", vectorContext(), "agent");

  assert.match(prompt, /list_collections/);
  assert.match(prompt, /browse_collection/);
  assert.doesNotMatch(prompt, /execute_query/);
  assert.doesNotMatch(prompt, /list_tables/);
});

test("vector focused table prompt warns about unknown collections", () => {
  const prompt = buildSystemPrompt("generate", vectorContext({ schemaScope: "focused_table" }), "agent");

  assert.match(prompt, /not a complete collection list/);
  assert.match(prompt, /currently opened collection/);
  assert.match(prompt, /list_collections/);
});

test("vector ask mode mentions REST API format", () => {
  const prompt = buildSystemPrompt("generate", vectorContext(), "ask");

  assert.match(prompt, /REST API/);
  assert.match(prompt, /Qdrant/);
  assert.match(prompt, /list_collections/);
  assert.match(prompt, /do not browse collection data|不要浏览集合数据/);
  assert.doesNotMatch(prompt, /```sql/);
  assert.doesNotMatch(prompt, /execute_query/);
});

test("vector system prompt preserves last error and result preview", () => {
  const prompt = buildSystemPrompt(
    "generate",
    vectorContext({
      lastError: "Qdrant error",
      lastResultPreview: "id | payload\n1 | {}",
    }),
    "ask",
  );

  assert.match(prompt, /Last error:\nQdrant error/);
  assert.match(prompt, /Last result preview:\nid \| payload/);
});

test("buildUserPrompt skips action instruction for vector databases", () => {
  const vectorCtx = vectorContext();
  const sqlCtx = context();

  const vectorPrompt = buildUserPrompt("generate", vectorCtx, "show me articles");
  assert.equal(vectorPrompt, "show me articles");

  const sqlPrompt = buildUserPrompt("generate", sqlCtx, "show me users");
  assert.match(sqlPrompt, /Action: generate/);
  assert.match(sqlPrompt, /Generate a SQL query/);
});

test("ask mode exposes current-time guidance for relative time filters", () => {
  const sqlPrompt = buildSystemPrompt("generate", context(), "ask");
  const vectorPrompt = buildSystemPrompt("generate", vectorContext(), "ask");

  assert.match(sqlPrompt, /get_current_time/);
  assert.match(vectorPrompt, /get_current_time/);
});
