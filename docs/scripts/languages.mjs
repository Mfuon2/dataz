// Build-script view of `lib/i18n.ts`. The Next.js config is TypeScript, so the
// plain-JS build scripts keep their own copy; add a language in both places.
export const DEFAULT_LANGUAGE = "en";
export const LANGUAGES = ["en"];

export function pageSuffix(language) {
  return language === DEFAULT_LANGUAGE ? ".mdx" : `.${language}.mdx`;
}

export function metaFile(language) {
  return language === DEFAULT_LANGUAGE ? "meta.json" : `meta.${language}.json`;
}

export function languageOfFile(file) {
  const match = file.match(/\.([a-z-]+)\.mdx$/);
  const language = match?.[1];
  return language && LANGUAGES.includes(language) ? language : DEFAULT_LANGUAGE;
}

export function slugOfFile(file) {
  return file.replace(new RegExp(`(?:\\.(?:${LANGUAGES.join("|")}))?\\.mdx$`), "");
}
