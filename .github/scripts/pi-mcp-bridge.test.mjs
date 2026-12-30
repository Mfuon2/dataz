import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import register from "../../crates/dataz-ai-provider/assets/pi-mcp-bridge.mjs";

test("Pi registers discovery when no connection-specific tools are available", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dataz-pi-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const server = `
    require("node:readline").createInterface({input:process.stdin}).on("line", line => {
      const {id, method} = JSON.parse(line);
      if (id != null) console.log(JSON.stringify({jsonrpc:"2.0",id,result:method === "tools/list" ? {tools:[{name:"dataz_list_connections"}]} : {}}));
    });
    setTimeout(() => process.exit(0), 5000).unref();
  `;
  const settings = {
    DATAZ_PI_MCP_PROGRAM: process.execPath,
    DATAZ_PI_MCP_ARGS: JSON.stringify(["-e", server]),
    DATAZ_PI_ENABLED_TOOLS: JSON.stringify(["dataz_list_connections", "dataz_list_tables", "dataz_describe_table", "dataz_get_schema_context", "dataz_execute_query", "dataz_execute_redis_command", "dataz_salesforce_current_user"]),
    DATAZ_PI_BRIDGE_READY_FILE: join(dir, "ready"),
  };
  for (const [key, value] of Object.entries(settings)) {
    const original = process.env[key];
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
    process.env[key] = value;
  }
  const registered = [];
  await register({
    registerTool(tool) { registered.push(tool.name); },
    on(event, handler) { if (event === "session_shutdown") t.after(handler); },
  });
  assert.deepEqual(registered, ["dataz_list_connections"]);
});
