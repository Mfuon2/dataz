import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { generateSitemap, readHtmlPages, SITE_URL } from "./seo.mjs";

const outputDirectory = resolve(import.meta.dirname, "../out");
const pages = await readHtmlPages(outputDirectory);
await writeFile(resolve(outputDirectory, "sitemap.xml"), generateSitemap(pages));
const robotsPath = resolve(outputDirectory, "robots.txt");
const robots = (await readFile(robotsPath, "utf8")).trimEnd();
await writeFile(robotsPath, `${robots}\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
console.log(`sitemap.xml generated with ${pages.filter((page) => page.indexable).length} canonical URLs.`);
