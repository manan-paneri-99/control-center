import type { TracedResult } from "@jarvis/agents";
import type { ReplyHandler } from "@jarvis/core";

export type Ask = (question: string) => Promise<TracedResult>;

export function createCommandHandler(ask: Ask): ReplyHandler {
  return async ({ text }) => {
    if (text === "/ping") return "pong";
    if (text.startsWith("/ask ")) {
      const result = await ask(text.slice("/ask ".length).trim());
      return `${result.text}\n\ntrace: ${result.traceId}`;
    }
    return undefined;
  };
}
