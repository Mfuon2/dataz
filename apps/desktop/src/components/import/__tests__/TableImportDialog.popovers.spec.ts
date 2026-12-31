// @vitest-environment happy-dom

import { createApp, defineComponent, h, nextTick, type App } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import type { TableImportPreview } from "@/lib/backend/api";

const mocks = vi.hoisted(() => ({
  ensureConnected: vi.fn().mockResolvedValue(undefined),
  listTables: vi.fn().mockResolvedValue([{ name: "target_table", table_type: "TABLE" }]),
  getColumns: vi.fn().mockResolvedValue([
    { name: "id", data_type: "INTEGER", nullable: false },
    { name: "name", data_type: "TEXT", nullable: true },
  ]),
  listDataTypes: vi.fn().mockResolvedValue(["INTEGER", "TEXT", "VARCHAR", "DATETIME"]),
  previewTableImportFile: vi.fn(),
  importTableFile: vi.fn(),
  releaseTableImportSource: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: () => ({
    getConfig: (id: string) => (id === "connection-1" ? { id, name: "SQLite", db_type: "sqlite" } : undefined),
    ensureConnected: mocks.ensureConnected,
    invalidateMetadataCache: vi.fn(),
    refreshObjectListTreeNode: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock("@/stores/settingsStore", () => ({
  useSettingsStore: () => ({ editorSettings: {} }),
}));

vi.mock("@/lib/backend/api", () => ({
  listTables: mocks.listTables,
  getColumns: mocks.getColumns,
  listDataTypes: mocks.listDataTypes,
  previewTableImportFile: mocks.previewTableImportFile,
  releaseTableImportSource: mocks.releaseTableImportSource,
  importTableFile: mocks.importTableFile,
  cancelTableImport: vi.fn(),
}));

vi.mock("@/lib/backend/tauriRuntime", () => ({ isTauriRuntime: () => false }));
vi.mock("@/composables/useToast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

vi.mock("@/components/ui/dialog", async () => {
  const { defineComponent, h } = await import("vue");
  const passthrough = defineComponent({
    setup(_props, { attrs, slots }) {
      return () => h("div", attrs, slots.default?.());
    },
  });
  return {
    Dialog: passthrough,
    DialogHeader: passthrough,
    DialogTitle: passthrough,
    DialogFooter: passthrough,
    DialogScrollContent: passthrough,
  };
});

vi.mock("@/components/ui/button", async () => {
  const { defineComponent, h } = await import("vue");
  return {
    Button: defineComponent({
      props: { disabled: Boolean },
      emits: ["click"],
      setup(props, { attrs, slots, emit }) {
        return () => h("button", { ...attrs, disabled: props.disabled, onClick: () => emit("click") }, slots.default?.());
      },
    }),
  };
});

vi.mock("@/components/ui/input", async () => {
  const { defineComponent, h } = await import("vue");
  return {
    Input: defineComponent({
      props: { modelValue: [String, Number], disabled: Boolean },
      emits: ["update:modelValue"],
      setup(props, { attrs, emit }) {
        return () =>
          h("input", {
            ...attrs,
            value: props.modelValue,
            disabled: props.disabled,
            onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value),
          });
      },
    }),
  };
});

vi.mock("@/components/ui/label", async () => {
  const { defineComponent, h } = await import("vue");
  return {
    Label: defineComponent({
      setup(_props, { slots }) {
        return () => h("label", slots.default?.());
      },
    }),
  };
});

vi.mock("@/components/ui/select", async () => {
  const { defineComponent, h, inject, provide } = await import("vue");
  const passthrough = defineComponent({
    setup(_props, { slots }) {
      return () => h("div", slots.default?.());
    },
  });
  return {
    Select: defineComponent({
      props: { modelValue: String },
      emits: ["update:modelValue"],
      setup(_props, { emit, slots }) {
        provide("selectOption", (value: string) => emit("update:modelValue", value));
        return () => h("div", slots.default?.());
      },
    }),
    SelectContent: passthrough,
    SelectItem: defineComponent({
      props: { value: String },
      setup(props, { slots }) {
        const selectOption = inject<(value: string) => void>("selectOption");
        return () => h("span", { "data-select-option": props.value, onClick: () => selectOption?.(props.value || "") }, slots.default?.());
      },
    }),
    SelectTrigger: passthrough,
    SelectValue: passthrough,
  };
});

vi.mock("@/components/ui/searchable-select", async () => {
  const { defineComponent, h } = await import("vue");
  return {
    SearchableSelect: defineComponent({
      props: {
        modelValue: { type: String, default: "" },
        options: { type: Array<string>, default: () => [] },
        disabled: Boolean,
      },
      emits: ["update:modelValue"],
      setup(props, { emit }) {
        return () =>
          h(
            "select",
            {
              class: "existing-table-select-stub",
              value: props.modelValue,
              disabled: props.disabled,
              onChange: (event: Event) => emit("update:modelValue", (event.target as HTMLSelectElement).value),
            },
            [h("option", { value: "" }), ...(props.options as string[]).map((option) => h("option", { value: option }, option))],
          );
      },
    }),
  };
});

import TableImportDialog from "@/components/import/TableImportDialog.vue";

const mountedApps: App[] = [];

const previewData: TableImportPreview = {
  fileName: "test_data.csv",
  filePath: "/tmp/test_data.csv",
  sourceRef: "delimited-test",
  fileType: "csv",
  sizeBytes: 100,
  columns: ["id", "name"],
  rows: [
    [1, "Alice"],
    [2, "Bob"],
  ],
  totalRows: 2,
  totalRowsExact: true,
  sourceFingerprint: "test-data-csv",
};

async function flushAsyncUpdates() {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await nextTick();
}

async function selectFiles(files: File[]) {
  const input = document.body.querySelector<HTMLInputElement>('input[type="file"]')!;
  expect(input).toBeTruthy();
  Object.defineProperty(input, "files", { configurable: true, value: files });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await flushAsyncUpdates();
}

async function mountDialogAndGoToStep2(options: { prefillTable?: string } = {}) {
  mocks.previewTableImportFile.mockResolvedValue(previewData);
  const container = document.createElement("div");
  document.body.append(container);

  const app = createApp(
    defineComponent({
      setup: () => () =>
        h(TableImportDialog, {
          open: true,
          prefillConnectionId: "connection-1",
          prefillDatabase: "main",
          ...(options.prefillTable ? { prefillTable: options.prefillTable } : {}),
        }),
    }),
  );
  mountedApps.push(app);
  app.use(i18n);
  app.mount(container);

  await flushAsyncUpdates();
  await selectFiles([new File(["id,name\n1,Alice"], "test_data.csv")]);

  // Click Next to reach Step 2 (column mapping)
  const nextButton = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Next");
  expect(nextButton).toBeTruthy();
  nextButton!.click();
  await flushAsyncUpdates();

  return { container };
}

beforeEach(() => {
  i18n.global.locale.value = "en";
  mocks.listTables.mockReset().mockResolvedValue([{ name: "target_table", table_type: "TABLE" }]);
  mocks.previewTableImportFile.mockReset().mockResolvedValue(previewData);
  mocks.listDataTypes.mockReset().mockResolvedValue(["INTEGER", "TEXT", "VARCHAR"]);
  mocks.releaseTableImportSource.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  for (const app of mountedApps.splice(0)) app.unmount();
  document.body.replaceChildren();
  vi.clearAllMocks();
});

describe("TableImportDialog popovers lifecycle and positioning", () => {
  describe("generatorPicker lifecycle & interaction", () => {
    it("clicking the generator trigger opens the generatorPicker dropdown", async () => {
      await mountDialogAndGoToStep2();

      // Find the button that opens generatorPicker (has the data-generator-picker attribute)
      const genButtons = [...document.body.querySelectorAll<HTMLElement>("button[data-generator-picker]")];
      expect(genButtons.length).toBeGreaterThan(0);

      // Open it
      genButtons[0]!.click();
      await flushAsyncUpdates();

      const menu = document.getElementById("table-import-generator-options");
      expect(menu).toBeTruthy();
      expect(menu?.getAttribute("role")).toBe("listbox");
    });

    it("pressing Escape safely closes generatorPicker", async () => {
      await mountDialogAndGoToStep2();

      const genButtons = [...document.body.querySelectorAll<HTMLElement>("button[data-generator-picker]")];
      genButtons[0]!.click();
      await flushAsyncUpdates();

      expect(document.getElementById("table-import-generator-options")).toBeTruthy();

      // Simulate pressing Escape
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await flushAsyncUpdates();

      expect(document.getElementById("table-import-generator-options")).toBeNull();
    });

    it("closes generatorPicker via onOutsidePointerDown when clicking outside", async () => {
      await mountDialogAndGoToStep2();

      const genButtons = [...document.body.querySelectorAll<HTMLElement>("button[data-generator-picker]")];
      genButtons[0]!.click();
      await flushAsyncUpdates();

      expect(document.getElementById("table-import-generator-options")).toBeTruthy();

      // Fire pointerdown on an empty outside area
      const outsideDiv = document.createElement("div");
      document.body.append(outsideDiv);
      outsideDiv.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      await flushAsyncUpdates();

      expect(document.getElementById("table-import-generator-options")).toBeNull();
      outsideDiv.remove();
    });

    it("clicking inside generatorPicker doesn't close it", async () => {
      await mountDialogAndGoToStep2();

      const genButtons = [...document.body.querySelectorAll<HTMLElement>("button[data-generator-picker]")];
      genButtons[0]!.click();
      await flushAsyncUpdates();

      const menu = document.getElementById("table-import-generator-options");
      expect(menu).toBeTruthy();

      menu!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      await flushAsyncUpdates();

      expect(document.getElementById("table-import-generator-options")).toBeTruthy();
    });

    it("keeps the popover open after choosing Fixed Value and shows the constant on the button (issue #14503)", async () => {
      await mountDialogAndGoToStep2();

      const genButtons = [...document.body.querySelectorAll<HTMLElement>("button[data-generator-picker]")];
      genButtons[0]!.click();
      await flushAsyncUpdates();

      const menu = document.getElementById("table-import-generator-options")!;
      const fixedOption = [...menu.querySelectorAll<HTMLButtonElement>('button[role="option"]')].find((b) => b.textContent?.trim() === "Fixed Value");
      expect(fixedOption).toBeTruthy();
      fixedOption!.click();
      await flushAsyncUpdates();

      // Choosing a fixed value keeps the popover open and shows the constant input
      expect(document.getElementById("table-import-generator-options")).toBeTruthy();
      const input = document.querySelector<HTMLInputElement>("input[data-fixed-value-input]");
      expect(input).toBeTruthy();

      input!.value = "batch-2026";
      input!.dispatchEvent(new Event("input", { bubbles: true }));
      await flushAsyncUpdates();

      expect(genButtons[0]!.textContent).toContain("Fixed Value: batch-2026");

      // The preview column header marker shows only the localized name, not the user constant (the constant is shown per row in the cells below)
      const header = [...document.body.querySelectorAll("th")].find((th) => th.textContent?.includes("[Fixed Value]"));
      expect(header).toBeTruthy();
      expect(header!.textContent).not.toContain("batch-2026");
      expect(header!.textContent).not.toContain("fixed:");
      const previewCells = [...document.body.querySelectorAll("td")].filter((td) => td.textContent?.trim() === "batch-2026");
      expect(previewCells.length).toBeGreaterThan(0);

      // After closing and reopening, the constant is still in the input
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await flushAsyncUpdates();
      expect(document.getElementById("table-import-generator-options")).toBeNull();

      genButtons[0]!.click();
      await flushAsyncUpdates();
      const reopened = document.querySelector<HTMLInputElement>("input[data-fixed-value-input]");
      expect(reopened?.value).toBe("batch-2026");
    });

    it("the fixed value input really gets focus inside the modal Dialog (focus isn't pulled back)", async () => {
      await mountDialogAndGoToStep2();

      const genButtons = [...document.body.querySelectorAll<HTMLElement>("button[data-generator-picker]")];
      genButtons[0]!.click();
      await flushAsyncUpdates();
      const menu = document.getElementById("table-import-generator-options")!;
      [...menu.querySelectorAll<HTMLButtonElement>('button[role="option"]')].find((b) => b.textContent?.trim() === "Fixed Value")!.click();
      await flushAsyncUpdates();

      const input = document.querySelector<HTMLInputElement>("input[data-fixed-value-input]")!;
      // Simulate a user click: move focus away, then focus the input; without FocusScope the modal Dialog's focus trap would pull it back
      (document.activeElement as HTMLElement | null)?.blur?.();
      input.focus();
      await flushAsyncUpdates();
      expect(document.activeElement).toBe(input);
    });

    it("opens generatorPicker upward when there isn't enough space below", async () => {
      await mountDialogAndGoToStep2();

      const genButtons = [...document.body.querySelectorAll<HTMLElement>("button[data-generator-picker]")];
      const trigger = genButtons[0]!;
      // Open normally first (no rect mock, otherwise the scrollParent visibility check would wrongly close it)
      trigger.click();
      await flushAsyncUpdates();
      const opened = document.getElementById("table-import-generator-options")!;
      expect(opened).toBeTruthy();
      // Then move the trigger to the bottom of the viewport and mock only the menu's height (a global mock breaks happy-dom layout) to trigger repositioning.
      // The scrollParent check requires the trigger to stay inside the scroll container, so mock the container rect to the viewport bottom too
      const scrollParent = trigger.closest(".overflow-auto")!;
      vi.spyOn(scrollParent, "getBoundingClientRect").mockReturnValue({ top: window.innerHeight - 100, bottom: window.innerHeight, left: 0, right: 500, width: 500, height: 100, x: 0, y: window.innerHeight - 100, toJSON: () => ({}) });
      vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({ top: window.innerHeight - 50, bottom: window.innerHeight - 22, left: 100, right: 300, width: 200, height: 28, x: 100, y: window.innerHeight - 50, toJSON: () => ({}) });
      const offsetHeight = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
        return this.id === "table-import-generator-options" ? 200 : 0;
      });
      try {
        window.dispatchEvent(new Event("resize"));
        await flushAsyncUpdates();
        const top = Number.parseFloat(opened.style.top);
        // Flipped upward: the menu's bottom edge sits above the trigger's top edge instead of running past the viewport bottom
        expect(top).toBe(window.innerHeight - 50 - 2 - 200);
      } finally {
        offsetHeight.mockRestore();
      }
    });
  });

  describe("dataTypePicker lifecycle & interaction", () => {
    it("opens dataTypePicker when the data type input is focused", async () => {
      await mountDialogAndGoToStep2();

      const dtInputs = [...document.body.querySelectorAll<HTMLInputElement>("input[data-dt-input]")];
      expect(dtInputs.length).toBeGreaterThan(0);

      dtInputs[0]!.focus();
      await flushAsyncUpdates();

      const dtMenu = document.getElementById("table-import-data-type-options");
      expect(dtMenu).toBeTruthy();
    });

    it("closes dataTypePicker on Escape", async () => {
      await mountDialogAndGoToStep2();

      const dtInputs = [...document.body.querySelectorAll<HTMLInputElement>("input[data-dt-input]")];
      dtInputs[0]!.focus();
      await flushAsyncUpdates();

      expect(document.getElementById("table-import-data-type-options")).toBeTruthy();

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await flushAsyncUpdates();

      expect(document.getElementById("table-import-data-type-options")).toBeNull();
    });

    it("safely closes dataTypePicker via pointerdown outside", async () => {
      await mountDialogAndGoToStep2();

      const dtInputs = [...document.body.querySelectorAll<HTMLInputElement>("input[data-dt-input]")];
      dtInputs[0]!.focus();
      await flushAsyncUpdates();

      expect(document.getElementById("table-import-data-type-options")).toBeTruthy();

      const outsideDiv = document.createElement("div");
      document.body.append(outsideDiv);
      outsideDiv.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      await flushAsyncUpdates();

      expect(document.getElementById("table-import-data-type-options")).toBeNull();
      outsideDiv.remove();
    });
  });

  describe("Position Follow & Exclusivity of the two dropdowns", () => {
    it("opening dataTypePicker closes an open generatorPicker", async () => {
      await mountDialogAndGoToStep2();

      // Open generatorPicker first
      const genButtons = [...document.body.querySelectorAll<HTMLElement>("button[data-generator-picker]")];
      genButtons[0]!.click();
      await flushAsyncUpdates();
      expect(document.getElementById("table-import-generator-options")).toBeTruthy();

      // Then open dataTypePicker
      const dtInputs = [...document.body.querySelectorAll<HTMLInputElement>("input[data-dt-input]")];
      dtInputs[0]!.focus();
      await flushAsyncUpdates();

      // generatorPicker closed, dataTypePicker open
      expect(document.getElementById("table-import-generator-options")).toBeNull();
      expect(document.getElementById("table-import-data-type-options")).toBeTruthy();
    });

    it("opening generatorPicker closes an open dataTypePicker", async () => {
      await mountDialogAndGoToStep2();

      // Open dataTypePicker first
      const dtInputs = [...document.body.querySelectorAll<HTMLInputElement>("input[data-dt-input]")];
      dtInputs[0]!.focus();
      await flushAsyncUpdates();
      expect(document.getElementById("table-import-data-type-options")).toBeTruthy();

      // Then open generatorPicker
      const genButtons = [...document.body.querySelectorAll<HTMLElement>("button[data-generator-picker]")];
      genButtons[0]!.click();
      await flushAsyncUpdates();

      expect(document.getElementById("table-import-data-type-options")).toBeNull();
      expect(document.getElementById("table-import-generator-options")).toBeTruthy();
    });

    it("updates the dropdown position on window resize", async () => {
      await mountDialogAndGoToStep2();

      const genButtons = [...document.body.querySelectorAll<HTMLElement>("button[data-generator-picker]")];
      const trigger = genButtons[0]!;

      // Open generatorPicker
      trigger.click();
      await flushAsyncUpdates();

      const menu = document.getElementById("table-import-generator-options");
      expect(menu).toBeTruthy();

      const scrollParent = trigger.closest(".overflow-auto");
      if (scrollParent) {
        vi.spyOn(scrollParent, "getBoundingClientRect").mockReturnValue({
          top: 0,
          bottom: 1000,
          left: 0,
          right: 1000,
          width: 1000,
          height: 1000,
          x: 0,
          y: 0,
          toJSON: () => {},
        });
      }

      // Mock an updated trigger position
      vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
        top: 300,
        bottom: 330,
        left: 180,
        right: 280,
        width: 100,
        height: 30,
        x: 180,
        y: 300,
        toJSON: () => {},
      });

      window.dispatchEvent(new Event("resize"));
      await flushAsyncUpdates();

      expect(menu!.style.top).toBe("332px");
      expect(menu!.style.left).toBe("180px");
    });

    it("closes the dropdown gracefully when the trigger scrolls out of the visible container (offscreen)", async () => {
      await mountDialogAndGoToStep2();

      const genButtons = [...document.body.querySelectorAll<HTMLElement>("button[data-generator-picker]")];
      const trigger = genButtons[0]!;
      trigger.click();
      await flushAsyncUpdates();

      expect(document.getElementById("table-import-generator-options")).toBeTruthy();

      const scrollParent = trigger.closest(".overflow-auto");
      expect(scrollParent).toBeTruthy();

      // Mock the parent and trigger positions so triggerRect lies entirely before parentRect (scrolled out of view above)
      vi.spyOn(scrollParent!, "getBoundingClientRect").mockReturnValue({
        top: 100,
        bottom: 400,
        left: 0,
        right: 800,
        width: 800,
        height: 300,
        x: 0,
        y: 100,
        toJSON: () => {},
      });

      vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
        top: 40,
        bottom: 70, // bottom < parent.top (70 < 100)
        left: 50,
        right: 150,
        width: 100,
        height: 30,
        x: 50,
        y: 40,
        toJSON: () => {},
      });

      // Fire an outside scroll event
      window.dispatchEvent(new Event("scroll"));
      await flushAsyncUpdates();

      // Verify the dropdown closed automatically
      expect(document.getElementById("table-import-generator-options")).toBeNull();
    });

    it("closes the dropdown on position update when the trigger node is detached from the document", async () => {
      await mountDialogAndGoToStep2();

      const genButtons = [...document.body.querySelectorAll<HTMLElement>("button[data-generator-picker]")];
      const trigger = genButtons[0]!;
      trigger.click();
      await flushAsyncUpdates();

      expect(document.getElementById("table-import-generator-options")).toBeTruthy();

      // Simulate the trigger being detached from the DOM
      Object.defineProperty(trigger, "isConnected", { value: false, configurable: true });

      window.dispatchEvent(new Event("resize"));
      await flushAsyncUpdates();

      expect(document.getElementById("table-import-generator-options")).toBeNull();
    });
  });
});
