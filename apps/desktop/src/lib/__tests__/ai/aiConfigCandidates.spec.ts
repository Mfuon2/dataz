import { describe, expect, it } from "vitest";
import { getAiConfigRequiresApiKey, isAiConfigMissingRequiredApiKey, isAiConfigModelCandidate } from "@/lib/ai/aiConfigCandidates";
import type { AiConfig } from "@/types/ai";

function config(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    provider: "openai",
    apiKey: "secret",
    authMethod: "bearer",
    endpoint: "https://api.example.com/v1",
    model: "gpt-default",
    apiStyle: "completions",
    ...overrides,
  };
}

describe("isAiConfigModelCandidate", () => {
  it("accepts discovered models when the default model is empty", () => {
    expect(isAiConfigModelCandidate(config({ model: "", models: [{ name: "gpt-new" }] }), true)).toBe(true);
  });

  it("keeps endpoint and required API key validation", () => {
    expect(isAiConfigModelCandidate(config({ endpoint: "" }), true)).toBe(false);
    expect(isAiConfigModelCandidate(config({ apiKey: "" }), true)).toBe(false);
  });

  it.each(["codex-cli", "claude-code-cli", "opencode-cli", "pi-agent-cli", "cursor-cli", "grok-cli", "codebuddy-cli", "qoder-cli"] as const)("keeps %s configs eligible without endpoint, API key, or model metadata", (provider) => {
    expect(
      isAiConfigModelCandidate(
        config({
          provider,
          endpoint: "",
          apiKey: "",
          model: "",
          models: [],
        }),
        false,
      ),
    ).toBe(true);
  });

  it.each(["codex-cli", "claude-code-cli", "opencode-cli", "pi-agent-cli", "cursor-cli", "grok-cli", "codebuddy-cli", "qoder-cli"] as const)("filters existing %s configs when local CLI providers are unavailable", (provider) => {
    expect(
      isAiConfigModelCandidate(
        config({
          provider,
          endpoint: "",
          apiKey: "",
          model: "default",
        }),
        false,
        false,
      ),
    ).toBe(false);
  });
  it("rejects a model candidate that is missing a required API key", () => {
    expect(isAiConfigMissingRequiredApiKey("", true)).toBe(true);
    expect(isAiConfigMissingRequiredApiKey("   ", true)).toBe(true);
    expect(isAiConfigMissingRequiredApiKey("sk-test", true)).toBe(false);
    expect(isAiConfigMissingRequiredApiKey("", false)).toBe(false);
    expect(isAiConfigModelCandidate(config({ apiKey: "" }), true)).toBe(false);
    expect(isAiConfigModelCandidate(config({ apiKey: "sk-test" }), true)).toBe(true);
  });

  it("allows a blank API key when the provider does not require one", () => {
    expect(isAiConfigModelCandidate(config({ provider: "openai-compatible", apiKey: "" }), false)).toBe(true);
  });

  it("resolves the required-key rule from provider and endpoint, matching the model selector", () => {
    expect(getAiConfigRequiresApiKey("openai-compatible", "https://apinebula.ai/v1")).toBe(true);
    expect(getAiConfigRequiresApiKey("openai-compatible", "http://localhost:8000/v1")).toBe(false);
  });
});
