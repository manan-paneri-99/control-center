import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { afterAll, describe, expect, it } from "vitest";
import { createAgent } from "../src/agent";
import { ModelRequestError, promptTraced, startTracing } from "../src/tracing";

const exporter = new InMemorySpanExporter();
const stopTracing = startTracing({ exporter, flushAt: 1 });
afterAll(() => stopTracing());

describe("promptTraced", () => {
  it("returns the reply and records an agent span with a child generation", async () => {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    faux.setResponses([fauxAssistantMessage("pong")]);
    const model = faux.getModel();
    const agent = createAgent(
      models,
      { provider: model.provider, modelId: model.id },
      "Reply with exactly: pong",
    );

    const result = await promptTraced(agent, "smoke", "ping");
    await new Promise((r) => setTimeout(r, 50));

    expect(result.text).toBe("pong");
    const spans = exporter.getFinishedSpans();
    const root = spans.find((s) => s.name === "smoke");
    const generation = spans.find((s) => s.name === model.id);
    expect(root?.spanContext().traceId).toBe(result.traceId);
    expect(root?.attributes["langfuse.observation.type"]).toBe("agent");
    expect(generation?.attributes["langfuse.observation.type"]).toBe("generation");
    expect(generation?.parentSpanContext?.spanId).toBe(root?.spanContext().spanId);
  });

  it("throws the provider error when the model request fails", async () => {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    faux.setResponses([
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "Your credit balance is too low",
      }),
    ]);
    const model = faux.getModel();
    const agent = createAgent(models, { provider: model.provider, modelId: model.id }, "x");

    const error = await promptTraced(agent, "fails", "ping").catch((err) => err);
    expect(error).toBeInstanceOf(ModelRequestError);
    expect(error.message).toBe("Your credit balance is too low");
  });

  it("rejects an unknown model", () => {
    expect(() =>
      createAgent(createModels(), { provider: "anthropic", modelId: "nope" }, "x"),
    ).toThrow("Unknown model anthropic/nope");
  });
});
