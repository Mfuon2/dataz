// @vitest-environment happy-dom

import { createApp, defineComponent, h, nextTick, ref, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, describe, expect, it, vi } from "vitest";

import TemporalCellEditor from "../TemporalCellEditor.vue";

const mountedApps: Array<{ app: App; host: HTMLElement }> = [];

function mountEditor() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const modelValue = ref("2026-01-02 03:04:05");
  const onCommit = vi.fn();
  const onCancel = vi.fn();
  const onSave = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  // Mounted the same way as the value editor panel: variant="inline", commitOnClose defaults to true,
  // and the same instance stays mounted (#10667).
  const Root = defineComponent({
    setup() {
      return () =>
        h(TemporalCellEditor, {
          kind: "datetime",
          variant: "inline",
          modelValue: modelValue.value,
          "onUpdate:modelValue": (value: string) => {
            modelValue.value = value;
          },
          onCommit,
          onCancel,
          onSave,
        });
    },
  });
  const app = createApp(Root);
  app.use(pinia);
  app.mount(host);
  mountedApps.push({ app, host });
  const input = host.querySelector("input");
  if (!input) throw new Error("Temporal editor input not found");
  return { host, input, modelValue, onCommit, onCancel, onSave };
}

function keydown(target: HTMLInputElement, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function typeValue(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input"));
}

function blurInput(input: HTMLInputElement) {
  input.dispatchEvent(new Event("blur"));
}

afterEach(() => {
  for (const { app, host } of mountedApps.splice(0)) {
    app.unmount();
    host.remove();
  }
});

describe("TemporalCellEditor blur commit (value editor, #10667)", () => {
  it("commits the draft on blur so the pending change reaches the cell (#10667)", () => {
    const { input, onCommit, modelValue } = mountEditor();

    typeValue(input, "2026-03-04 05:06:07");
    blurInput(input);

    expect(onCommit).toHaveBeenCalledOnce();
    expect(modelValue.value).toBe("2026-03-04 05:06:07");
  });

  it("does not re-commit the blur that follows an explicit commit, then re-arms on the next edit (#10667)", async () => {
    const { input, onCommit } = mountEditor();

    typeValue(input, "2026-03-04 05:06:07");
    keydown(input, { key: "Enter" });
    expect(onCommit).toHaveBeenCalledTimes(1);
    await nextTick();

    // The blur right after an Enter commit must not commit again (closeHandled latch).
    blurInput(input);
    expect(onCommit).toHaveBeenCalledTimes(1);

    // New user input releases the latch, so later blur commits take effect again.
    typeValue(input, "2027-07-08 09:10:11");
    blurInput(input);
    expect(onCommit).toHaveBeenCalledTimes(2);
  });
});
