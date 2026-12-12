import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { MutableModels } from "@earendil-works/pi-ai";
import {
  type MemoryLine,
  TRIAGE_ACTIONS,
  type TriageAction,
  URGENCIES,
  type Urgency,
} from "@jarvis/core";
import { Type } from "typebox";
import { createAgent, type ModelRef } from "./agent";
import { promptTraced } from "./tracing";

const PROMPT = readFileSync(new URL("../prompts/triage.md", import.meta.url), "utf8");
export const TRIAGE_PROMPT_HASH = createHash("sha256").update(PROMPT).digest("hex").slice(0, 12);

const ALERT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const DecisionParams = Type.Object({
  urgency: Type.Union(URGENCIES.map((u) => Type.Literal(u))),
  action: Type.Union(TRIAGE_ACTIONS.map((a) => Type.Literal(a))),
  remind_at: Type.Optional(
    Type.String({ description: "ISO 8601 timestamp with offset. Required only for remind_at." }),
  ),
  reason: Type.String({ description: "One short sentence shown to the owner." }),
  memory_used: Type.Array(Type.String(), {
    description: "Ids of memory lines that influenced the decision; empty if none.",
  }),
});

export interface TriageInput {
  source: string;
  kind: string;
  occurredAt: Date;
  payload: unknown;
}

export interface TriageDecision {
  urgency: Urgency;
  action: TriageAction;
  remindAt?: Date;
  reason: string;
  memoryUsed: MemoryLine[];
}

export interface TriageResult {
  decision: TriageDecision;
  traceId: string;
  model: string;
  promptHash: string;
}

export interface TriageOptions {
  memory?: MemoryLine[];
  now?: Date;
  timeZone?: string;
  traceName?: string;
}

function renderMemory(memory: MemoryLine[]): string {
  if (memory.length === 0) return "Memory: (empty)";
  const section = (file: MemoryLine["file"]) =>
    memory
      .filter((line) => line.file === file)
      .map((line) => `[${line.id}] ${line.text}`)
      .join("\n") || "(none)";
  return `Memory, semantic:\n${section("semantic")}\n\nMemory, procedural:\n${section("procedural")}`;
}

export async function triageEvent(
  models: MutableModels,
  model: ModelRef,
  input: TriageInput,
  options: TriageOptions = {},
): Promise<TriageResult> {
  const memory = options.memory ?? [];
  const now = options.now ?? new Date();
  const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const memoryById = new Map(memory.map((line) => [line.id, line]));
  let decision: TriageDecision | undefined;
  const recordDecision: AgentTool<typeof DecisionParams> = {
    name: "record_decision",
    label: "Record decision",
    description: "Record the triage decision for this item. Call exactly once.",
    parameters: DecisionParams,
    async execute(_toolCallId, params) {
      const remindAt = params.remind_at ? new Date(params.remind_at) : undefined;
      if (params.action === "remind_at" && (!remindAt || Number.isNaN(remindAt.getTime()))) {
        throw new Error("remind_at must be a valid ISO 8601 timestamp when action is remind_at");
      }
      if (params.action === "remind_at" && remindAt && remindAt <= now) {
        throw new Error(
          `remind_at must be after the current time (${now.toISOString()}). If the moment has passed, use brief.`,
        );
      }
      const unknown = params.memory_used.filter((id) => !memoryById.has(id));
      if (unknown.length > 0) {
        throw new Error(
          `Unknown memory ids: ${unknown.join(", ")}. Use only ids shown in the message.`,
        );
      }
      decision = {
        urgency: params.urgency,
        action: params.action,
        remindAt: params.action === "remind_at" ? remindAt : undefined,
        reason: params.reason,
        memoryUsed: [...new Set(params.memory_used)].map((id) => memoryById.get(id) as MemoryLine),
      };
      return {
        content: [{ type: "text", text: "Recorded." }],
        details: undefined,
        terminate: true,
      };
    },
  };

  const agent = createAgent(models, model, PROMPT, [recordDecision]);
  const message = [
    `Current time: ${now.toISOString()} (owner timezone: ${timeZone})`,
    `Source: ${input.source} (${input.kind}), received ${input.occurredAt.toISOString()}`,
    "",
    renderMemory(memory),
    "",
    "Item:",
    JSON.stringify(input.payload, null, 2),
  ].join("\n");
  const { traceId } = await promptTraced(agent, options.traceName ?? "triage", message);
  if (!decision) throw new Error("triage agent did not call record_decision");

  if (
    decision.action === "alert_now" &&
    now.getTime() - input.occurredAt.getTime() > ALERT_MAX_AGE_MS
  ) {
    decision = { ...decision, action: "brief", reason: `${decision.reason} (older than 24 h)` };
  }
  return { decision, traceId, model: model.modelId, promptHash: TRIAGE_PROMPT_HASH };
}
