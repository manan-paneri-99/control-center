import type { Source, SourceEvent } from "@jarvis/core";
import { getCursor, openDb } from "@jarvis/store";
import { describe, expect, it } from "vitest";
import { createSyncRunner } from "../src/sync";

const event = (id: string): SourceEvent => ({
  sourceId: id,
  kind: "email",
  occurredAt: new Date("2026-11-22T08:00:00Z"),
  payload: {},
});

describe("sync runner", () => {
  it("passes the stored cursor to the source and stores the next one", async () => {
    const db = openDb(":memory:");
    const cursors: (string | undefined)[] = [];
    const source: Source = {
      id: "gmail",
      sync: async (cursor) => {
        cursors.push(cursor);
        return { events: [event(`m${cursors.length}`)], nextCursor: String(cursors.length) };
      },
    };
    const sync = createSyncRunner(db, source);

    await sync("sync");
    await sync("push");

    expect(cursors).toEqual([undefined, "1"]);
    expect(getCursor(db, "gmail")?.cursor).toBe("2");
  });

  it("finds mail that arrived while pushes were off, without duplicating it", async () => {
    const db = openDb(":memory:");
    const mailbox: string[] = [];
    const source: Source = {
      id: "gmail",
      sync: async (cursor) => ({
        events: mailbox.slice(Number(cursor ?? 0)).map(event),
        nextCursor: String(mailbox.length),
      }),
    };
    const sync = createSyncRunner(db, source);
    await sync("sync");

    mailbox.push("a", "b");
    expect(await sync("sync")).toBe(2);
    expect(await sync("sync")).toBe(0);
    const ids = db.prepare("SELECT source_id, via FROM events").all();
    expect(ids.map((r) => [r.source_id, r.via])).toEqual([
      ["a", "sync"],
      ["b", "sync"],
    ]);
  });

  it("coalesces requests that arrive during a sync into one follow-up run", async () => {
    const db = openDb(":memory:");
    let calls = 0;
    let release: () => void = () => {};
    const source: Source = {
      id: "gmail",
      sync: async () => {
        calls++;
        if (calls === 1) await new Promise<void>((r) => (release = r));
        return { events: [], nextCursor: String(calls) };
      },
    };
    const sync = createSyncRunner(db, source);

    const first = sync("push");
    const second = sync("push");
    const third = sync("push");
    release();
    await Promise.all([first, second, third]);

    expect(calls).toBe(2);
  });
});
