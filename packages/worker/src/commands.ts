import type { TracedResult } from "@jarvis/agents";
import type { MemoryLine, ReplyHandler } from "@jarvis/core";
import type { DecisionMemory, ProposedItem, TriageStats } from "@jarvis/store";

export interface CommandDeps {
  ask(question: string): Promise<TracedResult>;
  triageStats(): TriageStats;
  remember(fact: string): MemoryLine;
  why(decisionId: number): DecisionMemory | undefined;
  call(): Promise<void>;
  applyEdit(text: string): ProposedItem | undefined;
  cancelEdit(): ProposedItem | undefined;
}

function formatWhy(decisionId: number, memory: DecisionMemory | undefined): string {
  if (!memory) return `No decision #${decisionId}.`;
  const head = `#${memory.decisionId} ${memory.action} (${memory.urgency}): ${memory.reason}`;
  if (memory.memoryUsed.length === 0) return `${head}\n\nNo memory lines used.`;
  const lines = memory.memoryUsed.map((l) => `[${l.id}] (${l.file}) ${l.text}`);
  return `${head}\n\nMemory used:\n${lines.join("\n")}`;
}

function formatTriageStats(stats: TriageStats): string {
  const { alert_now, remind_at, brief, ignore } = stats.byAction;
  const rated = stats.up + stats.down;
  const ratio = rated > 0 ? ` (${Math.round((100 * stats.up) / rated)}% 👍)` : "";
  return [
    "Triage, last 7 days:",
    `alert_now ${alert_now} · remind_at ${remind_at} · brief ${brief} · ignore ${ignore}`,
    `Feedback: 👍 ${stats.up} / 👎 ${stats.down}${ratio}`,
  ].join("\n");
}

export function createCommandHandler(deps: CommandDeps): ReplyHandler {
  return async ({ text }) => {
    if (text === "/ping") return "pong";
    if (text === "/cancel") {
      const kept = deps.cancelEdit();
      return kept ? `Kept as it is:\n${kept.text}` : "Nothing to cancel.";
    }
    if (text === "/triage stats") return formatTriageStats(deps.triageStats());
    if (text === "/call") {
      await deps.call();
      return undefined;
    }
    if (text.startsWith("/remember ")) {
      const line = deps.remember(text.slice("/remember ".length));
      return `Remembered [${line.id}] ${line.text}`;
    }
    const why = /^\/why #?(\d+)$/.exec(text);
    if (why) {
      const id = Number(why[1]);
      return formatWhy(id, deps.why(id));
    }
    if (text.startsWith("/ask ")) {
      const result = await deps.ask(text.slice("/ask ".length).trim());
      return `${result.text}\n\ntrace: ${result.traceId}`;
    }
    if (!text.startsWith("/")) {
      const edited = deps.applyEdit(text.trim());
      if (edited) return `Updated:\n${edited.text}`;
    }
    return undefined;
  };
}
