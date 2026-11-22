import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import type { MutableModels } from "@earendil-works/pi-ai";

export interface ModelRef {
  provider: string;
  modelId: string;
}

export function createAgent(
  models: MutableModels,
  ref: ModelRef,
  systemPrompt: string,
  tools: AgentTool[] = [],
): Agent {
  const model = models.getModel(ref.provider, ref.modelId);
  if (!model) throw new Error(`Unknown model ${ref.provider}/${ref.modelId}`);
  return new Agent({
    initialState: { systemPrompt, model, tools },
    streamFn: models.streamSimple.bind(models),
  });
}
