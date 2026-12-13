import { describe, expect, it } from "vitest";
import { migrate, openDb } from "../src/db";
import { getCursor, lastEventReceivedAt, recordSync, setWatchExpiry } from "../src/events";

const event = (id: string) => ({
  sourceId: id,
  kind: "email",
  occurredAt: new Date("2026-11-22T08:00:00Z"),
  payload: { subject: id },
});

describe("store", () => {
  it("applies migrations once; a second run is a no-op", () => {
    const db = openDb(":memory:");
    expect(migrate(db)).toEqual([]);
    const versions = db.prepare("SELECT version FROM schema_migrations").all();
    expect(versions.map((v) => v.version)).toEqual([
      "001_events.sql",
      "002_triage.sql",
      "003_memory.sql",
      "004_calls.sql",
      "005_triage_failures.sql",
      "006_decisions.sql",
      "007_call_summary.sql",
    ]);
  });

  it("deduplicates events by (source, source_id) across syncs", () => {
    const db = openDb(":memory:");
    expect(recordSync(db, "gmail", [event("a"), event("b")], "push", "10")).toBe(2);
    expect(recordSync(db, "gmail", [event("b"), event("c")], "sync", "11")).toBe(1);
    expect(recordSync(db, "calendar", [event("a")], "sync", "1")).toBe(1);
    const rows = db.prepare("SELECT source_id, via FROM events WHERE source = 'gmail'").all();
    expect(rows.map((r) => [r.source_id, r.via])).toEqual([
      ["a", "push"],
      ["b", "push"],
      ["c", "sync"],
    ]);
  });

  it("skips an event whose content matches the latest stored version, but keeps reverts", () => {
    const db = openDb(":memory:");
    const version = (updated: string, hash: string) => ({
      sourceId: `m:${updated}`,
      kind: "calendar_event",
      occurredAt: new Date(updated),
      dedupeKey: { entity: "m", hash },
      payload: { id: "m", contentHash: hash },
    });
    const at2pm = "h-2pm";
    const at3pm = "h-3pm";

    expect(recordSync(db, "calendar", [version("2026-11-22T09:00:00Z", at2pm)], "sync", "1")).toBe(
      1,
    );
    expect(recordSync(db, "calendar", [version("2026-11-22T09:05:00Z", at2pm)], "sync", "2")).toBe(
      0,
    );
    expect(
      recordSync(
        db,
        "calendar",
        [version("2026-11-22T09:10:00Z", at3pm), version("2026-11-22T09:15:00Z", at3pm)],
        "sync",
        "3",
      ),
    ).toBe(1);
    expect(recordSync(db, "calendar", [version("2026-11-22T09:20:00Z", at2pm)], "sync", "4")).toBe(
      1,
    );
    expect(getCursor(db, "calendar")?.cursor).toBe("4");
  });

  it("stores the cursor with the events and keeps watch expiry across cursor updates", () => {
    const db = openDb(":memory:");
    expect(getCursor(db, "gmail")).toBeUndefined();
    recordSync(db, "gmail", [], "sync", "10");
    setWatchExpiry(db, "gmail", new Date("2026-11-29T00:00:00Z"));
    recordSync(db, "gmail", [], "sync", "12");
    expect(getCursor(db, "gmail")).toEqual({
      cursor: "12",
      watchExpiresAt: new Date("2026-11-29T00:00:00Z"),
    });
  });

  it("does not move the cursor when inserting events fails", () => {
    const db = openDb(":memory:");
    recordSync(db, "gmail", [], "sync", "10");
    const bad = { ...event("x"), occurredAt: new Date("invalid") };
    expect(() => recordSync(db, "gmail", [bad], "sync", "99")).toThrow();
    expect(getCursor(db, "gmail")?.cursor).toBe("10");
  });

  it("reports when the last event for a source was received", () => {
    const db = openDb(":memory:");
    expect(lastEventReceivedAt(db, "gmail")).toBeUndefined();
    recordSync(db, "gmail", [event("a")], "push", "1", new Date("2026-11-22T09:00:00Z"));
    expect(lastEventReceivedAt(db, "gmail")).toEqual(new Date("2026-11-22T09:00:00Z"));
  });
});
