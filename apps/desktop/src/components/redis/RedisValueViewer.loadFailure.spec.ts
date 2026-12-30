// @vitest-environment happy-dom
//
// Covers the key details read-failure path: when the server refuses the read (originally TongRDS erroring on an out-of-range
// GETRANGE), the pane used to be blank and the failure went only to the debug log, so users couldn't tell
// whether the read failed or the key was empty.

import { createApp, defineComponent, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "vue-i18n";

const mocks = vi.hoisted(() => ({
  redisGetValue: vi.fn(),
  redisGetTtl: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/lib/backend/api", () => ({
  redisGetValue: mocks.redisGetValue,
  redisGetTtl: mocks.redisGetTtl,
  redisSetTtl: vi.fn(),
  redisSetExpireAt: vi.fn(),
}));

vi.mock("@/composables/useEditorFontFamilyStyle", () => ({
  useEditorFontFamilyStyle: () => ({}),
}));

vi.mock("@/composables/useToast", () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock("@/lib/common/shikiJsonHighlighter", () => ({
  createShikiJsonHighlighter: vi.fn().mockResolvedValue(() => ""),
}));

// Render the string body without mounting CodeMirror and its stores.
vi.mock("@/components/redis/RedisJsonEditor.vue", async () => {
  const { defineComponent, h, ref } = await import("vue");
  return {
    default: defineComponent({
      props: { modelValue: String, readOnly: Boolean, autofocus: Boolean },
      emits: ["update:modelValue"],
      setup(props, { emit }) {
        const input = ref<HTMLTextAreaElement>();
        return () =>
          h("textarea", {
            ref: input,
            value: props.modelValue,
            readonly: props.readOnly,
            onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLTextAreaElement).value),
          });
      },
    }),
  };
});

import RedisValueViewer from "./RedisValueViewer.vue";

const mountedApps: Array<{ unmount: () => void; host: HTMLElement }> = [];

function createLocalStorage(): Storage {
  const entries = new Map<string, string>();
  return {
    get length() {
      return entries.size;
    },
    clear() {
      entries.clear();
    },
    getItem(key) {
      return entries.get(key) ?? null;
    },
    key(index) {
      return [...entries.keys()][index] ?? null;
    },
    removeItem(key) {
      entries.delete(key);
    },
    setItem(key, value) {
      entries.set(key, String(value));
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("localStorage", createLocalStorage());
});

afterEach(() => {
  for (const { unmount, host } of mountedApps.splice(0)) {
    unmount();
    host.remove();
  }
  vi.unstubAllGlobals();
});

const testI18nMessages = {
  en: {
    common: { loading: "Loading" },
    grid: { refresh: "Refresh" },
  },
};

async function settle() {
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

async function mountViewer() {
  const host = document.createElement("div");
  document.body.append(host);
  const app = createApp(
    defineComponent({
      setup() {
        return () => h(RedisValueViewer, { connectionId: "connection", db: 0, keyDisplay: "key", keyRaw: "key" });
      },
    }),
  );
  app.use(createI18n({ legacy: false, locale: "en", messages: testI18nMessages, missingWarn: false, fallbackWarn: false }));
  app.mount(host);
  mountedApps.push({ unmount: () => app.unmount(), host });
  await settle();
}

function stringValue(text: string) {
  return {
    key_display: "key",
    key_raw: "key",
    ttl: -1,
    redis_type: "string",
    data: {
      kind: "string",
      content: { raw_base64: btoa(text), encoding: "utf8" },
      total_bytes: text.length,
      truncated: false,
    },
  };
}

describe("RedisValueViewer read failure", () => {
  it("shows the reason instead of a blank pane when the read fails", async () => {
    mocks.redisGetValue.mockRejectedValue(new Error("0-65536 is out of bounds"));

    await mountViewer();

    const failure = document.querySelector("[data-redis-value-load-error]");
    expect(failure).not.toBeNull();
    expect(failure?.textContent).toContain("0-65536 is out of bounds");
    expect(mocks.toast).toHaveBeenCalledWith("0-65536 is out of bounds", 4000);
  });

  it("the retry button rereads and renders the value", async () => {
    mocks.redisGetValue.mockRejectedValueOnce(new Error("0-65536 is out of bounds")).mockResolvedValueOnce(stringValue("hello"));

    await mountViewer();
    expect(document.querySelector("[data-redis-value-load-error]")).not.toBeNull();

    const retry = document.querySelector<HTMLButtonElement>("[data-redis-value-load-retry]");
    expect(retry).not.toBeNull();
    retry!.click();
    await settle();
    await settle();

    expect(mocks.redisGetValue).toHaveBeenCalledTimes(2);
    expect(document.querySelector("[data-redis-value-load-error]")).toBeNull();
    expect(document.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("hello");
  });
});
