"use client";

import { marked, Renderer } from "marked";
import type { ChangelogIndexEntry, ChangelogRelease } from "@/lib/changelog";
import { Tag } from "lucide-react";
import type { DocsLang } from "@/lib/i18n";

const sectionLabels: Record<string, Record<string, string>> = {
  added: { en: "New Features", },
  improved: { en: "Improvements", },
  fixed: { en: "Bug Fixes", },
  changed: { en: "Changes", },
  removed: { en: "Removed", },
};

const listText: Record<DocsLang, { publishedOn: string; download: string; seeGitHub: string; loading: string; releaseList: string; versions: string; content: string; tocTitle: (tag: string) => string; tocSubtitle: string; currentContents: string }> = {
  en: {
    publishedOn: "Published on",
    download: "Download",
    seeGitHub: "See GitHub Release for details",
    loading: "Loading release…",
    releaseList: "Release list",
    versions: "Versions",
    content: "Changelog content",
    tocTitle: (tag) => `In ${tag}`,
    tocSubtitle: "Release contents",
    currentContents: "Current release contents",
  },
};


const sectionTypeByTitle: Record<string, string> = {
  Added: "added",
  Improved: "improved",
  Fixed: "fixed",
  Changed: "changed",
  Removed: "removed",
};

const DATE_LOCALE: Record<DocsLang, string> = { en: "en-US", };

function formatDate(dateStr: string, lang: DocsLang) {
  const date = new Date(dateStr);

  return date.toLocaleDateString(DATE_LOCALE[lang], { year: "numeric", month: "long", day: "numeric" });
}

function releaseId(tag: string) {
  return `changelog-release-${tag.replace(/[^a-zA-Z0-9-]/g, "-")}`;
}

function sectionId(tag: string, sectionIndex: number) {
  return `${releaseId(tag)}-section-${sectionIndex}`;
}

function releaseToMarkdown(release: ChangelogRelease) {
  return release.sections
    .map((section) => {
      const items = section.items.map((item) => (item.desc ? `- **${item.title}** — ${item.desc}` : `- ${item.title}`)).join("\n");
      return `### ${section.title}\n${items}`;
    })
    .join("\n\n");
}




const ATTRIBUTION_HINT = /contributed by|\b(?:PR|closes|refs|fixes)\b|^commit\b|@[\w.-]+|^#\d/i;

function stripTrailingAttribution(line: string) {
  let out = line.trimEnd();
  for (;;) {
    if (!out.endsWith(")")) break;
    let depth = 0;
    let start = -1;
    for (let i = out.length - 1; i >= 0; i--) {
      if (out[i] === ")") depth++;
      else if (out[i] === "(" && --depth === 0) {
        start = i;
        break;
      }
    }
    if (start < 1 || !ATTRIBUTION_HINT.test(out.slice(start + 1, -1))) break;
    out = out.slice(0, start).trimEnd();
  }

  return out.replace(/[ \t]*[—–]$/, "");
}

function releaseDisplayMarkdown(release: ChangelogRelease) {
  return (release.markdown || releaseToMarkdown(release))
    .split("\n")
    .map(stripTrailingAttribution)
    .join("\n");
}

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function renderMarkdown(release: ChangelogRelease) {
  const renderer = new Renderer();
  let headingIndex = 0;

  renderer.heading = ({ tokens, depth }) => {
    const text = renderer.parser.parseInline(tokens);
    const id = depth === 3 ? ` id="${sectionId(release.tag, headingIndex++)}"` : "";
    return `<h${depth}${id}>${text}</h${depth}>`;
  };
  renderer.html = ({ text }) => escapeHtml(text);

  return marked.parse(releaseDisplayMarkdown(release), { gfm: true, renderer }) as string;
}


function buildTocEntries(release: ChangelogRelease, lang: DocsLang) {
  const markdown = releaseDisplayMarkdown(release);
  const titles: string[] = [];
  let inFence = false;

  for (const line of markdown.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const headingMatch = line.match(/^###\s+(.+)/);
    if (headingMatch) titles.push(headingMatch[1].trim());
  }

  return titles.map((title, index) => ({
    id: sectionId(release.tag, index),
    label: sectionLabels[sectionTypeByTitle[title] ?? ""]?.[lang] || title,
  }));
}

function ReleaseCard({ release, lang, isLoading, errorMessage }: { release: ChangelogRelease | null; lang: DocsLang; isLoading: boolean; errorMessage?: string }) {
  const text = listText[lang];

  if (!release) {
    return (
      <section className="changelog-release changelog-release-loading" aria-busy="true">
        <div className="changelog-loading-inner">
          <span>{errorMessage || (isLoading ? text.loading : text.seeGitHub)}</span>
        </div>
      </section>
    );
  }

  return (


    <section id={releaseId(release.tag)} className="changelog-release">
      <div className="changelog-release-body py-12 max-[760px]:py-8">
        <div className="flex items-center justify-between gap-4 mb-8 max-[760px]:items-start max-[760px]:flex-wrap max-[760px]:mb-6">
          <div className="flex items-center gap-4 max-[760px]:flex-wrap max-[760px]:gap-2.5">
            <span className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-[rgba(173,176,182,0.25)] text-sm font-semibold text-[#e4e7ea]">
              <Tag size={13} className="text-[#6ea8ff]" />
              {release.tag.replace(/^v/, "")}
            </span>
            <span className="text-[15px] text-[#71717a] max-[760px]:text-[13px]">
              {text.publishedOn} {formatDate(release.date, lang)}
            </span>
          </div>
          <a href={`https://github.com/Mfuon2/dataz/releases/tag/${release.tag}`} target="_blank" rel="noopener noreferrer" className="flex min-h-9 items-center px-4 rounded-full border border-[rgba(173,176,182,0.25)] text-sm text-[#e4e7ea] hover:border-[rgba(173,176,182,0.4)] transition-colors">
            {text.download}
          </a>
        </div>

        <div className="changelog-markdown" dangerouslySetInnerHTML={{ __html: renderMarkdown(release) }} />
      </div>
    </section>
  );
}

export function ChangelogList({ releaseIndex, selectedTag, release, lang, isLoading, errorMessage, onSelectRelease }: { releaseIndex: ChangelogIndexEntry[]; selectedTag: string; release: ChangelogRelease | null; lang: DocsLang; isLoading: boolean; errorMessage?: string; onSelectRelease: (tag: string) => void }) {
  const t = listText[lang];
  const activeTag = release?.tag || selectedTag || releaseIndex[0]?.tag;
  const tocEntries = release ? buildTocEntries(release, lang) : [];

  return (
    <div className="changelog-shell">
      <aside className="changelog-sidebar changelog-sidebar-left" aria-label={t.releaseList}>
        <div className="changelog-sidebar-inner">
          <div className="changelog-sidebar-title">
            <Tag size={18} strokeWidth={1.8} />
            <span>{t.versions}</span>
          </div>
          <nav className="changelog-version-list">
            {releaseIndex.map((entry) => (
              <button key={entry.tag} type="button" className={`changelog-version-link${entry.tag === selectedTag ? " is-active" : ""}`} onClick={() => onSelectRelease(entry.tag)} aria-current={entry.tag === selectedTag ? "page" : undefined}>
                <span>{entry.tag}</span>
              </button>
            ))}
          </nav>
        </div>
      </aside>

      <section className="changelog-content" aria-label={t.content}>
        <ReleaseCard release={release} lang={lang} isLoading={isLoading} errorMessage={errorMessage} />
      </section>

      {release && tocEntries.length > 0 && (
        <aside className="changelog-sidebar changelog-sidebar-right" aria-label={t.currentContents}>
          <div className="changelog-sidebar-inner">
            <p className="changelog-toc-title">{t.tocTitle(activeTag)}</p>
            <p className="changelog-toc-subtitle">{t.tocSubtitle}</p>
            <nav className="changelog-toc-list">
              {tocEntries.map((entry) => (
                <a key={entry.id} href={`#${entry.id}`}>
                  {entry.label}
                </a>
              ))}
            </nav>
          </div>
        </aside>
      )}
    </div>
  );
}
