import type { DatabaseSync } from "node:sqlite";
import type { ActionResult, Button } from "@jarvis/core";
import { type CallKind, createCall, hasCall, markCallMissed, unjoinedCalls } from "@jarvis/store";
import { AccessToken, RoomAgentDispatch, RoomConfiguration } from "livekit-server-sdk";

const MINUTE = 60_000;
const JOIN_WINDOW_MS = 30 * MINUTE;
const LATE_LIMIT_MS = 60 * MINUTE;
export const AGENT_NAME = "jarvis";

export interface CallSlot {
  kind: Exclude<CallKind, "adhoc">;
  at: string;
}

export interface LiveKitConfig {
  url: string;
  apiKey: string;
  apiSecret: string;
  pageUrl: string;
}

export async function createCallLink(
  config: LiveKitConfig,
  callId: number,
  ttlSeconds = 1800,
): Promise<string> {
  const token = new AccessToken(config.apiKey, config.apiSecret, {
    identity: "owner",
    ttl: ttlSeconds,
  });
  token.addGrant({ roomJoin: true, room: `call-${callId}`, canPublish: true, canSubscribe: true });
  token.roomConfig = new RoomConfiguration({
    agents: [
      new RoomAgentDispatch({
        agentName: AGENT_NAME,
        metadata: JSON.stringify({ call_id: callId }),
      }),
    ],
  });
  return `${config.pageUrl}#url=${encodeURIComponent(config.url)}&token=${await token.toJwt()}`;
}

export function localSlot(now: Date, timeZone: string): { date: string; minutes: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

const LABELS: Record<CallKind, string> = {
  morning: "☀️ Morning call",
  evening: "🌙 Evening call",
  adhoc: "📞 Call",
};
const callNowButton: Button = { label: "📞 Call now", action: "call:now" };

export function createCalls(deps: {
  db: DatabaseSync;
  slots: CallSlot[];
  timeZone: string;
  brief(kind: CallKind, now: Date): Promise<string>;
  link(callId: number): Promise<string>;
  send(text: string, buttons?: Button[]): Promise<unknown>;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());
  const startedAt = now().getTime();

  async function start(kind: CallKind, scheduledAt: Date, localDate: string): Promise<void> {
    const briefing = await deps.brief(kind, now());
    const id = createCall(
      deps.db,
      { kind, localDate, scheduledAt, status: "link_sent", briefing },
      now(),
    );
    await deps.send(`${LABELS[kind]} is ready. The link works for 30 minutes.`, [
      { label: "📞 Join call", url: await deps.link(id) },
    ]);
  }

  async function tick(): Promise<void> {
    const at = now();
    const { date, minutes } = localSlot(at, deps.timeZone);
    for (const slot of deps.slots) {
      const [h, m] = slot.at.split(":").map(Number) as [number, number];
      const lateMs = (minutes - (h * 60 + m)) * MINUTE;
      const scheduledAt = new Date(at.getTime() - lateMs);
      if (lateMs < 0 || scheduledAt.getTime() < startedAt - LATE_LIMIT_MS) continue;
      if (hasCall(deps.db, slot.kind, date)) continue;
      if (lateMs > LATE_LIMIT_MS) {
        createCall(
          deps.db,
          { kind: slot.kind, localDate: date, scheduledAt, status: "missed" },
          at,
        );
        await deps.send(`Missed your ${slot.kind} call at ${slot.at}. Call now?`, [callNowButton]);
      } else {
        await start(slot.kind, scheduledAt, date);
      }
    }
    for (const call of unjoinedCalls(deps.db, new Date(at.getTime() - JOIN_WINDOW_MS))) {
      markCallMissed(deps.db, call.id);
      await deps.send(`Missed your ${call.kind} call. Call now?`, [callNowButton]);
    }
  }

  async function callNow(): Promise<void> {
    const at = now();
    await start("adhoc", at, localSlot(at, deps.timeZone).date);
  }

  async function handleAction(action: string): Promise<ActionResult | undefined> {
    if (action !== "call:now") return undefined;
    await callNow();
    return { toast: "Preparing your call…" };
  }

  return { tick, callNow, handleAction };
}
