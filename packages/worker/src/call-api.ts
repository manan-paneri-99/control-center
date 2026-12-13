import { createServer } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { DECISION_RULES } from "@jarvis/agents";
import {
  getCall,
  markCallStarted,
  recordCallTranscript,
  type TranscriptLine,
  type TurnLatency,
} from "@jarvis/store";

export async function startCallApi(
  db: DatabaseSync,
  port: number,
  onCompleted: (callId: number) => void = () => {},
): Promise<{ port: number; close(): Promise<void> }> {
  const server = createServer(async (req, res) => {
    const match = /^\/calls\/(\d+)\/(briefing|transcript)$/.exec(req.url ?? "");
    const call = match ? getCall(db, Number(match[1])) : undefined;
    if (!match || !call) return void res.writeHead(404).end();

    if (match[2] === "briefing" && req.method === "GET") {
      if (!call.briefing) return void res.writeHead(404).end();
      markCallStarted(db, call.id);
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(
        JSON.stringify({ briefing: call.briefing, kind: call.kind, rules: DECISION_RULES }),
      );
    }
    if (match[2] === "transcript" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const { transcript, turn_latencies } = JSON.parse(body) as {
        transcript: TranscriptLine[];
        turn_latencies: TurnLatency[];
      };
      recordCallTranscript(db, call.id, transcript, turn_latencies);
      res.writeHead(204).end();
      return onCompleted(call.id);
    }
    res.writeHead(405).end();
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    port: (server.address() as { port: number }).port,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
