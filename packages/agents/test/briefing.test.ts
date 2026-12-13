import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { afterAll, describe, expect, it } from "vitest";
import { briefingMessage, writeBriefing } from "../src/briefing";
import { startTracing } from "../src/tracing";

const stopTracing = startTracing({ exporter: new InMemorySpanExporter() });
afterAll(() => stopTracing());

const input = {
  kind: "morning",
  now: new Date("2026-11-23T03:00:00Z"),
  timeZone: "Asia/Kolkata",
  memory: [{ id: "a", file: "semantic" as const, text: "Interviewing for backend roles" }],
  items: [
    {
      action: "remind_at",
      reason: "Interview at 17:00.",
      details: ["Subject: Ambient.ai interview"],
    },
  ],
  calendar: [
    {
      summary: "Ambient.ai interview",
      start: "2026-11-23T11:30:00Z",
      end: "2026-11-23T12:30:00Z",
      myResponse: "accepted",
    },
  ],
};

describe("briefing", () => {
  it("gives the model the call kind, local time, memory and items", () => {
    expect(briefingMessage(input)).toBe(
      [
        "Call: morning",
        "Owner's local time: Monday, 23 November 2026 at 08:30 (Asia/Kolkata)",
        "",
        "Memory:",
        "- (semantic) Interviewing for backend roles",
        "",
        "Calendar, next 24 hours:",
        "- Mon 17:00–18:00 Ambient.ai interview (you: accepted)",
        "",
        "Triaged items from the last 24 hours:",
        "- [remind_at] Interview at 17:00.",
        "  Subject: Ambient.ai interview",
      ].join("\n"),
    );
    const empty = briefingMessage({ ...input, memory: [], items: [], calendar: [] });
    expect(empty).toContain("Memory:\n(none)");
    expect(empty).toContain("Calendar, next 24 hours:\n(none)");
  });

  it("adds the earlier call's summary and decisions with their status for the evening review", () => {
    const message = briefingMessage({
      ...input,
      kind: "evening",
      previousCall: {
        kind: "morning",
        summary: "Planned the day.",
        decisions: [
          { text: "Prep at 3.", status: "confirmed" },
          { text: "Scenarios on Telegram.", status: "rejected" },
        ],
      },
    });
    expect(
      message.endsWith(
        "Earlier morning call:\nPlanned the day.\nIts decisions:\n- (confirmed) Prep at 3.\n- (rejected) Scenarios on Telegram.",
      ),
    ).toBe(true);
    expect(
      briefingMessage({
        ...input,
        previousCall: { kind: "adhoc", summary: undefined, decisions: [] },
      }).endsWith("Earlier adhoc call:\n(no summary)\nIts decisions:\n(none)"),
    ).toBe(true);
  });

  it("lists unanswered decisions with the day they were proposed, only when there are any", () => {
    const message = briefingMessage({
      ...input,
      openDecisions: [
        {
          text: "Prep for the interview from 2:15 to 2:45.",
          createdAt: new Date("2026-11-22T15:30:00Z"),
        },
      ],
    });
    expect(message).toContain(
      "\n\nUnanswered decisions from earlier calls:\n- (22 Nov) Prep for the interview from 2:15 to 2:45.",
    );
    expect(briefingMessage({ ...input, openDecisions: [] })).not.toContain("Unanswered");
  });

  it("returns the model's instructions and trace id", async () => {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    faux.setResponses([fauxAssistantMessage("  You are Jarvis. Start with the interview.  ")]);
    const model = faux.getModel();

    const result = await writeBriefing(
      models,
      { provider: model.provider, modelId: model.id },
      input,
    );

    expect(result.briefing).toBe("You are Jarvis. Start with the interview.");
    expect(result.traceId).toMatch(/^[0-9a-f]{32}$/);
  });
});
