import { strict as assert } from "node:assert";
import { test } from "vitest";
import type { AiAction, AiAssistantMode, AiContext } from "../../apps/desktop/src/lib/ai/ai.ts";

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

const { buildSystemPrompt } = await import("../../apps/desktop/src/lib/ai/ai.ts");

function baseContext(overrides: Partial<AiContext> = {}): AiContext {
  return {
    connectionId: "conn-1",
    connectionName: "prod-analytics",
    databaseType: "postgres",
    database: "warehouse",
    currentSql: "select user_id, count(*) from public.orders group by user_id",
    lastError: undefined,
    lastResultPreview: 'user_id="u1", count=3\nuser_id="u2", count=7',
    tables: [
      {
        schema: "public",
        name: "orders",
        tableType: "TABLE",
        columns: [
          { name: "id", data_type: "uuid", is_nullable: false, is_primary_key: true },
          { name: "user_id", data_type: "uuid", is_nullable: false },
          { name: "created_at", data_type: "timestamp", is_nullable: false },
          { name: "total", data_type: "numeric", is_nullable: false },
        ],
        indexes: [
          { name: "idx_orders_user_id", columns: ["user_id"], is_unique: false, is_primary: false },
          { name: "idx_orders_created_at", columns: ["created_at"], is_unique: false, is_primary: false },
        ],
        foreignKeys: [{ column: "user_id", ref_table: "users", ref_column: "id" }],
      },
      {
        schema: "public",
        name: "users",
        tableType: "TABLE",
        columns: [
          { name: "id", data_type: "uuid", is_nullable: false, is_primary_key: true },
          { name: "email", data_type: "text", is_nullable: false },
        ],
      },
    ],
    sqlFiles: [],
    truncated: false,
    ...overrides,
  };
}

interface PromptEvalCase {
  name: string;
  action: AiAction;
  mode: AiAssistantMode;
  context?: Partial<AiContext>;
  mustInclude: RegExp[];
  mustNotInclude?: RegExp[];
}

const cases: PromptEvalCase[] = [
  {
    name: "agent generate keeps the first SQL block executable and read-oriented",
    action: "generate",
    mode: "agent",
    mustInclude: [/Agent mode/, /execute_query/, /put only the final recommended SQL in the first ```sql code block/, /ask for explicit confirmation/],
  },
  {
    name: "ask generate never implies auto execution",
    action: "generate",
    mode: "ask",
    mustInclude: [/Ask mode/, /Generate SQL and explanations only/, /do not imply that anything has run or will auto-run/],
  },
  {
    name: "truncated schema blocks guessing and points users to table mentions",
    action: "generate",
    mode: "ask",
    context: { truncated: true },
    mustInclude: [/Schema context is truncated/, /do not guess/, /@table/, /read-only exploration\/metadata query/],
  },
  {
    name: "focused table context tells agent to verify table inventory with metadata SQL",
    action: "generate",
    mode: "agent",
    context: { schemaScope: "focused_table" },
    mustInclude: [/focused table only; not a complete database table list/, /do not conclude it is missing/, /read-only metadata query/, /what tables exist/],
    mustNotInclude: [/Schema context is complete\./],
  },
  {
    name: "sqlserver generation requires dialect-specific pagination and quoting",
    action: "generate",
    mode: "agent",
    context: { databaseType: "sqlserver" },
    mustInclude: [/Database type: sqlserver/, /Strictly use the active database dialect/, /LIMIT\/TOP\/OFFSET/],
  },
  {
    name: "optimization uses index evidence and calls out full scans",
    action: "optimize",
    mode: "ask",
    mustInclude: [/idx_orders_user_id/, /index information/, /full table scans/, /at most 3 notes/],
  },
  {
    name: "fixing SQL includes the backend error and a corrected SQL contract",
    action: "fix",
    mode: "ask",
    context: { lastError: 'column "userid" does not exist' },
    mustInclude: [/Last error:\ncolumn "userid" does not exist/, /corrected SQL/, /error cause/, /change notes/],
  },
  {
    name: "explain action keeps execution logic, risks, and performance in scope",
    action: "explain",
    mode: "ask",
    mustInclude: [/Current SQL:\nselect user_id/, /execution logic/, /risks/, /performance notes/],
  },
  {
    name: "convert action requires target dialect caveats",
    action: "convert",
    mode: "ask",
    mustInclude: [/converted SQL/, /target dialect/, /syntax differences or incompatibilities/],
  },
  {
    name: "sample data action separates mock data from real production data",
    action: "sampleData",
    mode: "ask",
    mustInclude: [/safe sample SQL/, /mock data/, /for production writes, provide guidance but do not proactively suggest execution/],
  },
  {
    name: "base prompt keeps destructive SQL and multi-statement safety rails",
    action: "generate",
    mode: "agent",
    mustInclude: [/Do not generate multi-statement SQL/, /Do not mix SELECT statements and write operations in the same answer/, /UPDATE or DELETE, require a WHERE clause/],
  },
  {
    name: "schema evidence includes foreign keys and indexes for join reasoning",
    action: "generate",
    mode: "ask",
    mustInclude: [/FK: user_id → users\.id/, /Index: idx_orders_user_id\(user_id\)/, /Use foreign key relationships to infer JOIN conditions/],
  },
];

for (const item of cases) {
  test(`AI prompt eval: ${item.name}`, () => {
    const prompt = buildSystemPrompt(item.action, baseContext(item.context), item.mode);

    for (const pattern of item.mustInclude) {
      assert.match(prompt, pattern, `${item.name} should include ${pattern}`);
    }

    for (const pattern of item.mustNotInclude ?? []) {
      assert.doesNotMatch(prompt, pattern, `${item.name} should not include ${pattern}`);
    }
  });
}
