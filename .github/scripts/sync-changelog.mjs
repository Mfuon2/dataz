#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "Mfuon2/dataz";
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || "";
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY || "";
const OUT_CN = "releases-cn.json";
const OUT_EN = "releases-en.json";
const OUT_INDEX_CN = "index-cn.json";
const OUT_INDEX_EN = "index-en.json";
const RELEASES_CN_DIR = "releases-cn";
const RELEASES_EN_DIR = "releases-en";
const LATEST_EN_OUT = "latest-en.json";
const LATEST_NOTES_OUT = "latest-notes.json";
// Optional: the public URL of a previous releases-en.json, so unchanged releases are not translated again.
const EN_CACHE_URL = process.env.CHANGELOG_EN_CACHE_URL || "";
const APP_RELEASE_TAG_PATTERN = /^v[0-9]+[.][0-9]+[.][0-9]+(?:[.-][0-9A-Za-z.-]+)?$/;

const SECTION_MAP = {
  新功能: "added",
  Added: "added",
  改进: "improved",
  Improved: "improved",
  修复: "fixed",
  Fixed: "fixed",
  变更: "changed",
  Changed: "changed",
  移除: "removed",
  Removed: "removed",
};

export async function fetchAllReleases() {
  const releases = [];
  let page = 1;
  while (true) {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=100&page=${page}`, { headers: { Authorization: `token ${GITHUB_TOKEN}`, Accept: "application/vnd.github+json" } });
    if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
    const data = await res.json();
    if (data.length === 0) break;
    releases.push(...data);
    page++;
  }
  return releases;
}

export function stripDownloadSection(body) {
  const markers = ["### 下载安装", "### Download", "### 系统要求", "### System Requirements"];
  let idx = body.length;
  for (const m of markers) {
    const i = body.indexOf(m);
    if (i !== -1 && i < idx) idx = i;
  }
  return body.slice(0, idx).trim();
}

// Strip issue references (closes #xxx) from release notes, keeping contributor credits (contributed by @xxx).
// Handles both standalone closes parentheses and closes fragments mixed into contributed-by parentheses.
function stripIssueRefs(text) {
  return (
    text
      // Drop standalone closes parentheses entirely, e.g. (closes #123) or (closes #123, closes #456)
      .replace(/\s*\(closes #\d+(?:,\s*closes #\d+)*\)/g, "")
      // closes first, contributed by after, e.g. (closes #88, contributed by @xxx) → (contributed by @xxx)
      .replace(/\(closes #\d+,\s*/g, "(")
      // contributed by first, closes after, e.g. (contributed by @xxx, closes #123) → (contributed by @xxx)
      .replace(/,\s*closes #\d+/g, "")
  );
}

// Strip closes # references across the whole releases JSON. English translations reused from the cache come from R2
// and may have been produced by an older script (desc still containing closes #), so clean them once before writing the file.
function stripIssueRefsInReleases(json) {
  for (const release of json.releases || []) {
    if (release.markdown) release.markdown = stripIssueRefs(release.markdown);
    for (const section of release.sections || []) {
      for (const item of section.items || []) {
        if (item.desc) item.desc = stripIssueRefs(item.desc);
      }
    }
  }
  return json;
}

export function parseBody(body) {
  const cleaned = stripDownloadSection(body);
  const sections = [];
  let current = null;

  for (const line of cleaned.split("\n")) {
    const headerMatch = line.match(/^###\s+(.+)/);
    if (headerMatch) {
      const title = headerMatch[1].trim();
      const type = SECTION_MAP[title] || "other";
      current = { type, title, items: [] };
      sections.push(current);
      continue;
    }

    if (!current) continue;

    const itemMatch = line.match(/^-\s+\*\*(.+?)\*\*\s*[—–-]\s*(.+)/);
    if (itemMatch) {
      current.items.push({ title: itemMatch[1].trim(), desc: stripIssueRefs(itemMatch[2].trim()) });
      continue;
    }

    const plainMatch = line.match(/^-\s+(.+)/);
    if (plainMatch) {
      current.items.push({ title: plainMatch[1].trim(), desc: "" });
    }
  }

  return sections.filter((s) => s.items.length > 0);
}

export function buildReleaseSourceHash(release) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        tag: release.tag_name,
        name: release.name || release.tag_name,
        publishedAt: release.published_at || "",
        body: release.body || "",
      }),
    )
    .digest("hex");
}

export function isAppRelease(release) {
  return !release.draft && !release.prerelease && APP_RELEASE_TAG_PATTERN.test(release.tag_name || "");
}

export function buildReleasesJson(releases, now = new Date()) {
  return {
    updatedAt: now.toISOString(),
    releases: releases
      // This repository has independent app, agent, and package release streams.
      .filter(isAppRelease)
      .sort((a, b) => new Date(b.published_at) - new Date(a.published_at))
      .map((r) => ({
        tag: r.tag_name,
        name: r.name || r.tag_name,
        date: r.published_at.slice(0, 10),
        _sourceHash: buildReleaseSourceHash(r),
        markdown: stripIssueRefs(stripDownloadSection(r.body || "")),
        sections: parseBody(r.body || ""),
      })),
  };
}

export function buildChangelogIndex(json) {
  return {
    updatedAt: json.updatedAt,
    releases: json.releases.map(({ tag, name, date }) => ({ tag, name, date })),
  };
}

function writeReleaseFiles(json, directory) {
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  for (const release of json.releases) {
    writeFileSync(resolve(directory, `${release.tag}.json`), JSON.stringify(release, null, 2));
  }
}

function releaseToMarkdown(release) {
  if (release.markdown !== undefined) return release.markdown;

  return release.sections
    .map((s) => {
      const items = s.items.map((i) => (i.desc ? `- **${i.title}** — ${i.desc}` : `- ${i.title}`)).join("\n");
      return `### ${s.title}\n${items}`;
    })
    .join("\n\n");
}

// English notes for the in-app update prompt: take only the latest release (releases are sorted by published_at descending),
// converted to md. version uses the tag (e.g. v0.5.47); the app runs normalize_version and checks it against latest.json's version.
function buildLatestEnNotes(enReleasesJson) {
  const latest = enReleasesJson.releases?.[0];
  if (!latest) return null;
  return {
    version: latest.tag,
    notes: releaseToMarkdown(latest),
  };
}

export function buildLatestReleaseNotes(releases) {
  const latest = releases.filter(isAppRelease).sort((a, b) => new Date(b.published_at) - new Date(a.published_at))[0];
  if (!latest) return null;
  return { version: latest.tag_name, notes: latest.body || "" };
}

export async function fetchCachedEnglish({ cacheUrl = EN_CACHE_URL, fetchImpl = fetch } = {}) {
  if (!cacheUrl) return null;
  try {
    const res = await fetchImpl(cacheUrl, { headers: { Accept: "application/json" } });
    if (!res.ok) {
      console.warn(`English changelog cache unavailable: ${res.status}`);
      return null;
    }
    return await res.json();
  } catch (err) {
    console.warn(`English changelog cache unavailable: ${err.message}`);
    return null;
  }
}

export async function translateToEnglish(cnJson, { cachedEnJson = null, deepseekApiKey = DEEPSEEK_API_KEY, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const cachedByTag = new Map((cachedEnJson?.releases || []).map((release) => [release.tag, release]));
  const enReleases = [];
  let reusedCount = 0;
  let translatedCount = 0;
  let skippedCount = 0;

  // No API key: only reuse the English cache on R2; entries that miss fall back to Chinese to keep the file complete.
  // That way a local run (no key) still produces an English CHANGELOG as long as the R2 cache is fresh; CI with a key uses the normal translation flow.
  if (!deepseekApiKey) {
    console.warn("DEEPSEEK_API_KEY not set, falling back to cached English translations only");
    for (const release of cnJson.releases) {
      const cachedRelease = cachedByTag.get(release.tag);
      if (cachedRelease?._sourceHash === release._sourceHash) {
        enReleases.push({ ...cachedRelease, name: release.name, date: release.date, _sourceHash: release._sourceHash, markdown: cachedRelease.markdown || releaseToMarkdown(cachedRelease) });
        reusedCount++;
      } else {
        enReleases.push(release);
        skippedCount++;
      }
    }
    console.log(`English changelog cache reused ${reusedCount}, skipped ${skippedCount} (no API key)`);
    return { updatedAt: cnJson.updatedAt, releases: enReleases };
  }

  for (const release of cnJson.releases) {
    const cachedRelease = cachedByTag.get(release.tag);
    if (cachedRelease?._sourceHash === release._sourceHash) {
      enReleases.push({
        ...cachedRelease,
        name: release.name,
        date: release.date,
        _sourceHash: release._sourceHash,
        markdown: cachedRelease.markdown || releaseToMarkdown(cachedRelease),
      });
      reusedCount++;
      continue;
    }

    const sectionsText = releaseToMarkdown(release);

    if (!sectionsText.trim()) {
      enReleases.push({ ...release, sections: [], markdown: "" });
      continue;
    }

    const res = await fetchImpl("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${deepseekApiKey}` },
      body: JSON.stringify({
        model: "deepseek-chat",
        messages: [
          {
            role: "system",
            content:
              "You are a technical translator. Translate the following Chinese software changelog to English. Keep the exact markdown format (### headers, - bullet points, **bold** titles, — dashes). Only translate, do not add or remove content. Keep technical terms, product names, and contributor names unchanged.",
          },
          { role: "user", content: sectionsText },
        ],
        temperature: 0.1,
      }),
    });

    if (!res.ok) {
      console.error(`DeepSeek API error for ${release.tag}: ${res.status}`);
      enReleases.push(release);
      continue;
    }

    const data = await res.json();
    const translated = data.choices?.[0]?.message?.content || "";
    const enSections = parseBody(translated);
    enReleases.push({ ...release, sections: enSections.length > 0 ? enSections : release.sections, markdown: enSections.length > 0 ? translated.trim() : release.markdown });
    translatedCount++;

    await sleep(200);
  }

  console.log(`English changelog cache reused ${reusedCount} release(s), translated ${translatedCount} release(s)`);
  return { updatedAt: cnJson.updatedAt, releases: enReleases };
}

async function main() {
  console.log("Fetching releases from GitHub...");
  const releases = await fetchAllReleases();
  console.log(`Found ${releases.length} releases`);

  const cnJson = buildReleasesJson(releases);
  console.log(`Processed ${cnJson.releases.length} non-draft releases`);

  writeFileSync(OUT_CN, JSON.stringify(cnJson, null, 2));
  console.log(`Wrote ${OUT_CN}`);
  writeFileSync(OUT_INDEX_CN, JSON.stringify(buildChangelogIndex(cnJson), null, 2));
  writeReleaseFiles(cnJson, RELEASES_CN_DIR);
  console.log(`Wrote ${OUT_INDEX_CN} and ${RELEASES_CN_DIR}/`);

  const latestNotes = buildLatestReleaseNotes(releases);
  if (latestNotes) {
    writeFileSync(LATEST_NOTES_OUT, JSON.stringify(latestNotes, null, 2));
    console.log(`Wrote ${LATEST_NOTES_OUT}`);
  }

  console.log("Fetching cached English changelog...");
  const cachedEnJson = await fetchCachedEnglish();

  console.log("Translating to English...");
  const enJson = await translateToEnglish(cnJson, { cachedEnJson });
  if (enJson) {
    // English translations reused from the cache may come from old R2 data (desc containing closes # refs), so strip them once
    stripIssueRefsInReleases(enJson);
    writeFileSync(OUT_EN, JSON.stringify(enJson, null, 2));
    console.log(`Wrote ${OUT_EN}`);
    writeFileSync(OUT_INDEX_EN, JSON.stringify(buildChangelogIndex(enJson), null, 2));
    writeReleaseFiles(enJson, RELEASES_EN_DIR);
    console.log(`Wrote ${OUT_INDEX_EN} and ${RELEASES_EN_DIR}/`);

    // English notes for the in-app update prompt (latest release only)
    const latestEn = buildLatestEnNotes(enJson);
    if (latestEn) {
      writeFileSync(LATEST_EN_OUT, JSON.stringify(latestEn, null, 2));
      console.log(`Wrote ${LATEST_EN_OUT}`);
    }
  }

  console.log("Done!");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
