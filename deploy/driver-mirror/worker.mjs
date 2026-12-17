const catalog = "agents-latest/agent-registry.signed.json";
const origin = "https://github.com/Mfuon2/dataz/releases/download/";

async function populate(bucket, key) {
  const response = await fetch(origin + key, { headers: { "User-Agent": "Dataz-Driver-Mirror" } });
  if (response.status !== 200) return false;
  if (key === catalog) {
    const body = await response.text();
    JSON.parse(body);
    await bucket.put(key, body);
  } else {
    await bucket.put(key, response.body);
  }
  return true;
}

export default {
  async scheduled(event, env) {
    if (!await populate(env.DRIVERS, catalog)) throw new Error("Catalog refresh failed");
  },

  async fetch(request, env) {
    const key = new URL(request.url).pathname.slice(1);
    if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405 });
    if (key !== catalog && !/^agents-v[0-9]+\.[0-9]+\.[0-9]+\/[\w.-]+\.(tar\.zst|zip|jar|exe)$/.test(key)) {
      return new Response(null, { status: 404 });
    }
    let file = await env.DRIVERS.get(key);
    if (!file && await populate(env.DRIVERS, key)) file = await env.DRIVERS.get(key);
    if (!file) return new Response(null, { status: 404 });
    const headers = new Headers({
      "Content-Type": key === catalog ? "application/json" : "application/octet-stream",
      "Content-Length": String(file.size),
      "Cache-Control": key === catalog ? "no-store" : "public, max-age=86400",
      "ETag": file.httpEtag,
    });
    return new Response(request.method === "HEAD" ? null : file.body, { headers });
  },
};
