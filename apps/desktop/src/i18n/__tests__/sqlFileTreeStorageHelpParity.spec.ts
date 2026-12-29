import { describe, expect, it } from "vitest";
import az from "../locales/az";
import en from "../locales/en";
import es from "../locales/es";
import fr from "../locales/fr";
import id from "../locales/id";
import it_ from "../locales/it";
import ja from "../locales/ja";
import ko from "../locales/ko";
import ptBR from "../locales/pt-BR";
import ru from "../locales/ru";
import tr from "../locales/tr";
import th from "../locales/th";

// The help icon at the top of the SQL file panel explains where its content comes from
// (.sql files on disk); the SQL library side has its own help. Every locale must translate
// it rather than fall back to English.
const KEY = "storageHelp";

const locales: Array<[string, Record<string, unknown>]> = [
  ["en", en as Record<string, unknown>],
  ["az", az as Record<string, unknown>],
  ["es", es],
  ["id", id],
  ["it", it_],
  ["ja", ja],
  ["ko", ko],
  ["pt-BR", ptBR],
  ["fr", fr],
  ["ru", ru],
  ["tr", tr],
  ["th", th],
];

function sqlFileTreeHelp(locale: Record<string, unknown>): unknown {
  const tree = locale.sqlFileTree;
  if (!tree || typeof tree !== "object") return undefined;
  return (tree as Record<string, unknown>)[KEY];
}

const englishHelp = sqlFileTreeHelp(en as Record<string, unknown>);

describe("SQL file panel storage help i18n messages", () => {
  it("en resolves sqlFileTree.storageHelp to text", () => {
    expect(englishHelp, "sqlFileTree.storageHelp missing from locales/en.ts").toBeTypeOf("string");
  });

  it("en explains that the panel lists real .sql files on disk", () => {
    expect(englishHelp).toContain(".sql");
    expect(englishHelp).toContain("Open Folder");
  });

  it.each(locales.slice(1))("%s translates sqlFileTree.storageHelp instead of using the English fallback", (_name, locale) => {
    const help = sqlFileTreeHelp(locale);
    expect(help, `${_name} sqlFileTree.storageHelp`).toBeTypeOf("string");
    expect(help, `${_name} sqlFileTree.storageHelp should not reuse the English text`).not.toBe(englishHelp);
  });
});
