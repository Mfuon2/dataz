import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowUpRight, Database, Globe2, Network, ShieldCheck } from "lucide-react";
import { LandingFooter } from "@/components/landing/LandingFooter";
import { LandingNav } from "@/components/landing/LandingNav";
import { resolveLang } from "@/lib/i18n";
import { buildMetadata } from "@/lib/metadata";

const copy = {
  en: {
    metadataTitle: "Privacy Policy",
    metadataDescription: "How the dataz application and Dataz documentation handle local data, optional network features, website analytics, support submissions, retention, and security.",
    eyebrow: "Privacy",
    title: "Privacy Policy",
    lead: "dataz is local-first. The application does not require a dataz cloud account, and the project maintainers do not receive your database contents or credentials by default.",
    effectiveLabel: "Effective date",
    effectiveDate: "September 27, 2026",
    updatedLabel: "Last updated",
    updatedDate: "September 27, 2026",
    highlights: [
      {
        title: "Local by default",
        description: "Application settings, saved SQL, connection definitions, and protected secrets stay in the dataz data directory you control.",
      },
      {
        title: "Network access is contextual",
        description: "dataz contacts databases and optional services only as required by the connections and features you configure or use.",
      },
      {
        title: "Website data is separate",
        description: "Website analytics, GitHub sign-in, and support submissions are described separately from data stored by your dataz installation.",
      },
    ],
    contentsLabel: "On this page",
    sections: [
      ["scope", "Scope"],
      ["application-data", "Application data"],
      ["network", "Network activity"],
      ["website", "Website services"],
      ["retention", "Retention and deletion"],
      ["security", "Security"],
      ["changes", "Changes and contact"],
    ],
    scopeTitle: "Scope and responsibility",
    scopeParagraphs: [
      "This policy covers the official dataz application, including desktop, Web, Docker, and NAS distributions, and the Dataz documentation website operated for the dataz project.",
      "When you self-host dataz, you or your organization controls the deployment, users, databases, backups, and access policies. The dataz project is normally not the controller or processor of data stored inside that deployment.",
      "A database, AI provider, synchronization service, identity provider, plugin source, application store, or other third party you choose has its own terms and privacy practices.",
    ],
    applicationTitle: "Data stored by the dataz application",
    applicationIntro: "dataz stores the information needed to provide the features you enable. Depending on how you use it, this can include:",
    applicationBullets: [
      "Database connection definitions, application preferences, saved SQL, query-related workspace state, and backup metadata.",
      "Plugin settings, AI provider settings, SSH tunnel settings, and WebDAV or code-hosting synchronization settings.",
      "Credentials such as passwords, tokens, and private-key passphrases when you choose to save them.",
    ],
    applicationClosing: "Sensitive fields are protected by the dataz Secret Store before they are written to the application database. On Web, Docker, and NAS deployments, the encryption key and database are part of the same data-directory recovery unit. Anyone who can copy the complete application data volume may be able to copy both, so operating-system permissions, NAS access controls, and backup security remain important.",
    networkTitle: "When the application uses the network",
    networkIntro: "Not every installation uses every service below. Network requests occur when a configured feature needs them, or when you explicitly invoke that feature.",
    networkColumns: ["Feature", "Destination and possible data"],
    networkRows: [
      ["Database connections", "The database or data-service endpoint you configure. Protocol traffic can include credentials, queries, metadata, and returned data."],
      ["AI assistance", "The AI provider or compatible endpoint you select. Requests can include your prompt and the SQL, schema, error, selection, or other context needed for the requested task."],
      ["Synchronization", "The WebDAV, GitHub, or Gitee service you configure. dataz sends the synchronization package and the authentication information required by that service."],
      ["Plugins, drivers, and updates", "Official or user-configured download sources. Requests can reveal ordinary network metadata and the version, platform, package, plugin, or driver being requested."],
      ["OAuth and external authentication", "The identity provider required by the database or service you choose. The exchanged identity and tokens follow that provider's protocol and policy."],
    ],
    networkClosing: "dataz does not control how a destination service retains or uses data. Review the destination, minimize the context you send, use TLS where available, and do not send sensitive production data to a service you do not trust.",
    websiteTitle: "Data handled by the documentation site",
    websiteItems: [
      {
        title: "Website hosting",
        description: "The hosting service may process request information such as IP address, user agent, referrer, requested page, and timestamp.",
      },
      {
        title: "GitHub sign-in",
        description: "If you choose GitHub sign-in for a website feature, GitHub authenticates you and the site reads your GitHub login, avatar URL, and profile URL. The temporary OAuth access token is discarded after that public identity is read. A signed session cookie can remain for up to seven days.",
      },
      {
        title: "Issue drafting and submission",
        description: "The issue form sends the description and any screenshots you provide to the configured AI service to prepare a draft. A draft is kept for about 30 minutes, the anonymous issue session for up to 24 hours, and rate-limit records for about one hour. Nothing is published until you review and confirm the draft.",
      },
      {
        title: "Public support content",
        description: "After confirmation, the issue title, body, and uploaded images become public on GitHub and associated public image hosting. Do not submit passwords, tokens, private keys, connection strings, unredacted logs, customer data, or other confidential or personal information.",
      },
    ],
    retentionTitle: "Retention, export, and deletion",
    retentionParagraphs: [
      "Application data remains in the data directory, system credential store, configured synchronization destination, and backups until you or the system administrator removes it. Deleting a connection or configuration does not automatically erase independent backups or copies already synchronized to a third party.",
      "You can delete application records through dataz and remove the application data directory when uninstalling. Export anything you need before deletion. For fnOS and other application stores, the final removal behavior also depends on the choices and rules presented by that platform.",
      "Short-lived website authentication, draft, and rate-limit records expire as described above. Published GitHub Issues and images follow GitHub and hosting retention rules and may remain in caches, forks, notifications, or archives even after a deletion request. Operational logs and analytics data are retained according to the current hosting and analytics configuration for security, abuse prevention, and maintenance.",
    ],
    securityTitle: "Security boundaries",
    securityParagraphs: [
      "dataz uses safeguards such as encrypted secret storage, signed packages, sandboxing for supported plugin paths, and authenticated website sessions where applicable. No system can guarantee absolute security.",
      "Protect the device and data directory, restrict network exposure, use strong dataz and database credentials, keep dataz and its dependencies updated, verify third-party endpoints, and secure exported or synchronized data. If you operate dataz for other people, you are responsible for appropriate access control, notices, and legal compliance.",
    ],
    changesTitle: "Policy changes and contact",
    changesParagraphs: [
      "We may update this policy when dataz features, website services, or legal requirements change. The effective date at the top identifies the current version. Material changes should be reflected in the project website or release materials.",
      "For privacy or security questions, contact the dataz maintainers through the GitHub support channel. Do not include sensitive information in a public Issue; ask for an appropriate private contact path first if the request itself contains confidential details.",
    ],
    contactLabel: "Open the dataz support channel",
    closing: "This policy describes the official dataz project. A distributor or organization offering its own dataz service may provide additional terms that also apply.",
  },
} as const;

function Paragraphs({ items }: { items: readonly string[] }) {
  return (
    <div className="grid gap-4 text-[15px] leading-7 text-landing-muted">
      {items.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
    </div>
  );
}

function PolicySection({ id, number, title, children }: { id: string; number: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 border-t border-landing-line py-10 first:border-t-0 first:pt-0">
      <div className="mb-5 flex items-start gap-4">
        <span className="mt-0.5 inline-flex h-7 min-w-7 items-center justify-center rounded-full border border-[color-mix(in_srgb,var(--color-landing-sky)_32%,transparent)] bg-[color-mix(in_srgb,var(--color-landing-sky)_8%,transparent)] px-2 text-[11px] font-[750] tracking-[0.08em] text-landing-sky">
          {number}
        </span>
        <h2 className="text-[clamp(1.25rem,2.4vw,1.6rem)] font-[760] tracking-[-0.025em] text-landing-ink">{title}</h2>
      </div>
      {children}
    </section>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ lang: string }> }): Promise<Metadata> {
  const { lang } = await params;
  const locale = resolveLang(lang);
  const t = copy[locale];

  return buildMetadata({
    title: t.metadataTitle,
    description: t.metadataDescription,
    path: `/${locale}/privacy`,
    lang: locale,
  });
}

export default async function PrivacyPage({ params }: { params: Promise<{ lang: string }> }) {
  const { lang } = await params;
  const locale = resolveLang(lang);
  const t = copy[locale];

  return (
    <main className="min-h-screen bg-landing-bg text-landing-ink">
      <LandingNav lang={locale} active="privacy" />

      <div className="mx-auto max-w-[1180px] px-7 pb-24 pt-32 max-[760px]:px-[18px] max-[760px]:pb-16 max-[760px]:pt-24">
        <header className="max-w-[900px]">
          <div className="mb-7 inline-flex items-center gap-2 rounded-full border border-landing-line bg-landing-soft px-3 py-1.5 text-[11px] font-[720] uppercase tracking-[0.16em] text-landing-sky">
            <ShieldCheck size={14} aria-hidden="true" />
            {t.eyebrow}
          </div>
          <h1 className="max-w-[760px] text-[clamp(2.6rem,7vw,5.4rem)] font-[840] leading-[0.94] tracking-[-0.065em] text-landing-ink">{t.title}</h1>
          <p className="mt-7 max-w-[780px] text-[clamp(1.05rem,2.2vw,1.3rem)] leading-[1.7] text-landing-muted">{t.lead}</p>
          <dl className="mt-8 flex flex-wrap gap-x-8 gap-y-3 border-l-2 border-[color-mix(in_srgb,var(--color-landing-sky)_62%,transparent)] pl-5 text-sm">
            <div className="flex gap-2">
              <dt className="text-landing-muted">{t.effectiveLabel}</dt>
              <dd className="font-[650] text-landing-ink">{t.effectiveDate}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-landing-muted">{t.updatedLabel}</dt>
              <dd className="font-[650] text-landing-ink">{t.updatedDate}</dd>
            </div>
          </dl>
        </header>

        <div className="mt-14 grid gap-4 md:grid-cols-3">
          {t.highlights.map((item, index) => {
            const Icon = [Database, Network, Globe2][index];
            return (
              <div key={item.title} className="rounded-2xl border border-landing-line bg-landing-panel p-6">
                <Icon size={20} aria-hidden="true" className="text-landing-sky" />
                <h2 className="mt-5 text-[15px] font-[720] text-landing-ink">{item.title}</h2>
                <p className="mt-2 text-[13px] leading-6 text-landing-muted">{item.description}</p>
              </div>
            );
          })}
        </div>

        <div className="mt-20 grid grid-cols-[220px_minmax(0,1fr)] items-start gap-14 max-[900px]:grid-cols-1 max-[900px]:gap-10 max-[900px]:mt-14">
          <aside className="sticky top-24 rounded-2xl border border-landing-line bg-landing-panel p-5 max-[900px]:static">
            <p className="text-[11px] font-[720] uppercase tracking-[0.14em] text-landing-muted">{t.contentsLabel}</p>
            <nav aria-label={t.contentsLabel} className="mt-3 grid gap-0.5 max-[900px]:grid-cols-2 max-[520px]:grid-cols-1">
              {t.sections.map(([id, label], index) => (
                <a key={id} href={`#${id}`} className="flex min-h-10 items-center gap-3 rounded-lg px-2 text-[13px] text-landing-muted transition-colors hover:bg-landing-soft hover:text-landing-ink">
                  <span className="font-mono text-[10px] text-landing-sky">{String(index + 1).padStart(2, "0")}</span>
                  <span>{label}</span>
                </a>
              ))}
            </nav>
          </aside>

          <div className="min-w-0 max-w-[780px]">
            <PolicySection id="scope" number="01" title={t.scopeTitle}>
              <Paragraphs items={t.scopeParagraphs} />
            </PolicySection>

            <PolicySection id="application-data" number="02" title={t.applicationTitle}>
              <p className="text-[15px] leading-7 text-landing-muted">{t.applicationIntro}</p>
              <ul className="mt-5 grid gap-3 text-[15px] leading-7 text-landing-muted">
                {t.applicationBullets.map((item) => (
                  <li key={item} className="flex gap-3">
                    <span aria-hidden="true" className="mt-[11px] size-1.5 shrink-0 rounded-full bg-landing-sky" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-5 text-[15px] leading-7 text-landing-muted">{t.applicationClosing}</p>
            </PolicySection>

            <PolicySection id="network" number="03" title={t.networkTitle}>
              <p className="text-[15px] leading-7 text-landing-muted">{t.networkIntro}</p>
              <div className="mt-6 overflow-hidden rounded-2xl border border-landing-line">
                <div className="grid grid-cols-[180px_minmax(0,1fr)] gap-5 border-b border-landing-line bg-landing-soft px-5 py-3 text-[11px] font-[720] uppercase tracking-[0.12em] text-landing-muted max-[620px]:hidden">
                  <span>{t.networkColumns[0]}</span>
                  <span>{t.networkColumns[1]}</span>
                </div>
                {t.networkRows.map(([feature, description]) => (
                  <div key={feature} className="grid grid-cols-[180px_minmax(0,1fr)] gap-5 border-b border-landing-line px-5 py-5 last:border-b-0 max-[620px]:grid-cols-1 max-[620px]:gap-2">
                    <strong className="text-[14px] font-[680] text-landing-ink">{feature}</strong>
                    <p className="text-[14px] leading-6 text-landing-muted">{description}</p>
                  </div>
                ))}
              </div>
              <p className="mt-5 text-[15px] leading-7 text-landing-muted">{t.networkClosing}</p>
            </PolicySection>

            <PolicySection id="website" number="04" title={t.websiteTitle}>
              <div className="grid gap-4">
                {t.websiteItems.map((item) => (
                  <div key={item.title} className="rounded-xl border border-landing-line bg-landing-panel px-5 py-5">
                    <h3 className="text-[14px] font-[700] text-landing-ink">{item.title}</h3>
                    <p className="mt-2 text-[14px] leading-6 text-landing-muted">{item.description}</p>
                  </div>
                ))}
              </div>
            </PolicySection>

            <PolicySection id="retention" number="05" title={t.retentionTitle}>
              <Paragraphs items={t.retentionParagraphs} />
            </PolicySection>

            <PolicySection id="security" number="06" title={t.securityTitle}>
              <Paragraphs items={t.securityParagraphs} />
            </PolicySection>

            <PolicySection id="changes" number="07" title={t.changesTitle}>
              <Paragraphs items={t.changesParagraphs} />
              <Link href="https://github.com/Mfuon2/dataz/issues/new/choose" target="_blank" rel="noopener noreferrer" className="mt-6 inline-flex min-h-11 items-center gap-2 rounded-lg border border-landing-line bg-landing-panel px-4 text-[13px] font-[680] text-landing-ink transition-colors hover:border-[color-mix(in_srgb,var(--color-landing-blue)_62%,transparent)]">
                {t.contactLabel}
                <ArrowUpRight size={15} aria-hidden="true" />
              </Link>
              <p className="mt-8 border-l border-landing-line pl-5 text-[13px] leading-6 text-landing-muted">{t.closing}</p>
            </PolicySection>
          </div>
        </div>
      </div>

      <LandingFooter lang={locale} />
    </main>
  );
}
