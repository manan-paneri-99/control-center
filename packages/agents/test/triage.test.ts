import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { afterAll, describe, expect, it } from "vitest";
import { startTracing } from "../src/tracing";
import { TRIAGE_PROMPT_HASH, triageEvent } from "../src/triage";

const stopTracing = startTracing({ exporter: new InMemorySpanExporter() });
afterAll(() => stopTracing());

const now = new Date("2026-11-22T10:00:00Z");
const email = (occurredAt = new Date("2026-11-22T09:55:00Z")) => ({
  source: "gmail",
  kind: "email",
  occurredAt,
  payload: { from: "bank@example.com", subject: "Card payment failed" },
});

function setup(responses: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses);
  const model = faux.getModel();
  return { models, ref: { provider: model.provider, modelId: model.id }, faux };
}

describe("triageEvent", () => {
  it("returns the decision the model records, with model and prompt hash", async () => {
    const { models, ref, faux } = setup([
      fauxAssistantMessage(
        fauxToolCall("record_decision", {
          urgency: "high",
          action: "alert_now",
          reason: "Your bank flagged a failed card payment.",
        }),
      ),
    ]);

    const result = await triageEvent(models, ref, email(), now, "Asia/Kolkata");

    expect(result.decision).toEqual({
      urgency: "high",
      action: "alert_now",
      remindAt: undefined,
      reason: "Your bank flagged a failed card payment.",
    });
    expect(result.model).toBe(ref.modelId);
    expect(result.promptHash).toBe(TRIAGE_PROMPT_HASH);
    expect(result.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(faux.state.callCount).toBe(1);
  });

  it("parses remind_at into a date", async () => {
    const { models, ref } = setup([
      fauxAssistantMessage(
        fauxToolCall("record_decision", {
          urgency: "normal",
          action: "remind_at",
          remind_at: "2026-11-25T10:00:00+05:30",
          reason: "Invoice due Friday.",
        }),
      ),
    ]);
    const result = await triageEvent(models, ref, email(), now);
    expect(result.decision.remindAt).toEqual(new Date("2026-11-25T04:30:00Z"));
  });

  it("lets the model retry after an invalid remind_at", async () => {
    const { models, ref, faux } = setup([
      fauxAssistantMessage(
        fauxToolCall("record_decision", { urgency: "normal", action: "remind_at", reason: "x" }),
      ),
      fauxAssistantMessage(
        fauxToolCall("record_decision", {
          urgency: "normal",
          action: "remind_at",
          remind_at: "2026-11-23T09:00:00Z",
          reason: "x",
        }),
      ),
    ]);
    const result = await triageEvent(models, ref, email(), now);
    expect(faux.state.callCount).toBe(2);
    expect(result.decision.remindAt).toEqual(new Date("2026-11-23T09:00:00Z"));
  });

  it("fails when the model answers without calling the tool", async () => {
    const { models, ref } = setup([fauxAssistantMessage(fauxText("Looks urgent!"))]);
    await expect(triageEvent(models, ref, email(), now)).rejects.toThrow(
      "triage agent did not call record_decision",
    );
  });

  it("downgrades alerts for items older than 24 hours to brief", async () => {
    const { models, ref } = setup([
      fauxAssistantMessage(
        fauxToolCall("record_decision", {
          urgency: "high",
          action: "alert_now",
          reason: "Urgent.",
        }),
      ),
    ]);
    const result = await triageEvent(models, ref, email(new Date("2026-11-20T09:00:00Z")), now);
    expect(result.decision).toMatchObject({ action: "brief", reason: "Urgent. (older than 24 h)" });
  });
});
