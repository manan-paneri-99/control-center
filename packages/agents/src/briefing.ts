import { readFileSync } from "node:fs";
import type { MutableModels } from "@earendil-works/pi-ai";
import type { MemoryLine } from "@jarvis/core";
import { createAgent, type ModelRef } from "./agent";
import { promptTraced } from "./tracing";

const PROMPT = readFileSync(new URL("../prompts/briefing.md", import.meta.url), "utf8");

export interface BriefingItem {
  action: string;
  reason: string;
  details: string[];
}

export interface BriefingMeeting {
  summary: string;
  start: string;
  end: string;
  myResponse: string | undefined;
}

export interface BriefingInput {
  kind: string;
  now: Date;
  timeZone: string;
  memory: MemoryLine[];
  items: BriefingItem[];
  calendar: BriefingMeeting[];
  /** The latest reviewed call: its summary and its decisions with the owner's answers. */
  previousCall?: {
    kind: string;
    summary: string | undefined;
    decisions: { text: string; status: string }[];
  };
  /** Decisions from earlier calls the owner has not answered on Telegram. */
  openDecisions?: { text: string; createdAt: Date }[];
}

export function briefingMessage(input: BriefingInput): string {
  const time = (iso: string, style: Intl.DateTimeFormatOptions) =>
    new Date(iso).toLocaleString("en-GB", { timeZone: input.timeZone, ...style });
  const local = input.now.toLocaleString("en-GB", {
    timeZone: input.timeZone,
    dateStyle: "full",
    timeStyle: "short",
  });
  const calendar =
    input.calendar
      .map(
        (m) =>
          `- ${time(m.start, { weekday: "short", hour: "2-digit", minute: "2-digit" })}–${time(m.end, { hour: "2-digit", minute: "2-digit" })} ${m.summary}${m.myResponse ? ` (you: ${m.myResponse})` : ""}`,
      )
      .join("\n") || "(none)";
  const memory = input.memory.map((l) => `- (${l.file}) ${l.text}`).join("\n") || "(none)";
  const items =
    input.items.map((i) => `- [${i.action}] ${i.reason}\n  ${i.details.join(" | ")}`).join("\n") ||
    "(none)";
  return [
    `Call: ${input.kind}`,
    `Owner's local time: ${local} (${input.timeZone})`,
    "",
    "Memory:",
    memory,
    "",
    "Calendar, next 24 hours:",
    calendar,
    "",
    "Triaged items from the last 24 hours:",
    items,
    ...(input.openDecisions?.length
      ? [
          "",
          "Unanswered decisions from earlier calls:",
          ...input.openDecisions.map(
            (d) =>
              `- (${time(d.createdAt.toISOString(), { day: "numeric", month: "short" })}) ${d.text}`,
          ),
        ]
      : []),
    ...(input.previousCall
      ? [
          "",
          `Earlier ${input.previousCall.kind} call:`,
          input.previousCall.summary ?? "(no summary)",
          "Its decisions:",
          ...(input.previousCall.decisions.length
            ? input.previousCall.decisions.map((d) => `- (${d.status}) ${d.text}`)
            : ["(none)"]),
        ]
      : []),
  ].join("\n");
}

export async function writeBriefing(
  models: MutableModels,
  model: ModelRef,
  input: BriefingInput,
): Promise<{ briefing: string; traceId: string }> {
  const { text, traceId } = await promptTraced(
    createAgent(models, model, PROMPT),
    `briefing:${input.kind}`,
    briefingMessage(input),
  );
  if (!text.trim()) throw new Error("briefing agent returned no text");
  return { briefing: text.trim(), traceId };
}
