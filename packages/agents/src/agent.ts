import { Agent } from "@earendil-works/pi-agent-core";
import type { MutableModels } from "@earendil-works/pi-ai";

export function createAgent(
  models: MutableModels,
  provider: string,
  modelId: string,
  systemPrompt: string,
): Agent {
  const model = models.getModel(provider, modelId);
  if (!model) throw new Error(`Unknown model ${provider}/${modelId}`);
  return new Agent({
    initialState: { systemPrompt, model },
    streamFn: models.streamSimple.bind(models),
  });
}
