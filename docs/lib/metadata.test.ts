import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { buildMetadata, SITE_URL } from "./metadata";

test("metadata normalizes canonicals and uses matching BCP 47 alternates", () => {
  const metadata = buildMetadata({ title: "Documentation", description: "Description", path: "/en/docs/?ref=test#intro", lang: "en", markdownPath: "/en/markdown/index.md" });
  assert.equal(metadata.alternates?.canonical, `${SITE_URL}/en/docs`);
  assert.deepEqual(metadata.alternates?.languages, { en: `${SITE_URL}/en/docs`, "x-default": `${SITE_URL}/en/docs` });
  assert.deepEqual(metadata.alternates?.types, { "text/markdown": `${SITE_URL}/en/markdown/index.md` });
  assert.equal(metadata.openGraph?.url, metadata.alternates?.canonical);
});

test("locale replacement respects complete route segments", () => {
  const metadata = buildMetadata({ title: "English", description: "Description", path: "/english", lang: "en" });
  assert.equal(metadata.alternates?.languages?.["en"], `${SITE_URL}/english`);
});

test("project READMEs and default social cards omit images", () => {
  for (const file of ["README.md", "README.pl-PL.md", "README-NIX.md"]) {
    const readme = readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(readme, /!\[|<(img|picture|source)\b/i);
  }

  const metadata = buildMetadata({ title: "dataz", description: "Database IDE", path: "/en", lang: "en" });
  assert.equal(metadata.openGraph?.images, undefined);
  assert.equal(metadata.twitter?.images, undefined);
  assert.equal(metadata.twitter?.card, "summary");
});
