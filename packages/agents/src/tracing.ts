import type { Agent } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { LangfuseSpanProcessor, type LangfuseSpanProcessorParams } from "@langfuse/otel";
import { type LangfuseAgent, type LangfuseTool, startObservation } from "@langfuse/tracing";
import { NodeSDK } from "@opentelemetry/sdk-node";

export function startTracing(params: LangfuseSpanProcessorParams): () => Promise<void> {
  const sdk = new NodeSDK({ spanProcessors: [new LangfuseSpanProcessor(params)] });
  sdk.start();
  return () => sdk.shutdown();
}

/** The model request itself failed (credits, provider outage, network), not the agent's output. */
export class ModelRequestError extends Error {}

export interface TracedResult {
  text: string;
  traceId: string;
}

export async function promptTraced(
  agent: Agent,
  name: string,
  input: string,
): Promise<TracedResult> {
  const root = startObservation(name, { input }, { asType: "agent" });
  const tools = new Map<string, LangfuseTool>();

  const unsubscribe = agent.subscribe((event) => {
    if (event.type === "message_end" && event.message.role === "assistant") {
      recordGeneration(root, event.message);
    } else if (event.type === "tool_execution_start") {
      tools.set(
        event.toolCallId,
        root.startObservation(event.toolName, { input: event.args }, { asType: "tool" }),
      );
    } else if (event.type === "tool_execution_end") {
      const tool = tools.get(event.toolCallId);
      tool?.update({ output: event.result, level: event.isError ? "ERROR" : "DEFAULT" });
      tool?.end();
      tools.delete(event.toolCallId);
    }
  });

  try {
    await agent.prompt(input);
  } catch (err) {
    root.update({ level: "ERROR", statusMessage: String(err) });
    root.end();
    throw err;
  } finally {
    unsubscribe();
  }

  const last = agent.state.messages.findLast((m) => m.role === "assistant");
  if (last?.role === "assistant" && last.stopReason === "error") {
    const message = last.errorMessage ?? "model request failed";
    root.update({ level: "ERROR", statusMessage: message });
    root.end();
    throw new ModelRequestError(message);
  }
  const text = last?.role === "assistant" ? textOf(last) : "";
  root.update({ output: text });
  root.end();
  return { text, traceId: root.traceId };
}

function recordGeneration(root: LangfuseAgent, message: AssistantMessage): void {
  const generation = startObservation(
    message.model,
    {
      model: message.model,
      output: textOf(message),
      usageDetails: {
        input: message.usage.input,
        output: message.usage.output,
        cache_read: message.usage.cacheRead,
        cache_write: message.usage.cacheWrite,
      },
      costDetails: { total: message.usage.cost.total },
      level: message.stopReason === "error" ? "ERROR" : "DEFAULT",
      statusMessage: message.errorMessage,
    },
    {
      asType: "generation",
      startTime: new Date(message.timestamp),
      parentSpanContext: root.otelSpan.spanContext(),
    },
  );
  generation.end();
}

function textOf(message: AssistantMessage): string {
  return message.content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("");
}
