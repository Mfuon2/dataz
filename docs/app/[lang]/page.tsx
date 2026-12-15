import Link from "next/link";
import type { Metadata } from "next";
import { Spotlight } from "@/components/aceternity/Spotlight";
import { Starfield } from "@/components/landing/Starfield";
import { LandingNav } from "@/components/landing/LandingNav";
import { LandingFooter } from "@/components/landing/LandingFooter";
import { InstallTabs } from "@/components/landing/InstallTabs";
import { RevealSection } from "@/components/landing/RevealSection";
import { DatabasePillMarquee } from "@/components/landing/DatabasePillMarquee";
import { databaseSupport } from "@/data/databaseSupport";
import { getAppVersion } from "@/lib/appVersion";
import { fetchLatestReleaseInfo } from "@/lib/latestRelease";
import { buildMetadata, getHtmlLang } from "@/lib/metadata";
import { buildSoftwareApplicationStructuredData, serializeStructuredData } from "@/lib/structuredData";
import { ArrowRight, Bot, Database, FileCode, GitCompare, Network, Search, Shield, Table, Terminal, Zap } from "lucide-react";
import { resolveLang, type DocsLang } from "@/lib/i18n";

const workflows = {
  en: [
    {
      icon: Terminal,
      title: "Write and run SQL",
      desc: "A CodeMirror 6 editor with metadata-aware completion, formatting, history, and selected SQL execution.",
      href: "/en/docs/query-editor",
    },
    {
      icon: Table,
      title: "Browse and edit data",
      desc: "Virtualized grids, inline editing, WHERE/ORDER BY controls, SQL preview, and export tools.",
      href: "/en/docs/data-grid",
    },
    {
      icon: Search,
      title: "Explore schemas",
      desc: "Navigate databases, schemas, tables, columns, indexes, foreign keys, and triggers from a focused sidebar.",
      href: "/en/docs/schema-browser",
    },
    {
      icon: GitCompare,
      title: "Compare and migrate",
      desc: "Schema diff, table import, database export, SQL file execution, and cross-engine data transfer.",
      href: "/en/docs/schema-diff",
    },
  ],
  cn: [
    {
      icon: Terminal,
      title: "编写与执行 SQL",
      desc: "CodeMirror 6 编辑器，支持元数据补全、格式化、查询历史和选中 SQL 执行。",
      href: "/cn/docs/query-editor",
    },
    {
      icon: Table,
      title: "浏览与编辑数据",
      desc: "虚拟滚动表格、行内编辑、WHERE/ORDER BY 控制、SQL 预览和导出工具。",
      href: "/cn/docs/data-grid",
    },
    {
      icon: Search,
      title: "浏览数据库结构",
      desc: "在侧边栏中查看数据库、Schema、表、字段、索引、外键和触发器。",
      href: "/cn/docs/schema-browser",
    },
    {
      icon: GitCompare,
      title: "对比与迁移",
      desc: "Schema 对比、表导入、数据库导出、SQL 文件执行和跨引擎数据传输。",
      href: "/cn/docs/schema-diff",
    },
  ],
};

const capabilities = {
  en: [
    { icon: Database, label: "Native Rust drivers, no JDBC runtime" },
    { icon: Shield, label: "SSH tunnels, encrypted config export, destructive action guards" },
    { icon: Bot, label: "AI assistant plus MCP server for Claude Code, Cursor, and agents" },
    { icon: Network, label: "ER diagrams, schema diff, and field lineage for deeper analysis" },
    { icon: FileCode, label: "CSV, Excel, SQL files, full exports, and cross-engine transfer" },
    { icon: Zap, label: "Desktop app and self-hosted web deployment from the same project" },
  ],
  cn: [
    { icon: Database, label: "Rust 原生驱动，不依赖 JDBC 运行时" },
    { icon: Shield, label: "SSH 隧道、加密配置导出、危险操作确认" },
    { icon: Bot, label: "内置 AI 助手，以及面向 Claude Code、Cursor 的 MCP Server" },
    { icon: Network, label: "ER 图、Schema 对比、字段血缘，覆盖更深层分析场景" },
    { icon: FileCode, label: "CSV、Excel、SQL 文件、完整导出和跨引擎传输" },
    { icon: Zap, label: "桌面应用与自托管 Web 部署来自同一个项目" },
  ],
};

const i18nText = {
  en: {
    heroTitle: "The dataz database IDE",
    heroSubtitle: "Write SQL, explore schemas, and work with data across desktop and self-hosted environments.",
    download: "Download dataz",
    downloadName: "Download dataz",
    readDocs: "Read the docs",
    docsStart: "Start here",
    docsStartDesc: "Install dataz, create your first connection, and learn the main workflow.",
    workflowsTitle: "Core workflows",
    workflowsDesc: "The docs are organized around what you actually do in a database client.",
    supportTitle: "Supports 100+ databases",
    supportDesc: "Connect SQL, NoSQL, vector, time-series, and embedded databases, message queues, and compatible engines in one place.",
    supportLink: "View all",
    capabilitiesTitle: "Built for real database work",
    footerTitle: "Ready to try dataz?",
    footerDesc: "Use the desktop app for local work, or deploy the Docker version for browser-based access.",
    release: "Latest release",
    docker: "Docker setup",
  },
  cn: {
    heroTitle: "dataz 数据库 IDE",
    heroSubtitle: "dataz 将连接管理、SQL 编辑、数据表格、结构工具、AI 助手和自托管访问放进一个轻量产品里。",
    download: "下载 dataz",
    downloadName: "下载 dataz",
    readDocs: "查看文档",
    docsStart: "从这里开始",
    docsStartDesc: "安装 dataz、创建第一个连接，并了解主要工作流。",
    workflowsTitle: "核心工作流",
    workflowsDesc: "文档围绕数据库客户端里的真实任务组织，而不是堆功能清单。",
    supportTitle: "支持100+种数据库",
    supportDesc: "统一连接和管理 SQL、NoSQL、向量、时序、嵌入式数据库、消息队列及兼容引擎。",
    supportLink: "查看全部",
    capabilitiesTitle: "面向真实数据库工作的能力",
    footerTitle: "准备试试 dataz？",
    footerDesc: "本地工作使用桌面版，需要浏览器访问时部署 Docker 版。",
    release: "最新版本",
    docker: "Docker 部署",
  },
};

const landingMeta = {
  en: {
    title: "dataz — Open-source database IDE",
    description: "Manage MySQL, PostgreSQL, SQLite, Redis and 100+ data systems with dataz, a free open-source database client. Desktop, Docker self-hosting, optional AI and MCP.",
  },
  cn: {
    title: "dataz — 开源数据库 IDE",
    description: "dataz 是免费开源的数据库管理工具，支持 MySQL、PostgreSQL、SQLite、Redis 等 100+ 种数据系统，提供 SQL 编辑、可选 AI 助手、MCP 和 Docker 自托管，覆盖 Windows、macOS 与 Linux。",
  },
};

export async function generateMetadata({ params }: { params: Promise<{ lang: string }> }): Promise<Metadata> {
  const { lang } = await params;
  const l = resolveLang(lang);
  const meta = landingMeta[l];

  return buildMetadata({
    title: meta.title,
    description: meta.description,
    path: `/${l}`,
    lang: l,
    ogType: "website",
  });
}

export default async function LandingPage({ params }: { params: Promise<{ lang: string }> }) {
  const { lang } = await params;
  const l = resolveLang(lang);
  const t = i18nText[l];
  const workflowItems = workflows[l];
  const capabilityItems = capabilities[l];
  const appVersion = getAppVersion();
  const initialLatestRelease = await fetchLatestReleaseInfo();
  const initialDownloadVersion = initialLatestRelease?.version ?? appVersion;
  const softwareStructuredData = buildSoftwareApplicationStructuredData(l, initialDownloadVersion);
  return (
    <main className="landing" lang={getHtmlLang(l)}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeStructuredData(softwareStructuredData) }} />
      {/* 漫游星空背景层：铺满整个深色着陆页，克制不抢焦点 */}
      <Starfield />
      {/* Nav */}
      <LandingNav lang={l} active="home" />

      {/* Hero */}
      <section className="landing-hero" aria-labelledby="landing-title">
        <Spotlight />
        <div className="relative z-[1] max-w-[1180px] mx-auto px-7 max-[1040px]:max-w-[920px] max-[760px]:px-[18px]">
          <div className="landing-hero-copy relative z-[6] grid justify-items-center max-w-[900px] mx-auto text-center max-[1040px]:max-w-[760px]">
            <h1 id="landing-title" className="min-w-0 m-0 text-[clamp(36px,4.2vw,56px)] font-[820] leading-[1.06] text-landing-ink whitespace-nowrap max-[760px]:max-w-[12ch] max-[760px]:whitespace-normal max-[760px]:text-balance max-[760px]:text-[clamp(29px,8.7vw,38px)] max-[760px]:leading-[1.08]">
              {t.heroTitle}
            </h1>
            <p className="landing-hero-subtitle min-w-0 mt-5 mx-auto text-[17px] font-[460] leading-[1.8] whitespace-nowrap max-[900px]:max-w-[680px] max-[900px]:whitespace-normal max-[760px]:max-w-[320px] max-[760px]:text-[15px] max-[760px]:leading-[1.68]">{t.heroSubtitle}</p>
            <div className="w-full max-w-[520px] mt-10 mb-14 max-[760px]:mt-7 max-[760px]:mb-9">
              <InstallTabs lang={l} version={initialDownloadVersion} releaseTag={initialLatestRelease?.release_tag} />
            </div>
          </div>
        </div>
      </section>

      {/* Doc start */}
      <RevealSection className="landing-glass-card-green flex items-center justify-between gap-[22px] max-w-[calc(1180px-56px)] mx-auto px-7 py-7 rounded-[10px] max-[760px]:block max-[760px]:mx-[18px] max-[760px]:px-[18px] max-[760px]:py-5">
        <div>
          <h2 className="m-0 text-[25px] font-[720] text-landing-ink">{t.docsStart}</h2>
          <p className="mt-2 text-landing-muted text-sm leading-[1.65]">{t.docsStartDesc}</p>
        </div>
        <Link href={`/${l}/docs/getting-started`} prefetch={false} className="landing-inline-link flex shrink-0 items-center gap-[7px] text-sm font-[650] max-[760px]:mt-4" target="_blank">
          {t.readDocs}
          <ArrowRight size={15} />
        </Link>
      </RevealSection>

      {/* Workflows */}
      <RevealSection className="max-w-[1180px] mx-auto px-7 pt-[70px] pb-1 max-[760px]:px-[18px]">
        <div className="grid grid-cols-[minmax(220px,0.42fr)_minmax(0,0.58fr)] gap-9 items-end mb-[22px] max-[760px]:block">
          <h2 className="m-0 text-[25px] font-[720] text-landing-ink">{t.workflowsTitle}</h2>
          <p className="mt-2 max-w-[650px] text-landing-muted text-sm leading-[1.65] justify-self-end text-right max-[760px]:max-w-none max-[760px]:text-left">{t.workflowsDesc}</p>
        </div>
        <div className="landing-workflow-grid grid grid-cols-4 rounded-[10px] overflow-hidden max-[1040px]:grid-cols-2 max-[760px]:grid-cols-2 max-[360px]:grid-cols-1">
          {workflowItems.map((item, i) => (
            <Link key={item.title} href={item.href} prefetch={false} className={`landing-workflow-card min-h-[250px] p-6 border-r border-r-landing-line max-[760px]:min-h-0 max-[760px]:p-[18px] ${i === workflowItems.length - 1 ? "border-r-0" : ""}`} target="_blank" data-stagger>
              <item.icon size={20} className="text-landing-blue" />
              <h3 className="mt-[18px] text-base font-bold">{item.title}</h3>
              <p className="mt-2.5 text-landing-muted text-[13px] leading-[1.62]">{item.desc}</p>
              <span className="inline-flex items-center gap-1.5 mt-[18px] text-landing-ink text-[13px] font-[650]">
                {t.readDocs}
                <ArrowRight size={14} />
              </span>
            </Link>
          ))}
        </div>
      </RevealSection>

      {/* Database support */}
      <RevealSection className="relative max-w-[1180px] mx-auto px-7 pt-[70px] pb-1 max-[760px]:px-[18px]">
        <div className="grid grid-cols-[minmax(260px,0.28fr)_minmax(0,0.72fr)] gap-9 items-end mb-[30px] max-[760px]:block">
          <h2 className="m-0 text-[25px] font-[720] text-landing-ink">{t.supportTitle}</h2>
          <div className="flex items-center justify-end gap-5 justify-self-end max-w-[760px] text-right max-[760px]:block max-[760px]:max-w-none max-[760px]:text-left">
            <p className="m-0 text-landing-muted text-sm leading-[1.65]">{t.supportDesc}</p>
            <Link href={`/${l}/databases`} prefetch={false} className="landing-inline-link inline-flex shrink-0 items-center gap-[7px] text-sm font-[650] max-[760px]:mt-3">
              {t.supportLink}
              <ArrowRight size={15} />
            </Link>
          </div>
        </div>
        <DatabasePillMarquee items={databaseSupport.filter((db) => !db.href)} />
      </RevealSection>

      {/* Capabilities */}
      <RevealSection className="max-w-[1180px] mx-auto px-7 pt-[70px] pb-1 max-[760px]:px-[18px]">
        <div className="grid grid-cols-[minmax(220px,0.42fr)_minmax(0,0.58fr)] gap-9 items-end mb-[22px] max-[760px]:block">
          <h2 className="m-0 text-[25px] font-[720] text-landing-ink">{t.capabilitiesTitle}</h2>
        </div>
        <div className="grid grid-cols-3 gap-2.5 max-[1040px]:grid-cols-2 max-[760px]:grid-cols-2 max-[760px]:mt-[18px] max-[360px]:grid-cols-1">
          {capabilityItems.map((item) => (
            <div key={item.label} className="landing-capability flex items-center gap-2.5 min-h-[72px] rounded-lg px-[15px] py-3.5 max-[760px]:min-h-[62px] max-[760px]:px-3" data-stagger>
              <item.icon size={18} className="shrink-0 text-landing-blue" />
              <span className="text-landing-ink text-[13px] font-[560] leading-[1.45]">{item.label}</span>
            </div>
          ))}
        </div>
      </RevealSection>

      {/* Final CTA */}
      <RevealSection className="flex items-center justify-between gap-6 max-w-[1180px] mx-auto px-7 border border-landing-line rounded-[10px] bg-landing-panel mt-[72px] mb-14 py-[30px] max-[760px]:block max-[760px]:px-[18px]">
        <div>
          <h2 className="m-0 text-[25px] font-[720] text-landing-ink">{t.footerTitle}</h2>
          <p className="mt-2 text-landing-muted text-sm leading-[1.65]">{t.footerDesc}</p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap justify-end max-[760px]:mt-[18px]">
          <Link href="https://github.com/Mfuon2/dataz/releases" target="_blank" className="landing-final-link inline-flex items-center justify-center min-h-[42px] rounded-[7px] px-[15px] text-sm font-[650]">
            {t.release}
          </Link>
          <Link href={`/${l}/docs/getting-started#docker`} prefetch={false} target="_blank" className="landing-final-link inline-flex items-center justify-center min-h-[42px] rounded-[7px] px-[15px] text-sm font-[650]">
            {t.docker}
          </Link>
        </div>
      </RevealSection>

      <LandingFooter lang={l} />
    </main>
  );
}
