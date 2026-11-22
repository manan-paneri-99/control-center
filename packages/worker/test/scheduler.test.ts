import type { Source } from "@jarvis/core";
import { getCursor, openDb, recordSync } from "@jarvis/store";
import { describe, expect, it } from "vitest";
import { createScheduler, watchRenewalJob } from "../src/scheduler";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function clock(start: number) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("scheduler", () => {
  it("runs every job at start, then again once its interval has passed", async () => {
    const c = clock(0);
    const runs: string[] = [];
    const scheduler = createScheduler(
      [{ name: "sync", everyMs: 15 * MINUTE, run: async () => void runs.push(`sync@${c.now()}`) }],
      { now: c.now, onError: () => {} },
    );

    await scheduler.tick();
    c.advance(10 * MINUTE);
    await scheduler.tick();
    c.advance(5 * MINUTE);
    await scheduler.tick();

    expect(runs).toEqual(["sync@0", `sync@${15 * MINUTE}`]);
  });

  it("runs an overdue job once on the first tick after a long sleep", async () => {
    const c = clock(0);
    let runs = 0;
    const scheduler = createScheduler(
      [{ name: "sync", everyMs: 15 * MINUTE, run: async () => void runs++ }],
      { now: c.now, onError: () => {} },
    );
    await scheduler.tick();

    c.advance(8 * HOUR);
    await scheduler.tick();
    await scheduler.tick();

    expect(runs).toBe(2);
  });

  it("reports a failing job and keeps scheduling it", async () => {
    const c = clock(0);
    const errors: string[] = [];
    const scheduler = createScheduler(
      [
        {
          name: "boom",
          everyMs: MINUTE,
          run: async () => {
            throw new Error("x");
          },
        },
      ],
      { now: c.now, onError: (job) => errors.push(job) },
    );
    await scheduler.tick();
    c.advance(MINUTE);
    await scheduler.tick();
    expect(errors).toEqual(["boom", "boom"]);
  });
});

describe("watch renewal job", () => {
  function setup(start: number) {
    const db = openDb(":memory:");
    const c = clock(start);
    const renewals: number[] = [];
    const source: Source = {
      id: "gmail",
      sync: async () => ({ events: [], nextCursor: "1" }),
      renewWatch: async () => {
        renewals.push(c.now());
        return { expiresAt: new Date(c.now() + 7 * DAY) };
      },
    };
    const job = watchRenewalJob(db, source, {
      renewWhenLeftMs: 6 * DAY,
      everyMs: HOUR,
      now: c.now,
    });
    const scheduler = createScheduler([job], { now: c.now, onError: () => {} });
    return { db, c, renewals, scheduler };
  }

  it("waits for the first sync, then renews about daily so the watch never expires", async () => {
    const { db, c, renewals, scheduler } = setup(0);

    await scheduler.tick();
    expect(renewals).toEqual([]);

    recordSync(db, "gmail", [], "sync", "1");
    for (let hour = 0; hour < 72; hour++) {
      c.advance(HOUR);
      await scheduler.tick();
      const expires = getCursor(db, "gmail")?.watchExpiresAt?.getTime() ?? 0;
      expect(expires).toBeGreaterThan(c.now());
    }

    expect(renewals).toEqual([HOUR, HOUR + DAY, HOUR + 2 * DAY]);
  });
});
