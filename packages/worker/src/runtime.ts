import { fileURLToPath } from "node:url";
import { createModels, type MutableModels } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import type { ModelRef } from "@jarvis/agents";

export const DB_PATH = fileURLToPath(new URL("../../../data/jarvis.db", import.meta.url));
export const MEMORY_DIR = fileURLToPath(new URL("../../../memory/", import.meta.url));

export const ASK_MODEL: ModelRef = { provider: "anthropic", modelId: "claude-haiku-5-5" };
export const TRIAGE_MODEL: ModelRef = { provider: "anthropic", modelId: "claude-haiku-5-5" };

export function createModelRegistry(): MutableModels {
  const models = createModels();
  models.setProvider(anthropicProvider());
  return models;
}
