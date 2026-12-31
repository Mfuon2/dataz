// @vitest-environment happy-dom
// MCP authorization settings tabs: the four sections are independent views of the same staged policy, not a linear flow,
// so there's no more "Previous/Next/Step N", just directly reachable tabs.
// 1) All four tabs are directly reachable; "Default permissions" is selected by default.
// 2) Switching tabs only changes the visible panel; all panels stay mounted (child search/expand state is kept).
// 3) Flow-style Previous/Next/progress controls are no longer rendered.

import { createApp, nextTick, type App } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("vue-i18n", () => ({
  useI18n: () => ({
    t: (key: string) => key,
  }),
}));

import McpAuthorizationTabs from "@/components/settings/McpAuthorizationTabs.vue";

const SECTIONS = ["overrides", "connections", "databases", "capabilities"] as const;

let harness: { app: App<Element>; root: HTMLElement } | null = null;

function mountTabs() {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const app = createApp({
    components: { McpAuthorizationTabs },
    template: `
      <McpAuthorizationTabs>
        <template #overrides><p data-slot-content="overrides">overrides</p></template>
        <template #connections><p data-slot-content="connections">connections</p></template>
        <template #databases><p data-slot-content="databases">databases</p></template>
        <template #capabilities><p data-slot-content="capabilities">capabilities</p></template>
      </McpAuthorizationTabs>
    `,
  });
  app.mount(root);
  harness = { app, root };
  return root;
}

afterEach(() => {
  harness?.app?.unmount();
  harness = null;
  document.body.innerHTML = "";
});

function triggers(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>('[role="tab"]'));
}

function panelOf(root: HTMLElement, section: string) {
  const content = root.querySelector(`[data-slot-content="${section}"]`);
  const panel = content?.closest<HTMLElement>('[role="tabpanel"]');
  if (!panel) throw new Error(`panel ${section} not found`);
  return panel;
}

async function selectTab(tab: HTMLElement) {
  // reka-ui triggers activate on mousedown / focus, not click.
  tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ctrlKey: false }));
  await nextTick();
}

describe("McpAuthorizationTabs", () => {
  it("renders four tabs with the first selected by default", () => {
    const root = mountTabs();

    const tabs = triggers(root);
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual(["settings.mcpAuthTabOverridesTitle", "settings.mcpAuthTabConnectionsTitle", "settings.mcpAuthTabDatabasesTitle", "settings.mcpAuthTabCapabilitiesTitle"]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(panelOf(root, "overrides").hidden).toBe(false);
    expect(panelOf(root, "databases").hidden).toBe(true);
  });

  it("every tab is directly reachable and only the selected panel is shown", async () => {
    const root = mountTabs();

    for (const [index, section] of SECTIONS.entries()) {
      await selectTab(triggers(root)[index]);
      expect(triggers(root)[index].getAttribute("aria-selected")).toBe("true");
      for (const other of SECTIONS) {
        // data-state is driven directly by selection; hidden goes through Presence, and happy-dom has no animation events, so don't rely on it.
        expect(panelOf(root, other).getAttribute("data-state"), `${section} selected, ${other}`).toBe(other === section ? "active" : "inactive");
      }
    }
  });

  it("keeps all panels mounted", async () => {
    const root = mountTabs();
    await selectTab(triggers(root)[2]);

    for (const section of SECTIONS) {
      expect(root.querySelector(`[data-slot-content="${section}"]`), section).not.toBeNull();
    }
  });

  it("no longer renders Previous/Next/progress flow controls", () => {
    const root = mountTabs();

    expect(root.querySelector("footer")).toBeNull();
    expect(root.textContent).not.toMatch(/PreviousStep|NextStep|StepProgress/);
  });
});
