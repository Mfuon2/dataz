// The trusted half of the UI preview: never runs the PR's code.
//
//   node publish.mjs detect   — does the PR touch the UI? (GITHUB_OUTPUT: ui,
//                               lane, sha, number) and, when it does, puts
//                               the "recording" note in the PR's description
//   node publish.mjs publish  — the recording (OUT_DIR, from record.mjs) onto
//                               the ui-previews branch, served by Pages, and
//                               the preview into the PR's description
//
// The preview lives in one fixed block at the foot of the description,
// between the markers below; each run replaces that block and leaves the
// rest of the description as the author wrote it.
//
// lane: "rust" when the diff reaches the backend (crates/, plugins/,
// src-tauri/) — then CI builds dataz-web from the PR; anything else builds
// only the frontend and runs it against the released dataz-web.
//
// env: GITHUB_TOKEN, GITHUB_REPOSITORY, PR, OUT_DIR, RECORD_RESULT, RUN_URL
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";

const BEGIN = "<!-- dbx-ui-preview:begin -->";
const END = "<!-- dbx-ui-preview:end -->";
const BRANCH = "ui-previews";
const repo = process.env.GITHUB_REPOSITORY;
const pr = Number(process.env.PR);
const token = process.env.GITHUB_TOKEN;
const runURL = process.env.RUN_URL || "";
// what counts as the UI: the app's own sources, not their tests
const NOT_TEST = (f) => !/(__tests__|\.spec\.|\.test\.|\.bench\.)/.test(f);
const UI = (f) => /^apps\/desktop\/src\//.test(f) && NOT_TEST(f);
const RUST = (f) => /^(crates|plugins|src-tauri)\//.test(f);

async function gh(p, init = {}) {
  const res = await fetch(`https://api.github.com${p}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...init.headers },
  });
  if (!res.ok) throw new Error(`${init.method || "GET"} ${p}: ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res.status === 204 ? null : res.json();
}

async function files() {
  const out = [];
  for (let page = 1; page <= 30; page++) {
    const batch = await gh(`/repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`);
    out.push(...batch.map((f) => f.filename));
    if (batch.length < 100) break;
  }
  return out;
}

// the description with the block in place of the old one, or at its foot
function withBlock(body, block) {
  body = body || "";
  const a = body.indexOf(BEGIN),
    b = body.indexOf(END);
  if (a >= 0 && b > a) return body.slice(0, a) + block + body.slice(b + END.length);
  return body.replace(/\s*$/, "") + "\n\n" + block;
}
async function setBlock(inner) {
  // read just before writing, so an edit the author just made is kept
  const cur = await gh(`/repos/${repo}/pulls/${pr}`);
  const next = withBlock(cur.body, `${BEGIN}\n${inner.trim()}\n${END}`);
  if (next !== cur.body) await gh(`/repos/${repo}/pulls/${pr}`, { method: "PATCH", body: JSON.stringify({ body: next }) });
}

const short = (sha) => sha.slice(0, 7);
const head = (sha) => `---\n### 🎬 UI preview\n<sub>CI built this PR's frontend and ran dbx for real (sandbox, dataz-web backend + local SQLite seed data), then drove, screenshotted and recorded it based on the changes · <code>${short(sha)}</code>${runURL ? ` · [Run log](${runURL})` : ""}</sub>\n`;

async function detect() {
  const p = await gh(`/repos/${repo}/pulls/${pr}`);
  const changed = await files();
  const forced = p.labels.some((l) => l.name === "ui-preview");
  const ui = forced || changed.some(UI);
  const lane = changed.some(RUST) ? "rust" : "web";
  const out = process.env.GITHUB_OUTPUT;
  const lines = [`ui=${ui}`, `lane=${lane}`, `sha=${p.head.sha}`, `number=${pr}`];
  if (out) await fs.appendFile(out, lines.join("\n") + "\n");
  console.log(lines.join(" "), "·", changed.filter(UI).join(", ") || "no UI files");
  if (ui && p.state === "open") await setBlock(`${head(p.head.sha)}\n⏳ Recording the UI changes in this commit…`);
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

// the recording onto the ui-previews branch: one commit, replaced each time
// so the branch never piles up old videos; another PR's run pushing in
// between makes this one start over from theirs
async function pushMedia(sha, dir, manifest) {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), "ui-previews-"));
  const remote = `https://x-access-token:${token}@github.com/${repo}.git`;
  git(["init", "-q"], work);
  git(["config", "user.name", "github-actions[bot]"], work);
  git(["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"], work);
  const open = new Set((await gh(`/repos/${repo}/pulls?state=open&per_page=100`)).map((p) => p.number));
  for (let attempt = 0; attempt < 6; attempt++) {
    let base = "";
    try {
      git(["fetch", "-q", "--depth=1", remote, BRANCH], work);
      base = git(["rev-parse", "FETCH_HEAD"], work);
      git(["checkout", "-q", "-f", "--detach", "FETCH_HEAD"], work);
    } catch {
      /* the first one */
    }
    // this PR's latest run only, and no PR that's been closed
    for (const d of await fs.readdir(work).catch(() => [])) {
      const m = /^pr-(\d+)$/.exec(d);
      if (m && (Number(m[1]) === pr || !open.has(Number(m[1])))) await fs.rm(path.join(work, d), { recursive: true, force: true });
    }
    const to = path.join(work, `pr-${pr}`, short(sha));
    await fs.mkdir(to, { recursive: true });
    const media = new Set(manifest.scenes.flatMap((scene) => scene.shots.map((shot) => shot.file)));
    if (manifest.video) media.add(manifest.video).add(manifest.poster);
    for (const file of media) await fs.copyFile(path.join(dir, file), path.join(to, file));
    await fs.writeFile(path.join(to, "manifest.json"), JSON.stringify(manifest));
    await fs.writeFile(path.join(to, "index.html"), player(sha, manifest));
    await fs.writeFile(path.join(work, ".nojekyll"), "");
    await fs.writeFile(path.join(work, "index.html"), `<!doctype html><meta charset="utf-8"><title>dbx UI previews</title><p>Screenshots and recordings of <a href="https://github.com/${repo}/pulls">${repo}</a> pull requests, made by .github/workflows/ui-preview.yml.</p>`);
    git(["checkout", "-q", "--orphan", `tmp-${attempt}`], work);
    git(["add", "-A"], work);
    git(["commit", "-q", "-m", `ui preview for #${pr} at ${short(sha)}`], work);
    try {
      git(["push", "-q", `--force-with-lease=${BRANCH}:${base}`, remote, `HEAD:refs/heads/${BRANCH}`], work);
      await fs.rm(work, { recursive: true, force: true });
      return;
    } catch (e) {
      console.log(`push lost a race (${e.message.split("\n")[0]}), again`);
      await new Promise((r) => setTimeout(r, 2000 + Math.random() * 4000));
    }
  }
  throw new Error("couldn't push the preview");
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const plain = (value) => esc(typeof value === "string" ? value.slice(0, 2_000) : "")
  .replace(/[\n\r]/g, " ").replace(/[\\`*_[\]{}()#!|~@]/g, (character) => `&#${character.charCodeAt(0)};`);

async function isPreviewMedia(dir, name, format) {
  const file = path.join(dir, name);
  const info = await fs.lstat(file).catch(() => null);
  if (!info?.isFile() || info.size < 8) return false;
  const handle = await fs.open(file);
  try {
    const header = Buffer.alloc(8);
    await handle.read(header, 0, header.length, 0);
    return format === "png"
      ? header.equals(Buffer.from("89504e470d0a1a0a", "hex"))
      : header.subarray(4).toString() === "ftyp";
  } finally {
    await handle.close();
  }
}

export async function readPreview(dir) {
  const file = path.join(dir, "manifest.json");
  const info = await fs.lstat(file);
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error("Invalid preview manifest file");
  const raw = JSON.parse(await fs.readFile(file, "utf8"));
  const scenes = [];
  for (const scene of Array.isArray(raw.scenes) ? raw.scenes.slice(0, 5) : []) {
    const shots = [];
    for (const shot of Array.isArray(scene?.shots) ? scene.shots.slice(0, 25) : []) {
      if (typeof shot?.file !== "string" || !/^\d{2,3}-[a-z0-9-]{1,40}\.png$/i.test(shot.file)) continue;
      if (!await isPreviewMedia(dir, shot.file, "png")) continue;
      shots.push({ file: shot.file, caption: shot.caption, warn: shot.warn === true, width: Number(shot.width) || 1520 });
    }
    scenes.push({ title: scene?.title, shots });
  }
  const hasVideo = raw.video === "preview.mp4" && raw.poster === "poster.png"
    && await isPreviewMedia(dir, "preview.mp4", "mp4") && await isPreviewMedia(dir, "poster.png", "png");
  return {
    summary: raw.summary, mismatch: raw.mismatch, unseen: raw.unseen,
    errors: Array.isArray(raw.errors) ? raw.errors.slice(0, 125) : [],
    leak: raw.leak === true, skipped: raw.skipped,
    video: hasVideo ? "preview.mp4" : null,
    poster: hasVideo ? "poster.png" : null,
    scenes,
  };
}

// the page the video plays on: GitHub shows no video it didn't host itself
function player(sha, m) {
  const shots = m.scenes.flatMap((s) => s.shots.map((x) => ({ ...x, scene: s.title })));
  const warned = m.errors?.length || shots.some((x) => x.warn);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>#${pr} UI preview · ${short(sha)}</title>
<style>:root{color-scheme:light dark;--bg:#f6f6f7;--fg:#1d1d1f;--muted:#6e6e73;--card:#fff;--line:#e5e5ea}
@media (prefers-color-scheme:dark){:root{--bg:#111113;--fg:#f2f2f4;--muted:#9a9aa0;--card:#1c1c1f;--line:#2c2c30}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.6 -apple-system,"Segoe UI","PingFang SC","Noto Sans CJK SC",sans-serif}
main{max-width:1200px;margin:0 auto;padding:28px 16px 60px}h1{font-size:20px;margin:0 0 4px}.m{color:var(--muted);font-size:13px;margin:0 0 20px}
.warn{margin:0 0 20px;padding:10px 14px;border:1px solid #c0392b;border-radius:10px;background:rgba(192,57,43,.07);color:#c0392b;font-size:14px}
figure.shaky img{border-color:#c0392b}
video,img{display:block;width:100%;border-radius:10px;border:1px solid var(--line);background:var(--card)}figure{margin:0 0 28px}figcaption{color:var(--muted);font-size:13px;margin-top:8px}
a{color:inherit}</style>
<main><h1>#${pr} UI preview</h1><p class="m">commit ${short(sha)} · <a href="https://github.com/${repo}/pull/${pr}">Back to PR</a>${m.summary ? " · " + esc(m.summary) : ""}</p>
${warned ? `<p class="warn">⚠️ ${m.errors?.length || 0} step(s) in this recording didn't go as planned${shots.some((x) => x.warn) ? "; screenshots marked ⚠️ were taken after a step failed and may not show what the caption describes" : ""}.</p>` : ""}
${m.video ? `<figure><video src="${m.video}" controls autoplay muted playsinline poster="${m.poster || ""}"></video><figcaption>The red line is the mouse path and a red ring is a click; the text at the bottom says what each step does. Each scene starts from the app's initial state. Space pauses, ← → steps through segments.</figcaption></figure>` : ""}
${shots.map((x) => `<figure${x.warn ? ' class="shaky"' : ""}><img src="${esc(x.file)}" alt="${esc(x.caption)}"><figcaption>${x.warn ? "⚠️ " : ""}${esc(x.scene)} · ${esc(x.caption)}</figcaption></figure>`).join("\n")}
</main></html>`;
}

async function pagesURL() {
  try {
    return (await gh(`/repos/${repo}/pages`)).html_url.replace(/\/?$/, "/");
  } catch {
    const [o, n] = repo.split("/");
    return `https://${o.toLowerCase()}.github.io/${n}/`;
  }
}

async function publish() {
  const p = await gh(`/repos/${repo}/pulls/${pr}`);
  const sha = process.env.SHA || p.head.sha;
  if (sha !== p.head.sha || p.state !== "open") return;
  const dir = process.env.OUT_DIR;
  const result = process.env.RECORD_RESULT || "success";
  let m = null;
  try {
    m = await readPreview(dir);
  } catch {}
  if (result === "cancelled" && !m) return; // a newer commit took over
  if (!m || m.leak || (!m.scenes.some((s) => s.shots.length) && !m.video)) {
    const why = m?.leak ? "A secret appeared on screen during recording, so everything was discarded and no screenshots were published" : m?.skipped === "no visible UI change found in the diff" ? "Looked at the changes and found no user-visible UI change, so nothing was recorded" : `Recording failed this time (${result})`;
    const errs = m?.errors?.length ? `\n\n<details><summary>Details</summary>\n\n${m.errors.map((e) => "- " + plain(e)).join("\n")}\n</details>` : "";
    await setBlock(`${head(sha)}\n${m?.summary ? `**Changes** (from the code): ${plain(m.summary)}\n\n` : ""}${m?.mismatch ? `> [!WARNING]\n> **Description doesn't match the code**: ${plain(m.mismatch)}\n\n` : ""}${why}.${runURL ? ` See the [run log](${runURL}).` : ""}${errs}`);
    return;
  }
  await pushMedia(sha, dir, m);
  const raw = `https://raw.githubusercontent.com/${repo}/${BRANCH}/pr-${pr}/${short(sha)}/`;
  const site = `${await pagesURL()}pr-${pr}/${short(sha)}/`;
  let md = `${head(sha)}\n`;
  if (m.summary) md += `**Changes** (from the code): ${plain(m.summary)}\n\n`;
  if (m.mismatch) md += `> [!WARNING]\n> **Description doesn't match the code**: ${plain(m.mismatch)}\n\n`;
  if (m.unseen) md += `> [!NOTE]\n> **Not visible in the sandbox**: ${plain(m.unseen)}\n\n`;
  if (m.errors?.length) md += `<details><summary>⚠️ ${m.errors.length} step(s) didn't go as planned</summary>\n\n${m.errors.map((e) => "- " + plain(e)).join("\n")}\n</details>\n\n`;
  if (m.video) {
    md += `[![Play recording](${raw}${m.poster})](${site})\n\n`;
    md += `<sub>▶️ Click the image to open the recording (pause and seek) · [Download mp4](${raw}${m.video}) · The red line is the mouse path, red rings are clicks</sub>\n\n`;
  }
  for (const s of m.scenes) {
    if (!s.shots.length) continue;
    md += `#### ${plain(s.title)}\n\n`;
    // shown at its own size (they're taken at 2x), a full page no wider than 760
    for (const x of s.shots) md += `<img src="${raw}${x.file}" width="${Math.min(760, Math.round((x.width || 1520) / 2))}" alt="${esc(x.caption)}">\n\n${x.warn ? "⚠️ " : ""}${plain(x.caption)}\n\n`;
  }
  await setBlock(md);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cmd = process.argv[2];
  (cmd === "detect" ? detect() : cmd === "publish" ? publish() : Promise.reject(new Error("detect | publish"))).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
