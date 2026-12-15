import { createI18n } from "vue-i18n";
import en from "./locales/en";
import { safeLocalStorageGet } from "@/lib/backend/safeStorage";
import { persistAppLocale } from "@/lib/app/appAppearance";

export type Locale = "az" | "en" | "es" | "fr" | "id" | "it" | "ja" | "ko" | "pt-BR" | "pl" | "ru" | "th" | "tr" | "zh-CN" | "zh-TW";
type LocaleMessages = Record<string, unknown>;
type I18nGlobal = {
  locale: { value: Locale };
  setLocaleMessage: (locale: Locale, messages: LocaleMessages) => void;
};

function syncDocumentLanguage(locale: Locale) {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = locale;
  }
}

const supportedLocales: Locale[] = ["az", "en", "es", "fr", "id", "it", "ja", "ko", "pt-BR", "pl", "ru", "th", "tr"];
const defaultLocale: Locale = "en";
const loadedLocales = new Set<Locale>([defaultLocale]);
const localeLoaders: Record<Exclude<Locale, "en">, () => Promise<{ default: LocaleMessages }>> = {
  az: () => import("./locales/az"),
  es: () => import("./locales/es"),
  id: () => import("./locales/id"),
  it: () => import("./locales/it"),
  fr: () => import("./locales/fr"),
  ja: () => import("./locales/ja"),
  ko: () => import("./locales/ko"),
  "pt-BR": () => import("./locales/pt-BR"),
  pl: () => import("./locales/pl"),
  ru: () => import("./locales/ru"),
  th: () => import("./locales/th"),
  tr: () => import("./locales/tr"),
  "zh-CN": () => import("./locales/zh-CN"),
  "zh-TW": () => import("./locales/zh-TW"),
};

export function normalizeLocale(value: string | null): Locale | null {
  if (value && supportedLocales.includes(value as Locale)) {
    return value as Locale;
  }
  return null;
}

const savedLocale = normalizeLocale(safeLocalStorageGet("dbx-locale"));
const initialLocale = savedLocale ?? defaultLocale;
let persistedLocale = initialLocale;
let localeRequestId = 0;

const i18n = createI18n({
  legacy: false,
  locale: initialLocale,
  fallbackLocale: defaultLocale,
  messages: {
    en,
  },
});
const i18nGlobal = i18n.global as unknown as I18nGlobal;
syncDocumentLanguage(initialLocale);

export async function loadLocaleMessages(locale: Locale) {
  if (loadedLocales.has(locale)) return;
  const loader = localeLoaders[locale as Exclude<Locale, "en">];
  if (!loader) return;
  const messages = await loader();
  i18nGlobal.setLocaleMessage(locale, messages.default);
  loadedLocales.add(locale);
}

export async function loadSavedLocale() {
  await loadLocaleMessages(initialLocale);
  persistAppLocale(initialLocale);
}

async function applyTransientLocale(locale: Locale) {
  const requestId = ++localeRequestId;
  await loadLocaleMessages(locale);
  if (requestId !== localeRequestId) return;
  i18nGlobal.locale.value = locale;
  syncDocumentLanguage(locale);
}

// Temporary previews deliberately skip persistence and backend synchronization.
// The request id makes a slow locale import unable to overwrite a newer hover,
// a restore, or an explicitly selected locale.
export async function previewLocale(locale: Locale) {
  await applyTransientLocale(locale);
}

export async function restoreLocalePreview() {
  await applyTransientLocale(persistedLocale);
}

export async function setLocale(locale: Locale) {
  // Record a user selection before awaiting a lazy locale import. A following
  // close/restore must use the selected locale rather than an older preview.
  persistedLocale = locale;
  ++localeRequestId;
  // An explicit selection is durable immediately; only the visible locale
  // waits for its lazy message bundle. Preview paths never reach this branch.
  persistAppLocale(locale);
  await loadLocaleMessages(locale);
  // A later explicit selection wins; hover/restore requests must not undo it.
  if (persistedLocale !== locale) return;
  i18nGlobal.locale.value = locale;
  syncDocumentLanguage(locale);
}

export async function applySharedLocale(value: string) {
  const locale = normalizeLocale(value);
  if (!locale) return;
  persistedLocale = locale;
  await applyTransientLocale(locale);
}

export function currentLocale(): Locale {
  return i18nGlobal.locale.value;
}

export function nextLocale(current: Locale): Locale {
  const index = supportedLocales.indexOf(current);
  const nextIndex = index === -1 ? 0 : (index + 1) % supportedLocales.length;
  return supportedLocales[nextIndex];
}

export default i18n;
