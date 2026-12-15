import type { Metadata } from "next";
import { LandingNav } from "@/components/landing/LandingNav";
import { LandingFooter } from "@/components/landing/LandingFooter";
import { resolveLang } from "@/lib/i18n";
import { buildMetadata } from "@/lib/metadata";

const copy = {
  en: {
    title: "dataz community",
    description: "Report bugs, propose features, and contribute to the dataz database IDE on GitHub.",
    issues: "Report a bug or request a feature",
    contribute: "Read the contribution guide",
  },
  cn: {
    title: "dataz 社区",
    description: "在 GitHub 上反馈问题、提出功能建议，或参与 dataz 数据库 IDE 的开发。",
    issues: "报告问题或提出功能建议",
    contribute: "阅读贡献指南",
  },
};

type PageProps = { params: Promise<{ lang: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const lang = resolveLang((await params).lang);
  return buildMetadata({ ...copy[lang], lang, path: `/${lang}/community` });
}

export default async function CommunityPage({ params }: PageProps) {
  const lang = resolveLang((await params).lang);
  const text = copy[lang];

  return (
    <main className="landing">
      <LandingNav lang={lang} active="community" />
      <section className="mx-auto max-w-3xl px-6 py-24">
        <h1 className="text-4xl font-bold text-landing-ink">{text.title}</h1>
        <p className="mt-4 text-landing-muted">{text.description}</p>
        <ul className="mt-6 space-y-3">
          <li>
            <a className="landing-inline-link" href="https://github.com/Mfuon2/dataz/issues">{text.issues}</a>
          </li>
          <li>
            <a className="landing-inline-link" href={`/${lang}/docs/contributing`}>{text.contribute}</a>
          </li>
        </ul>
      </section>
      <LandingFooter lang={lang} />
    </main>
  );
}
