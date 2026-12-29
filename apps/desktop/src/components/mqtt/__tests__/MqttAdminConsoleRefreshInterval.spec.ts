// @vitest-environment happy-dom

import { createApp, nextTick, type App } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n, { loadLocaleMessages } from "@/i18n";
import MqttAdminConsole from "@/components/mqtt/MqttAdminConsole.vue";
import type { MqttBrokerInfo, MqttMessage } from "@/types/mqtt";

const { mqttGetMessagesMock, tabUiStateMock } = vi.hoisted(() => ({
  mqttGetMessagesMock: vi.fn(),
  tabUiStateMock: {
    initialState: {} as Record<string, unknown>,
    track: vi.fn(),
  },
}));

// A native select stands in for LightDropdown: same props, same update event.
vi.mock("@/components/ui/LightDropdown.vue", async () => {
  const { defineComponent, h } = await import("vue");
  return {
    default: defineComponent({
      props: { modelValue: { type: String, default: "" }, items: { type: Array, default: () => [] }, ariaLabel: { type: String, default: "" } },
      emits: ["update:modelValue"],
      setup(props, { emit }) {
        return () =>
          h(
            "select",
            { "aria-label": props.ariaLabel, value: props.modelValue, onChange: (event: Event) => emit("update:modelValue", (event.target as HTMLSelectElement).value) },
            (props.items as { value: string; label: string }[]).map((item) => h("option", { value: item.value, selected: item.value === props.modelValue }, item.label)),
          );
      },
    }),
  };
});

vi.mock("@/lib/tabs/tabUiState", () => ({
  useTabUiState: () => tabUiStateMock,
}));

vi.mock("@/lib/backend/api", () => ({
  mqttGetBrokerInfo: vi.fn(async (): Promise<MqttBrokerInfo> => ({
    brokerUrl: "mqtt://localhost:1883",
    clientId: "dbx-test",
    connected: true,
    protocolVersion: "5.0",
    subscriptionCount: 1,
  })),
  mqttListTopics: vi.fn(async () => [["sensors/temperature", "atmostonce"]]),
  mqttListSavedTopicConfigs: vi.fn(async () => [{ topic: "sensors/temperature", qos: "atmostonce", enabled: true, noLocal: false }]),
  mqttGetMessages: mqttGetMessagesMock,
  mqttSubscribe: vi.fn(),
  mqttUnsubscribe: vi.fn(),
  mqttSaveTopicConfig: vi.fn(),
  mqttDeleteTopicConfig: vi.fn(),
  mqttClearMessages: vi.fn(),
}));

const mountedApps: App[] = [];

function messageAt(index: number, topic = "sensors/temperature"): MqttMessage {
  return {
    topic,
    payloadBase64: btoa(`payload-${index}`),
    payloadText: `payload-${index}`,
    qos: 0,
    retain: false,
    receivedAtMs: Date.now(),
    direction: "received",
  };
}

async function mountConsole(initialState: Record<string, unknown> = {}) {
  tabUiStateMock.initialState = initialState;
  const container = document.createElement("div");
  document.body.append(container);
  const app = createApp(MqttAdminConsole, {
    connectionId: "mqtt-connection-refresh",
    initialTopic: "sensors/temperature",
  });
  mountedApps.push(app);
  app.use(i18n);
  app.mount(container);
  await nextTick();
  await Promise.resolve();
  await Promise.resolve();
  await nextTick();
  return container;
}

beforeEach(async () => {
  mqttGetMessagesMock.mockReset().mockResolvedValue([messageAt(0)]);
  tabUiStateMock.track.mockClear();
  tabUiStateMock.initialState = {};
  await loadLocaleMessages("en");
  i18n.global.locale.value = "en";
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  for (const app of mountedApps.splice(0)) app.unmount();
  document.body.innerHTML = "";
});

describe("MQTT console foreground refresh interval (issue #12829)", () => {
  it("polls the latest messages every 1 second (1000ms) by default and offers a refresh interval dropdown", async () => {
    const container = await mountConsole();
    expect(mqttGetMessagesMock).toHaveBeenCalledTimes(1);

    const intervalSelect = container.querySelector('select[aria-label="Refresh Interval"]') as HTMLSelectElement | null;
    expect(intervalSelect).toBeTruthy();
    expect(intervalSelect!.value).toBe("1000");

    const optionValues = Array.from(intervalSelect!.options).map((opt) => opt.value);
    expect(optionValues).toEqual(["1000", "2000", "3000", "5000"]);

    const optionLabels = Array.from(intervalSelect!.options).map((opt) => opt.textContent?.trim());
    expect(optionLabels).toEqual(["1s", "2s", "3s", "5s"]);

    // Advancing 1000ms triggers the next poll
    await vi.advanceTimersByTimeAsync(1000);
    expect(mqttGetMessagesMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1000);
    expect(mqttGetMessagesMock).toHaveBeenCalledTimes(3);
  });

  it("polls at the new interval after switching to 2 seconds", async () => {
    const container = await mountConsole();
    expect(mqttGetMessagesMock).toHaveBeenCalledTimes(1);

    const intervalSelect = container.querySelector('select[aria-label="Refresh Interval"]') as HTMLSelectElement | null;
    expect(intervalSelect).toBeTruthy();

    intervalSelect!.value = "2000";
    intervalSelect!.dispatchEvent(new Event("change"));
    await nextTick();

    mqttGetMessagesMock.mockClear();

    // 1000ms should NOT trigger poll with 2000ms interval
    await vi.advanceTimersByTimeAsync(1000);
    expect(mqttGetMessagesMock).not.toHaveBeenCalled();

    // Reaching 2000ms triggers the poll
    await vi.advanceTimersByTimeAsync(1000);
    expect(mqttGetMessagesMock).toHaveBeenCalledTimes(1);

    // Another 2000ms triggers again
    await vi.advanceTimersByTimeAsync(2000);
    expect(mqttGetMessagesMock).toHaveBeenCalledTimes(2);
  });

  it("restores the refresh interval from the saved Tab UI State", async () => {
    const container = await mountConsole({ pollingIntervalMs: 3000 });
    const intervalSelect = container.querySelector('select[aria-label="Refresh Interval"]') as HTMLSelectElement | null;
    expect(intervalSelect).toBeTruthy();
    expect(intervalSelect!.value).toBe("3000");

    mqttGetMessagesMock.mockClear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(mqttGetMessagesMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    expect(mqttGetMessagesMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to the default 1 second when the Tab UI State interval is invalid", async () => {
    const container = await mountConsole({ pollingIntervalMs: 9999 });
    const intervalSelect = container.querySelector('select[aria-label="Refresh Interval"]') as HTMLSelectElement | null;
    expect(intervalSelect).toBeTruthy();
    expect(intervalSelect!.value).toBe("1000");

    mqttGetMessagesMock.mockClear();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mqttGetMessagesMock).toHaveBeenCalledTimes(1);
  });
});
