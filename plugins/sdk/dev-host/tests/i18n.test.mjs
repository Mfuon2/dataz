import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { localizeManifest, translate } from "../ui/i18n.js";

test("shell labels are English and interpolate values without altering business data", async () => {
  for (const file of ["App.vue", "DebugPanel.vue", "index.html"]) {
    const source = await readFile(new URL(`../ui/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /[\u4e00-\u9fff]/, `${file} has Chinese shell text`);
  }
  assert.equal(translate("en", "RPC completed"), "RPC completed");
  assert.equal(translate("ja", "RPC completed"), "RPC completed");
  assert.match(translate("en", 'Delete connection "{name}"?', { name: "My DB" }), /My DB/);
});

test("manifest localization switches from original labels and preserves defaults", () => {
  const source = {
    name: "Example",
    contributions: [{ id: "main", label: "Page", fields: [{ key: "mode", label: "Mode", default: "one", options: [{ value: "one", label: "One" }] }] }],
    localizations: { ja: { name: "サンプル", contributions: { main: { label: "ページ", fields: { mode: { label: "モード", options: { one: "一つ" } } } } } } },
  };
  const japanese = localizeManifest(source, "ja");
  assert.equal(japanese.name, "サンプル");
  assert.equal(japanese.contributions[0].fields[0].options[0].label, "一つ");
  assert.equal(japanese.contributions[0].fields[0].default, "one");
  assert.equal(localizeManifest(source, "en").contributions[0].label, "Page");
  assert.equal(source.name, "Example");
});
