import { DriversClient } from "./DriversClient";
import { fetchAgentDownloadCatalogWithRegistry } from "@/lib/agentRegistrySource";
import { buildMetadata } from "@/lib/metadata";
import type { Metadata } from "next";
import { resolveLang } from "@/lib/i18n";

const pageMeta = {
  en: {
    title: "Offline Driver Downloads",
    description: "Download dataz offline driver bundles, database drivers, and JRE packages for air-gapped environments across macOS, Linux, and Windows.",
  },
};

export async function generateMetadata({ params }: { params: Promise<{ lang: string }> }): Promise<Metadata> {
  const { lang } = await params;
  const l = resolveLang(lang);
  const meta = pageMeta[l];

  return buildMetadata({
    title: meta.title,
    description: meta.description,
    path: `/${l}/drivers`,
    lang: l,
    ogType: "website",
  });
}

export default async function DriversPage() {
  const source = await fetchAgentDownloadCatalogWithRegistry();
  if (!source) {
    return (
      <main className="mx-auto max-w-4xl px-6 py-16">
        <h1 className="text-3xl font-semibold">Offline Driver Downloads</h1>
        <p className="mt-4">The driver catalog is currently unavailable. Check <a className="underline" href="https://github.com/Mfuon2/dataz/releases">Dataz Releases</a> for driver packages.</p>
      </main>
    );
  }
  return <DriversClient initialCatalog={source.catalog} initialRegistry={source.registry} />;
}
