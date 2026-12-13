import { readFileSync } from "node:fs";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { MutableModels } from "@earendil-works/pi-ai";
import type { MemoryLine } from "@jarvis/core";
import { Type } from "typebox";
import { createAgent, type ModelRef } from "./agent";
import { promptTraced } from "./tracing";

export const DECISION_RULES = readFileSync(
  new URL("../prompts/decisions.md", import.meta.url),
  "utf8",
);
const PROMPT = `${readFileSync(new URL("../prompts/review.md", import.meta.url), "utf8")}\n${DECISION_RULES}`;

const ReviewParams = Type.Object({
  decisions: Type.Array(Type.String(), { maxItems: 5 }),
  memory: Type.Array(
    Type.Object({
      file: Type.Union([Type.Literal("semantic"), Type.Literal("procedural")]),
      text: Type.String(),
    }),
    { maxItems: 3 },
  ),
  summary: Type.String({ description: "2–4 sentences for the owner's daily log." }),
  resolved: Type.Array(
    Type.Object({
      id: Type.Integer(),
      outcome: Type.Union([Type.Literal("kept"), Type.Literal("changed"), Type.Literal("dropped")]),
      text: Type.Optional(Type.String({ description: "The new wording. Required for changed." })),
    }),
  ),
});

export interface ReviewInput {
  kind: string;
  endedAt: Date;
  timeZone: string;
  memory: MemoryLine[];
  transcript: { role: "user" | "assistant"; text: string }[];
  openDecisions: { id: number; text: string }[];
}

export interface Resolution {
  id: number;
  outcome: "kept" | "changed" | "dropped";
  text?: string;
}

export interface CallReview {
  decisions: string[];
  memory: { file: "semantic" | "procedural"; text: string }[];
  summary: string;
  resolved: Resolution[];
}

export async function reviewCall(
  models: MutableModels,
  model: ModelRef,
  input: ReviewInput,
): Promise<{ review: CallReview; traceId: string }> {
  let review: CallReview | undefined;
  const recordReview: AgentTool<typeof ReviewParams> = {
    name: "record_review",
    label: "Record review",
    description: "Record the decisions, memory proposals and summary for this call. Call once.",
    parameters: ReviewParams,
    async execute(_toolCallId, params) {
      const open = new Set(input.openDecisions.map((d) => d.id));
      const unknown = params.resolved.filter((r) => !open.has(r.id)).map((r) => r.id);
      if (unknown.length > 0) {
        throw new Error(
          `Unknown decision ids in resolved: ${unknown.join(", ")}. Use only ids shown in the message.`,
        );
      }
      if (params.resolved.some((r) => r.outcome === "changed" && !r.text?.trim())) {
        throw new Error("Every changed decision needs its new text.");
      }
      review = params;
      return {
        content: [{ type: "text", text: "Recorded." }],
        details: undefined,
        terminate: true,
      };
    },
  };

  const ended = input.endedAt.toLocaleString("en-GB", { timeZone: input.timeZone });
  const memory = input.memory.map((line) => `- (${line.file}) ${line.text}`).join("\n");
  const message = [
    `Call: ${input.kind}, ended ${ended} (owner timezone: ${input.timeZone})`,
    "",
    `Owner's memory:\n${memory || "(empty)"}`,
    "",
    "Unanswered decisions from earlier conversations:",
    input.openDecisions.map((d) => `- [${d.id}] ${d.text}`).join("\n") || "(none)",
    "",
    "Transcript:",
    ...input.transcript.map((l) => `${l.role === "user" ? "Owner" : "Jarvis"}: ${l.text}`),
  ].join("\n");
  const { traceId } = await promptTraced(
    createAgent(models, model, PROMPT, [recordReview]),
    `review:${input.kind}`,
    message,
  );
  if (!review) throw new Error("review agent did not call record_review");
  return { review, traceId };
}
