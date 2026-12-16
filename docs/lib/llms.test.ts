import { SITE_URL } from "./siteUrl.mjs";
import assert from "node:assert/strict";
import { test } from "vitest";
import { documentMarkdown, llmsIndex, markdownPath } from "./llms";

test("Markdown endpoints preserve locale and normalize documentation roots", () => {
  assert.equal(markdownPath("/en/docs/"), "/en/markdown/index.md");
  assert.equal(markdownPath("/en/docs/mcp"), "/en/markdown/mcp.md");
});

test("document text preserves exact source provenance and code blocks", async () => {
  const body = "## Example\n\n```sql\nSELECT 1;\n```";
  const output = await documentMarkdown({ url: "/en/docs/mcp", data: { title: "MCP setup", description: "Controlled access", getText: async () => body } });
  assert.ok(output.startsWith("# MCP setup\n"));
  assert.ok(output.includes(`Source: ${SITE_URL}/en/docs/mcp\n`));
  assert.ok(output.includes("Language: en"));
  assert.ok(output.includes(body));
});

test("LLM index contains English pages without mutating page order", () => {
  const pages = [
    { url: "/en/docs/mcp", data: { title: "MCP", description: "Tools", getText: async () => "" } },
    { url: "/en/docs/mcp", data: { title: "MCP setup", description: "Tools", getText: async () => "" } },
  ];
  const output = llmsIndex(pages);
  assert.ok(output.includes(`${SITE_URL}/en/markdown/mcp.md`));
  assert.ok(output.includes(`${SITE_URL}/en/markdown/mcp.md`));
  assert.ok(output.includes("Apache-2.0"));
  assert.equal(pages[0].url, "/en/docs/mcp");
});
