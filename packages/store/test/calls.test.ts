import { describe, expect, it } from "vitest";
import {
  createCall,
  getCall,
  hasCall,
  lastCompletedCall,
  markCallMissed,
  markCallStarted,
  recordCallTranscript,
  unjoinedCalls,
} from "../src/calls";
import { openDb } from "../src/db";

const at = (s: string) => new Date(s);

describe("calls store", () => {
  it("allows one scheduled call per kind per day, but any number of adhoc calls", () => {
    const db = openDb(":memory:");
    const base = {
      localDate: "2026-11-23",
      scheduledAt: at("2026-11-23T03:00:00Z"),
      status: "link_sent" as const,
    };
    createCall(db, { ...base, kind: "morning" });
    expect(() => createCall(db, { ...base, kind: "morning" })).toThrow(/UNIQUE/);
    createCall(db, { ...base, kind: "adhoc" });
    createCall(db, { ...base, kind: "adhoc" });
    expect(hasCall(db, "morning", "2026-11-23")).toBe(true);
    expect(hasCall(db, "evening", "2026-11-23")).toBe(false);
  });

  it("moves a call from link sent to started to completed with transcript and latencies", () => {
    const db = openDb(":memory:");
    const id = createCall(
      db,
      {
        kind: "morning",
        localDate: "2026-11-23",
        scheduledAt: at("2026-11-23T03:00:00Z"),
        status: "link_sent",
        briefing: "b",
      },
      at("2026-11-23T03:00:00Z"),
    );
    markCallStarted(db, id, at("2026-11-23T03:05:00Z"));
    markCallStarted(db, id, at("2026-11-23T03:06:00Z"));
    expect(getCall(db, id)).toMatchObject({
      status: "started",
      briefing: "b",
      startedAt: at("2026-11-23T03:05:00Z"),
    });

    recordCallTranscript(
      db,
      id,
      [{ role: "assistant", text: "Morning!" }],
      [{ e2e: 1.2, end_of_turn: 0.8, llm_ttft: 0.4, tts_ttfb: 0.2 }],
      at("2026-11-23T03:15:00Z"),
    );
    const row = db
      .prepare("SELECT status, ended_at, transcript_json, turn_latencies_json FROM calls")
      .get();
    expect({ ...row }).toEqual({
      status: "completed",
      ended_at: "2026-11-23T03:15:00.000Z",
      transcript_json: '[{"role":"assistant","text":"Morning!"}]',
      turn_latencies_json: '[{"e2e":1.2,"end_of_turn":0.8,"llm_ttft":0.4,"tts_ttfb":0.2}]',
    });
  });

  it("finds links not opened in time and marks them missed once", () => {
    const db = openDb(":memory:");
    const base = {
      localDate: "2026-11-23",
      scheduledAt: at("2026-11-23T03:00:00Z"),
      status: "link_sent" as const,
    };
    const stale = createCall(db, { ...base, kind: "morning" }, at("2026-11-23T03:00:00Z"));
    const joined = createCall(db, { ...base, kind: "adhoc" }, at("2026-11-23T03:00:00Z"));
    createCall(db, { ...base, kind: "evening" }, at("2026-11-23T03:25:00Z"));
    markCallStarted(db, joined);

    expect(unjoinedCalls(db, at("2026-11-23T03:10:00Z")).map((c) => c.id)).toEqual([stale]);
    markCallMissed(db, stale);
    expect(unjoinedCalls(db, at("2026-11-23T03:10:00Z"))).toEqual([]);
    expect(getCall(db, stale)?.status).toBe("missed");
  });

  it("returns the most recent completed call since a time", () => {
    const db = openDb(":memory:");
    const base = { scheduledAt: at("2026-11-23T03:00:00Z"), status: "link_sent" as const };
    const morning = createCall(db, { ...base, kind: "morning", localDate: "2026-11-23" });
    createCall(db, { ...base, kind: "adhoc", localDate: "2026-11-23" });
    expect(lastCompletedCall(db, at("2026-11-23T00:00:00Z"))).toBeUndefined();
    recordCallTranscript(
      db,
      morning,
      [{ role: "user", text: "Prep at 3." }],
      [],
      at("2026-11-23T03:10:00Z"),
    );
    expect(lastCompletedCall(db, at("2026-11-23T00:00:00Z"))).toEqual({
      kind: "morning",
      transcript: [{ role: "user", text: "Prep at 3." }],
    });
    expect(lastCompletedCall(db, at("2026-11-23T04:00:00Z"))).toBeUndefined();
  });
});
