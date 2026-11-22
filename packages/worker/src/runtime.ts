import { fileURLToPath } from "node:url";
import { createModels, type MutableModels } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import type { ModelRef } from "@jarvis/agents";

export const DB_PATH = fileURLToPath(new URL("../../../data/jarvis.db", import.meta.url));
export const MEMORY_DIR = fileURLToPath(new URL("../../../memory/", import.meta.url));

export const ASK_MODEL: ModelRef = { provider: "anthropic", modelId: "claude-haiku-5-5" };
export const TRIAGE_MODEL: ModelRef = { provider: "anthropic", modelId: "claude-haiku-5-5" };
export const BRIEFING_MODEL: ModelRef = { provider: "anthropic", modelId: "claude-sonnet-5-5" };

export const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
export const CALL_API_PORT = 7319;
export const CALL_SLOTS = [
  { kind: "morning", at: "08:30" },
  { kind: "evening", at: "21:00" },
] as const;

export function createModelRegistry(): MutableModels {
  const models = createModels();
  models.setProvider(anthropicProvider());
  return models;
}
