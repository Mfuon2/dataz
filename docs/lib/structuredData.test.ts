import assert from "node:assert/strict";
import { test } from "vitest";
import { SITE_URL } from "./siteUrl.mjs";

import { buildDocStructuredData, buildSiteStructuredData, buildSoftwareApplicationStructuredData, serializeStructuredData } from "./structuredData";

test("site structured data does not advertise a nonexistent search route", () => {
  const [website, organization] = buildSiteStructuredData();

  assert.equal(website["@type"], "WebSite");
  assert.equal("potentialAction" in website, false);
  assert.equal(organization["@id"], `${SITE_URL}/#organization`);
});

test("software structured data stays localized and versioned", () => {
  const english = buildSoftwareApplicationStructuredData("en", "0.5.71");

  assert.equal(english.applicationCategory, "DeveloperApplication");
  assert.equal(english.softwareVersion, "0.5.71");
  assert.equal(english.inLanguage, "en");
  assert.match(english.description, /database IDE/);
  assert.equal(english.license, "https://github.com/Mfuon2/dataz/blob/stable/LICENSE");
});

test("documentation breadcrumbs use localized titles and real documentation roots", () => {
  const [breadcrumb, article] = buildDocStructuredData("en", "Getting started", "Connect to a database", "/en/docs/getting-started");
  assert.equal(breadcrumb.itemListElement?.[0].name, "Home");
  assert.equal(breadcrumb.itemListElement?.[1].item, `${SITE_URL}/en/docs/what-is-dataz`);
  assert.equal(breadcrumb.itemListElement?.[2].name, "Getting started");
  assert.equal(article.mainEntityOfPage, `${SITE_URL}/en/docs/getting-started`);
  assert.equal(buildDocStructuredData("en", "Docs", "Documentation", "/en/docs/what-is-dataz")[0].itemListElement?.length, 2);
});

test("JSON-LD cannot break out of its script element", () => {
  const value = { headline: '</script><script>alert("injected")</script>' };
  const serialized = serializeStructuredData(value);
  assert.equal(serialized.includes("<"), false);
  assert.deepEqual(JSON.parse(serialized), value);
});
