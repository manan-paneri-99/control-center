import { DECISION_RULES } from "@jarvis/agents";
import type { Button } from "@jarvis/core";
import { getCall, openDb } from "@jarvis/store";
import { TokenVerifier } from "livekit-server-sdk";
import { describe, expect, it, vi } from "vitest";
import { startCallApi } from "../src/call-api";
import { createCallLink, createCalls, localSlot } from "../src/calls";

const TZ = "Asia/Kolkata";
const ist = (hhmm: string, day = "2026-11-23") => new Date(`${day}T${hhmm}:00+05:30`);

function setup(start: Date) {
  const db = openDb(":memory:");
  let t = start.getTime();
  const sent: { text: string; buttons?: Button[] }[] = [];
  const briefed: string[] = [];
  const calls = createCalls({
    db,
    slots: [
      { kind: "morning", at: "08:30" },
      { kind: "evening", at: "21:00" },
    ],
    timeZone: TZ,
    brief: async (kind) => {
      briefed.push(kind);
      return `brief for ${kind}`;
    },
    link: async (id) => `https://edge.example/call#call-${id}`,
    send: async (text, buttons) => void sent.push({ text, buttons }),
    now: () => new Date(t),
  });
  return { db, calls, sent, briefed, set: (d: Date) => (t = d.getTime()) };
}

describe("calls", () => {
  it("reads the local date and minutes in the owner's timezone", () => {
    expect(localSlot(new Date("2026-11-22T20:00:00Z"), TZ)).toEqual({
      date: "2026-11-23",
      minutes: 90,
    });
  });

  it("sends each slot's link once, when its time comes", async () => {
    const { calls, sent, briefed, set } = setup(ist("08:29"));
    await calls.tick();
    expect(sent).toEqual([]);

    set(ist("08:31"));
    await calls.tick();
    set(ist("08:35"));
    await calls.tick();

    expect(briefed).toEqual(["morning"]);
    expect(sent).toEqual([
      {
        text: "☀️ Morning call is ready. The link works for 30 minutes.",
        buttons: [{ label: "📞 Join call", url: "https://edge.example/call#call-1" }],
      },
    ]);
  });

  it("ignores slots that were already long past when the worker started", async () => {
    const { calls, sent, briefed } = setup(ist("12:00"));
    await calls.tick();
    expect(briefed).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("on waking more than an hour late, offers a call instead of sending a stale link", async () => {
    const { db, calls, sent, briefed, set } = setup(ist("08:00"));
    await calls.tick();
    set(ist("10:00"));
    await calls.tick();
    expect(briefed).toEqual([]);
    expect(sent).toEqual([
      {
        text: "Missed your morning call at 08:30. Call now?",
        buttons: [{ label: "📞 Call now", action: "call:now" }],
      },
    ]);
    expect(getCall(db, 1)?.status).toBe("missed");
  });

  it("marks a link not opened within 30 minutes as missed and offers a new call", async () => {
    const { db, calls, sent, set } = setup(ist("08:30"));
    await calls.tick();
    set(ist("09:01"));
    await calls.tick();
    await calls.tick();
    expect(sent.map((s) => s.text)).toEqual([
      "☀️ Morning call is ready. The link works for 30 minutes.",
      "Missed your morning call. Call now?",
    ]);
    expect(getCall(db, 1)?.status).toBe("missed");
  });

  it("'Call now' answers at once, then sends an adhoc call with a fresh briefing and link", async () => {
    const { calls, sent, briefed } = setup(ist("14:00"));
    expect(await calls.handleAction("call:now")).toEqual({ toast: "Preparing your call…" });
    expect(await calls.handleAction("fb:1:up")).toBeUndefined();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(briefed).toEqual(["adhoc"]);
    expect(sent[0]?.text).toBe("📞 Call is ready. The link works for 30 minutes.");
  });

  it("'Call now' while a call is being prepared or its link is open says one already exists", async () => {
    const { db, calls, sent, briefed, set } = setup(ist("14:00"));
    expect(await calls.handleAction("call:now")).toEqual({ toast: "Preparing your call…" });
    expect(await calls.handleAction("call:now")).toEqual({ toast: "A call link already exists." });
    await vi.waitFor(() => expect(sent).toHaveLength(1));

    set(ist("14:29"));
    expect(await calls.handleAction("call:now")).toEqual({ toast: "A call link already exists." });
    await calls.callNow();
    expect(sent.map((s) => s.text)).toEqual([
      "📞 Call is ready. The link works for 30 minutes.",
      "A call link already exists.",
    ]);
    expect(briefed).toEqual(["adhoc"]);
    expect(getCall(db, 2)).toBeUndefined();
  });

  it("'Call now' after the 30-minute link window starts a new call", async () => {
    const { calls, sent, briefed, set } = setup(ist("14:00"));
    await calls.callNow();
    set(ist("14:31"));
    expect(await calls.handleAction("call:now")).toEqual({ toast: "Preparing your call…" });
    await vi.waitFor(() => expect(briefed).toEqual(["adhoc", "adhoc"]));
    await vi.waitFor(() => expect(sent.at(-1)?.buttons?.[0]?.url).toContain("call-2"));
  });
});

describe("call link", () => {
  it("carries a token for this call's room only, valid for 30 minutes, that dispatches the agent", async () => {
    const config = {
      url: "wss://x.livekit.cloud",
      apiKey: "key",
      apiSecret: "s".repeat(32),
      pageUrl: "https://edge.example/call",
    };
    const link = await createCallLink(config, 7);
    const params = new URLSearchParams(new URL(link).hash.slice(1));
    expect(link.startsWith("https://edge.example/call#")).toBe(true);
    expect(params.get("url")).toBe("wss://x.livekit.cloud");

    const claims = await new TokenVerifier("key", config.apiSecret).verify(
      params.get("token") as string,
    );
    expect(claims.video).toMatchObject({ roomJoin: true, room: "call-7" });
    expect((claims.exp as number) - (claims.nbf as number)).toBe(1800);
    expect(claims.roomConfig?.agents?.[0]).toMatchObject({
      agentName: "jarvis",
      metadata: '{"call_id":7}',
    });
    await expect(
      new TokenVerifier("key", "t".repeat(32)).verify(params.get("token") as string),
    ).rejects.toThrow();
  });
});

describe("call api", () => {
  it("serves the briefing (marking the call started) and stores the transcript", async () => {
    const { db, calls } = setup(ist("08:31"));
    await calls.tick();
    const completed: number[] = [];
    const api = await startCallApi(db, 0, (id) => void completed.push(id));
    const base = `http://127.0.0.1:${api.port}`;
    try {
      const res = await fetch(`${base}/calls/1/briefing`);
      expect(await res.json()).toEqual({
        briefing: "brief for morning",
        kind: "morning",
        rules: DECISION_RULES,
      });
      expect(getCall(db, 1)?.status).toBe("started");

      const post = await fetch(`${base}/calls/1/transcript`, {
        method: "POST",
        body: JSON.stringify({
          transcript: [{ role: "assistant", text: "Morning!" }],
          turn_latencies: [{ e2e: 0.8, end_of_turn: null, llm_ttft: 0.3, tts_ttfb: 0.2 }],
        }),
      });
      expect(post.status).toBe(204);
      expect(getCall(db, 1)?.status).toBe("completed");
      expect(completed).toEqual([1]);
      expect((await fetch(`${base}/calls/99/briefing`)).status).toBe(404);
    } finally {
      await api.close();
    }
  });
});
