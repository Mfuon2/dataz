// @vitest-environment happy-dom
//
// Covers details rendering for kvrocks-specific types (bitmap / hyperloglog) and unknown types:
// these used to fall into the unknown branch and the UI showed only an empty value (issue #10406).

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
    redis: {
      bitmapInfo: "kvrocks bitmap · {bits} bits set · {bytes} bytes",
      hyperLogLogHint: "kvrocks HyperLogLog: PFCOUNT cardinality estimate",
      unsupportedValueType: "Viewing this Redis type is not supported yet: {type}",
      unsupportedValueTypeHint: "Proprietary kvrocks type",
      largeStringPreviewHintUnknown: "This value is large. Only the first {loaded} is loaded, and the preview is read-only.",
    },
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

describe("RedisValueViewer kvrocks-specific types", () => {
  it("renders a kvrocks bitmap by byte with the set-bit count and no save action", async () => {
    mocks.redisGetValue.mockResolvedValue({
      key_display: "bitmap-key",
      key_raw: "bitmap-key",
      ttl: -1,
      redis_type: "bitmap",
      data: {
        kind: "bitmap",
        content: { raw_base64: "gA==", encoding: "binary" },
        total_bytes: 1,
        set_bits: 1,
      },
    });

    await mountViewer();

    const info = document.querySelector("[data-redis-bitmap-info]");
    expect(info?.textContent).toContain("1 bits set");
    expect(info?.textContent).toContain("1 bytes");
    // Writing a bitmap back would change its server-side type, so the details pane has no save button
    expect(document.querySelector("[data-slot='button'][aria-label='grid.save']")).toBeNull();
  });

  it("a truncated kvrocks bitmap shows a truncation notice with unknown total instead of empty text", async () => {
    // Past the preview limit the backend can't get the bitmap's exact length (total_bytes is empty), so the truncation banner must use the unknown-total text
    mocks.redisGetValue.mockResolvedValue({
      key_display: "bitmap-key",
      key_raw: "bitmap-key",
      ttl: -1,
      redis_type: "bitmap",
      data: {
        kind: "bitmap",
        content: { raw_base64: "gA==", encoding: "binary" },
        truncated: true,
        set_bits: 1,
      },
    });

    await mountViewer();

    const banner = document.querySelector("[data-redis-large-string-preview]");
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain("Only the first 1 B is loaded");
  });

  it("HyperLogLog shows the PFCOUNT cardinality estimate", async () => {
    mocks.redisGetValue.mockResolvedValue({
      key_display: "hll-key",
      key_raw: "hll-key",
      ttl: -1,
      redis_type: "hyperloglog",
      data: { kind: "hyperloglog", count: 42 },
    });

    await mountViewer();

    expect(document.body.textContent).toContain("42");
    expect(document.body.textContent).toContain("PFCOUNT cardinality estimate");
  });

  it("an unknown type shows the specific type name instead of blank", async () => {
    mocks.redisGetValue.mockResolvedValue({
      key_display: "ts-key",
      key_raw: "ts-key",
      ttl: -1,
      redis_type: "timeseries",
      data: { kind: "unknown", redis_type: "timeseries" },
    });

    await mountViewer();

    expect(document.body.textContent).toContain("timeseries");
    expect(document.body.textContent).toContain("Viewing this Redis type is not supported yet");
  });
});
