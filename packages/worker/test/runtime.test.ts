import { describe, expect, it } from "vitest";
import { createModelRegistry } from "../src/runtime";

const keys = { ANTHROPIC_API_KEY: "a" };

describe("createModelRegistry", () => {
  it("uses the default model for each role", () => {
    const { roles, models } = createModelRegistry(keys);
    expect(roles).toEqual({
      triage: { provider: "anthropic", modelId: "claude-haiku-5-5" },
      briefing: { provider: "anthropic", modelId: "claude-sonnet-5-5" },
      ask: { provider: "anthropic", modelId: "claude-haiku-5-5" },
      review: { provider: "anthropic", modelId: "claude-sonnet-5-5" },
    });
    expect(models.getProviders().map((p) => p.id)).toEqual(["anthropic"]);
  });

  it("switches a role from the environment and registers only the providers in use", () => {
    const { roles, models } = createModelRegistry({
      ...keys,
      DEEPSEEK_API_KEY: "d",
      OPENAI_API_KEY: "o",
      JARVIS_MODEL_TRIAGE: "deepseek/deepseek-flash",
      JARVIS_MODEL_ASK: "openai/gpt-4.1-mini",
    });
    expect(roles.triage).toEqual({ provider: "deepseek", modelId: "deepseek-flash" });
    expect(roles.ask).toEqual({ provider: "openai", modelId: "gpt-4.1-mini" });
    expect(
      models
        .getProviders()
        .map((p) => p.id)
        .sort(),
    ).toEqual(["anthropic", "deepseek", "openai"]);
  });

  it("keeps slashes in the model id for routed providers", () => {
    const { roles } = createModelRegistry({
      ...keys,
      OPENROUTER_API_KEY: "r",
      JARVIS_MODEL_TRIAGE: "openrouter/anthropic/claude-haiku-5.5",
    });
    expect(roles.triage).toEqual({ provider: "openrouter", modelId: "anthropic/claude-haiku-5.5" });
  });

  it("fails at startup on a bad value, unknown provider or model, or a missing key", () => {
    expect(() => createModelRegistry({ ...keys, JARVIS_MODEL_ASK: "haiku" })).toThrow(
      'JARVIS_MODEL_ASK: expected provider/model, got "haiku"',
    );
    expect(() => createModelRegistry({ ...keys, JARVIS_MODEL_ASK: "acme/x" })).toThrow(
      'Unknown model provider "acme"',
    );
    expect(() => createModelRegistry({ ...keys, JARVIS_MODEL_ASK: "anthropic/nope" })).toThrow(
      "Unknown model for ask: anthropic/nope",
    );
    expect(() =>
      createModelRegistry({ ...keys, JARVIS_MODEL_TRIAGE: "deepseek/deepseek-flash" }),
    ).toThrow("Missing environment variables: DEEPSEEK_API_KEY");
    expect(() => createModelRegistry({})).toThrow(
      "Missing environment variables: ANTHROPIC_API_KEY",
    );
  });
});
