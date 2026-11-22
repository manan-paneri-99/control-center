import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import type { MutableModels } from "@earendil-works/pi-ai";

export function createAgent(
  models: MutableModels,
  provider: string,
  modelId: string,
  systemPrompt: string,
  tools: AgentTool[] = [],
): Agent {
  const model = models.getModel(provider, modelId);
  if (!model) throw new Error(`Unknown model ${provider}/${modelId}`);
  return new Agent({
    initialState: { systemPrompt, model, tools },
    streamFn: models.streamSimple.bind(models),
  });
}
