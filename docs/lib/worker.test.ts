import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test, vi } from "vitest";
import worker, { issueRedirectPath, pluginDetailShellRequest, sanitizeReturnTo, signPayload, staticAssetCacheControl, verifySignedPayload } from "../worker";

test("native installers bypass HTML routing and are served as plain text", async () => {
  const wrangler = JSON.parse(readFileSync(new URL("../wrangler.json", import.meta.url), "utf8"));
  for (const pathname of ["/install-mcp", "/install-mcp.ps1", "/install-mcp.cmd"]) {
    assert.ok(wrangler.assets.run_worker_first.includes(pathname));
    const source = readFileSync(new URL(`../public${pathname === "/install-mcp" ? "/install-mcp.sh" : pathname}`, import.meta.url), "utf8");
    const env = { ASSETS: { fetch: async (request: Request) => {
      assert.equal(new URL(request.url).pathname, pathname === "/install-mcp" ? "/install-mcp.sh" : pathname);
      return new Response(source);
    } } };
    const response = await worker.fetch(new Request(`https://docs.example.org${pathname}`), env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Type"), "text/plain; charset=utf-8");
    assert.equal(await response.text(), source);
    assert.equal(await (await worker.fetch(new Request(`https://docs.example.org${pathname}`, { method: "HEAD" }), env)).text(), "");
    assert.equal((await worker.fetch(new Request(`https://docs.example.org${pathname}`, { method: "POST" }), env)).status, 405);
    for (const status of [200, 404]) {
      const missing = await worker.fetch(new Request(`https://docs.example.org${pathname}`), {
        ASSETS: { fetch: async () => new Response("<html>not found</html>", { status, headers: { "Content-Type": "text/html" } }) },
      });
      assert.equal(missing.status, 503);
      assert.equal(missing.headers.get("Cache-Control"), "no-store");
      assert.doesNotMatch(await missing.text(), /<html>/);
    }
  }
});

test("plugin detail shell routes are routed to the worker before static 404 handling", () => {
  const wrangler = JSON.parse(readFileSync(new URL("../wrangler.json", import.meta.url), "utf8"));
  const runWorkerFirst: string[] = wrangler.assets.run_worker_first;
  for (const prefix of ["/en/plugins"]) {
    assert.ok(
      runWorkerFirst.includes(`${prefix}/*`),
      `${prefix}/* missing from run_worker_first; the asset layer would serve the static 404 before the worker shell fallback runs`,
    );
  }
});

test("signed OAuth payloads round-trip and reject tampering", async () => {
  const signed = await signPayload({ login: "dataz-user" }, "test-secret");
  assert.deepEqual(await verifySignedPayload<{ login: string }>(signed, "test-secret"), { login: "dataz-user" });
  assert.equal(await verifySignedPayload(`${signed}x`, "test-secret"), null);
});

test("OAuth return paths stay on the DATAZ origin", () => {
  assert.equal(sanitizeReturnTo("/en/contributors"), "/en/contributors");
  assert.equal(sanitizeReturnTo("//evil.example"), "/en/contributors");
  assert.equal(sanitizeReturnTo("https://evil.example"), "/en/contributors");
});

test("anonymous Issue aliases redirect to one localized route", () => {
  assert.equal(issueRedirectPath("/issue"), "/en/issue");
  assert.equal(issueRedirectPath("/issues/"), "/en/issue");
  assert.equal(issueRedirectPath("/en/issues"), "/en/issue");
  assert.equal(issueRedirectPath("/en/issue"), null);
});

test("static assets receive browser cache headers without caching HTML", () => {
  assert.equal(staticAssetCacheControl("/_next/static/chunks/app-123.js"), "public, max-age=31536000, immutable");
  assert.equal(staticAssetCacheControl("/screenshots/redis-monitor.png"), "public, max-age=86400, stale-while-revalidate=604800");
  assert.equal(staticAssetCacheControl("/en"), null);
  assert.equal(staticAssetCacheControl("/en/changelog.txt"), null);
});

test("plugin detail fallback maps unknown ids onto the shell route", () => {  const shell = pluginDetailShellRequest(new URL("https://docs.example.org/en/plugins/org.example.s3"), new Request("https://docs.example.org/en/plugins/org.example.s3"));
  assert.equal(shell?.url, "https://docs.example.org/en/plugins/detail?id=org.example.s3");

  const encoded = pluginDetailShellRequest(new URL("https://docs.example.org/en/plugins/a%20b"), new Request("https://docs.example.org/en/plugins/a%20b"));
  assert.equal(encoded?.url, "https://docs.example.org/en/plugins/detail?id=a%2520b");

  // The shell route itself and non-GET requests must pass through untouched.
  assert.equal(pluginDetailShellRequest(new URL("https://docs.example.org/en/plugins/detail"), new Request("https://docs.example.org/en/plugins/detail")), null);
  assert.equal(
    pluginDetailShellRequest(new URL("https://docs.example.org/en/plugins/io.dataz.ssh"), new Request("https://docs.example.org/en/plugins/io.dataz.ssh", { method: "POST" })),
    null,
  );
  assert.equal(pluginDetailShellRequest(new URL("https://docs.example.org/en/plugins"), new Request("https://docs.example.org/en/plugins")), null);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("agent asset proxy only streams allowlisted agents-release assets", async () => {
  const env = {};
  const assetUrl = "https://github.com/Mfuon2/dataz/releases/download/agents-v0.2.130/dataz-agent-dameng-0.1.85.tar.zst";
  const upstream = new Response("package-bytes", { headers: { "Content-Length": "13" } });
  const fetchMock = vi.fn(async () => upstream);
  vi.stubGlobal("fetch", fetchMock);

  const proxied = await worker.fetch(new Request(`https://docs.example.org/api/agent-asset?url=${encodeURIComponent(assetUrl)}`), env);
  assert.equal(proxied.status, 200);
  assert.equal(proxied.headers.get("Content-Type"), "application/octet-stream");
  assert.equal(proxied.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(await proxied.text(), "package-bytes");
  assert.equal(fetchMock.mock.calls[0]?.[0], assetUrl);

  assert.equal((await worker.fetch(new Request(`https://docs.example.org/api/agent-asset?url=${encodeURIComponent(assetUrl)}`, { method: "HEAD" }), env)).status, 200);
  assert.equal((await worker.fetch(new Request(`https://docs.example.org/api/agent-asset?url=${encodeURIComponent(assetUrl)}`, { method: "POST" }), env)).status, 404);
  for (const invalid of [
    "https://evil.example/dataz-agent-dameng-0.1.85.tar.zst",
    "https://github.com/example/other/releases/download/agents-v0.2.130/dataz-agent-dameng-0.1.85.tar.zst",
    "https://github.com/Mfuon2/dataz/releases/download/v0.6.33/dataz_0.6.33_x64-setup.exe",
    "https://github.com/Mfuon2/dataz/releases/download/agents-v0.2.130/../../secret",
    "",
  ]) {
    const response = await worker.fetch(new Request(`https://docs.example.org/api/agent-asset?url=${encodeURIComponent(invalid)}`), env);
    assert.equal(response.status, 400, invalid);
  }
});
