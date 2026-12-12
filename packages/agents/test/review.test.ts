import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { afterAll, describe, expect, it } from "vitest";
import { reviewCall } from "../src/review";
import { startTracing } from "../src/tracing";

const stopTracing = startTracing({ exporter: new InMemorySpanExporter() });
afterAll(() => stopTracing());

const input = {
  kind: "evening",
  endedAt: new Date("2026-12-13T15:30:00Z"),
  timeZone: "Asia/Kolkata",
  memory: [{ id: "aaa111", file: "semantic" as const, text: "Sumit is a close friend" }],
  transcript: [
    { role: "assistant" as const, text: "Shall we block prep for the interview?" },
    { role: "user" as const, text: "Yes, 2:15 to 2:45 tomorrow." },
  ],
  openDecisions: [{ id: 4, text: "Call Sumit." }],
};

function setup(responses: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses);
  const model = faux.getModel();
  return { models, ref: { provider: model.provider, modelId: model.id }, faux };
}

const call = (args: Record<string, unknown>) =>
  fauxAssistantMessage(
    fauxToolCall("record_review", {
      decisions: [],
      memory: [],
      summary: "s",
      resolved: [],
      ...args,
    }),
  );

describe("reviewCall", () => {
  it("returns what the model records and shows it the transcript and memory", async () => {
    let seen = "";
    const { models, ref } = setup([
      (context) => {
        seen = JSON.stringify(context.messages);
        return call({
          decisions: ["Prep for the interview from 2:15 to 2:45."],
          memory: [{ file: "procedural", text: "Prefers prep blocks of 30 minutes" }],
          summary: "Planned interview prep.",
          resolved: [{ id: 4, outcome: "dropped" }],
        });
      },
    ]);

    const { review, traceId } = await reviewCall(models, ref, input);

    expect(review).toEqual({
      decisions: ["Prep for the interview from 2:15 to 2:45."],
      memory: [{ file: "procedural", text: "Prefers prep blocks of 30 minutes" }],
      summary: "Planned interview prep.",
      resolved: [{ id: 4, outcome: "dropped" }],
    });
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(seen).toContain("Owner: Yes, 2:15 to 2:45 tomorrow.");
    expect(seen).toContain("(semantic) Sumit is a close friend");
    expect(seen).toContain("- [4] Call Sumit.");
  });

  it("makes the model retry when it records more than 5 decisions", async () => {
    const { models, ref, faux } = setup([
      call({ decisions: ["a", "b", "c", "d", "e", "f"] }),
      call({ decisions: ["a"] }),
    ]);
    const { review } = await reviewCall(models, ref, input);
    expect(faux.state.callCount).toBe(2);
    expect(review.decisions).toEqual(["a"]);
  });

  it("makes the model retry on an unknown decision id or a change without new text", async () => {
    const { models, ref, faux } = setup([
      call({ resolved: [{ id: 99, outcome: "kept" }] }),
      call({ resolved: [{ id: 4, outcome: "changed" }] }),
      call({ resolved: [{ id: 4, outcome: "changed", text: "Call Sumit on Friday." }] }),
    ]);
    const { review } = await reviewCall(models, ref, input);
    expect(faux.state.callCount).toBe(3);
    expect(review.resolved).toEqual([{ id: 4, outcome: "changed", text: "Call Sumit on Friday." }]);
  });

  it("fails when the model answers without calling the tool", async () => {
    const { models, ref } = setup([fauxAssistantMessage(fauxText("Great call!"))]);
    await expect(reviewCall(models, ref, input)).rejects.toThrow(
      "review agent did not call record_review",
    );
  });
});
