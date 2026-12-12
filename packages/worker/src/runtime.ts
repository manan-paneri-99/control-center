import { fileURLToPath } from "node:url";
import { createModels, type MutableModels } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import type { ModelRef } from "@jarvis/agents";
import { type Env, requireEnv } from "@jarvis/core";

export const DB_PATH = fileURLToPath(new URL("../../../data/jarvis.db", import.meta.url));
export const MEMORY_DIR = fileURLToPath(new URL("../../../memory/", import.meta.url));

/** Default model per role, as provider/model; override with JARVIS_MODEL_<ROLE>. */
export const MODELS = {
  triage: "anthropic/claude-haiku-5-5",
  briefing: "anthropic/claude-sonnet-5-5",
  ask: "anthropic/claude-haiku-5-5",
  review: "anthropic/claude-sonnet-5-5",
};
export type ModelRole = keyof typeof MODELS;

const PROVIDERS = {
  anthropic: { create: anthropicProvider, apiKey: "ANTHROPIC_API_KEY" },
  deepseek: { create: deepseekProvider, apiKey: "DEEPSEEK_API_KEY" },
  openai: { create: openaiProvider, apiKey: "OPENAI_API_KEY" },
  openrouter: { create: openrouterProvider, apiKey: "OPENROUTER_API_KEY" },
};

export const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
export const CALL_API_PORT = 7319;
export const CALL_SLOTS = [
  { kind: "morning", at: "08:30" },
  { kind: "evening", at: "21:00" },
] as const;

/** Resolves each role's model, registers only the providers in use, and fails fast on bad config. */
export function createModelRegistry(env: Env): {
  models: MutableModels;
  roles: Record<ModelRole, ModelRef>;
} {
  const roles = {} as Record<ModelRole, ModelRef>;
  for (const [role, fallback] of Object.entries(MODELS) as [ModelRole, string][]) {
    const name = `JARVIS_MODEL_${role.toUpperCase()}`;
    const value = env[name] || fallback;
    const slash = value.indexOf("/");
    if (slash < 1) throw new Error(`${name}: expected provider/model, got "${value}"`);
    roles[role] = { provider: value.slice(0, slash), modelId: value.slice(slash + 1) };
  }

  const models = createModels();
  for (const id of new Set(Object.values(roles).map((r) => r.provider))) {
    const provider = PROVIDERS[id as keyof typeof PROVIDERS];
    if (!provider) {
      throw new Error(`Unknown model provider "${id}" (use ${Object.keys(PROVIDERS).join(", ")})`);
    }
    requireEnv(env, [provider.apiKey]);
    models.setProvider(provider.create());
  }
  for (const [role, ref] of Object.entries(roles)) {
    if (!models.getModel(ref.provider, ref.modelId)) {
      throw new Error(`Unknown model for ${role}: ${ref.provider}/${ref.modelId}`);
    }
  }
  return { models, roles };
}
