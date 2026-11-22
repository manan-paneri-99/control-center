import type { TracedResult } from "@jarvis/agents";
import type { ReplyHandler } from "@jarvis/core";
import type { TriageStats } from "@jarvis/store";

export interface CommandDeps {
  ask(question: string): Promise<TracedResult>;
  triageStats(): TriageStats;
}

export function formatTriageStats(stats: TriageStats): string {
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
    if (text === "/triage stats") return formatTriageStats(deps.triageStats());
    if (text.startsWith("/ask ")) {
      const result = await deps.ask(text.slice("/ask ".length).trim());
      return `${result.text}\n\ntrace: ${result.traceId}`;
    }
    return undefined;
  };
}
