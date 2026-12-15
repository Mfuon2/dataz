import type { Metadata } from "next";

import { SITE_URL } from "./siteUrl.mjs";

export { SITE_URL };
export const SITE_NAME = "dataz";
export const DEFAULT_DESCRIPTION = "dataz is an open-source database IDE for writing SQL, exploring schemas, and working with data on the desktop or in a self-hosted browser workspace.";

const LOCALE_MAP: Record<string, string> = {
  en: "en_US",
  cn: "zh_CN",
};

const HTML_LANG_MAP: Record<string, string> = {
  en: "en",
  cn: "zh-CN",
};

export function getHtmlLang(lang: string): string {
  return HTML_LANG_MAP[lang] ?? "en";
}

function swapLang(path: string, to: string): string {
  return path.replace(/^\/(en|cn)(?=\/|$)/, `/${to}`);
}

interface BuildMetadataParams {
  title: string;
  description: string;
  path: string;
  lang: string;
  ogType?: "website" | "article";
  images?: string[];
  lastModified?: Date;
  markdownPath?: string;
}

export function buildMetadata({ title, description, path, lang, ogType = "website", images, lastModified, markdownPath }: BuildMetadataParams): Metadata {
  const normalizedPath = path.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  const canonical = `${SITE_URL}${normalizedPath}`;
  const locale = LOCALE_MAP[lang] ?? "en_US";

  const base: Metadata = {
    title,
    description,
    alternates: {
      canonical,
      languages: {
        en: `${SITE_URL}${swapLang(normalizedPath, "en")}`,
        "zh-CN": `${SITE_URL}${swapLang(normalizedPath, "cn")}`,
        "x-default": `${SITE_URL}${swapLang(normalizedPath, "en")}`,
      },
      ...(markdownPath ? { types: { "text/markdown": `${SITE_URL}${markdownPath}` } } : {}),
    },
    robots: {
      index: true,
      follow: true,
      googleBot: { index: true, follow: true, "max-image-preview": "large", "max-snippet": -1, "max-video-preview": -1 },
    },
    openGraph: {
      title,
      description,
      url: canonical,
      siteName: SITE_NAME,
      type: ogType,
      locale,
      alternateLocale: Object.values(LOCALE_MAP).filter((alternate) => alternate !== locale),
      ...(images?.length ? { images } : {}),
    },
    twitter: {
      card: images?.length ? "summary_large_image" : "summary",
      title,
      description,
      ...(images?.length ? { images } : {}),
    },
    ...(images?.length ? { other: { "og:image:alt": title } } : {}),
  };

  if (lastModified) {
    base.other = { ...base.other, "article:modified_time": lastModified.toISOString() };
  }

  return base;
}
