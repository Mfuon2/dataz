import { LandingNav } from "@/components/landing/LandingNav";
import { LandingFooter } from "@/components/landing/LandingFooter";
import { ChangelogRuntime } from "@/components/landing/ChangelogRuntime";
import { changelogDataLang, loadChangelogBootstrap } from "@/lib/changelog";
import { buildMetadata } from "@/lib/metadata";
import type { Metadata } from "next";
import { resolveLang } from "@/lib/i18n";

const i18n = {
  en: {
    title: "Changelog",
    desc: "Track every release — features, improvements, and fixes.",
  },
};

export async function generateMetadata({ params }: { params: Promise<{ lang: string }> }): Promise<Metadata> {
  const { lang } = await params;
  const l = resolveLang(lang);
  const t = i18n[l];

  return buildMetadata({
    title: t.title,
    description: t.desc,
    path: `/${l}/changelog`,
    lang: l,
  });
}

export default async function ChangelogPage({ params }: { params: Promise<{ lang: string }> }) {
  const { lang } = await params;
  const l = resolveLang(lang);
  const t = i18n[l];
  const feed = process.env.NEXT_PUBLIC_CHANGELOG_BASE_URL || process.env.CHANGELOG_BASE_URL;
  const initialData = feed ? await loadChangelogBootstrap(changelogDataLang(l)).catch(() => null) : null;

  return (
    <main className="min-h-screen bg-landing-bg text-landing-ink">
      <LandingNav lang={l} active="changelog" />

      <h1 className="sr-only">{t.title}</h1>

      <div className="max-w-[1400px] mx-auto px-7 pt-28 pb-24 max-[760px]:px-[18px] max-[760px]:pt-24">
        {initialData ? (
          <ChangelogRuntime lang={l} index={initialData.index} initialRelease={initialData.initialRelease} fallbackReleases={initialData.fallbackReleases} />
        ) : (
          <a className="underline" href="https://github.com/Mfuon2/dataz/releases">Read the release notes on GitHub</a>
        )}
      </div>

      <LandingFooter lang={l} />
    </main>
  );
}
