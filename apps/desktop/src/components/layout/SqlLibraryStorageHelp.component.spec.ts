// @vitest-environment happy-dom
import { createApp } from "vue";
import { createI18n } from "vue-i18n";
import { expect, it, vi } from "vitest";
import enMessages from "@/i18n/locales/en";
import { openSavedSqlStorageDir } from "@/lib/backend/api";
import { isTauriRuntime } from "@/lib/backend/tauriRuntime";
import SqlLibraryStorageHelp from "./SqlLibraryStorageHelp.vue";

vi.mock("@/lib/backend/api", () => ({ openSavedSqlStorageDir: vi.fn() }));
vi.mock("@/lib/backend/tauriRuntime", () => ({ isTauriRuntime: vi.fn() }));
vi.mock("@/components/ui/tooltip/HelpTooltip.vue", () => ({ default: { template: "<div><slot /></div>" } }));

it.each([true, false])("links only the app data phrase on desktop (desktop=%s)", (desktop) => {
  vi.mocked(isTauriRuntime).mockReturnValue(desktop);
  const host = document.createElement("div");
  const app = createApp(SqlLibraryStorageHelp);
  app.use(createI18n({ legacy: false, locale: "en", messages: { en: { sqlLibrary: { storageHelp: enMessages.sqlLibrary.storageHelp, storageAppData: enMessages.sqlLibrary.storageAppData }, migration: { openDataDir: enMessages.migration.openDataDir } } } }));
  app.mount(host);
  try {
    expect(host.textContent).toContain("stored in Dataz app data");
    expect(host.textContent).toContain("export the SQL Library");
    const button = host.querySelector("button");
    if (desktop) {
      expect(button?.textContent).toBe("app data");
      button!.click();
      expect(openSavedSqlStorageDir).toHaveBeenCalledWith();
    } else {
      expect(button).toBeNull();
    }
  } finally {
    app.unmount();
  }
});
