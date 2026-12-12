import { describe, expect, it } from "vitest";
import { createScheduler } from "../src/scheduler";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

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

  it("reports a failing job and backs off, doubling up to 30 minutes", async () => {
    const c = clock(0);
    const errors: number[] = [];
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
      { now: c.now, onError: () => errors.push(c.now() / MINUTE) },
    );
    for (let i = 0; i < 120; i++) {
      await scheduler.tick();
      c.advance(MINUTE);
    }
    expect(errors).toEqual([0, 2, 6, 14, 30, 60, 90]);
  });

  it("returns to the normal interval after a success", async () => {
    const c = clock(0);
    const runs: number[] = [];
    let fail = true;
    const scheduler = createScheduler(
      [
        {
          name: "flaky",
          everyMs: MINUTE,
          run: async () => {
            runs.push(c.now() / MINUTE);
            if (fail) throw new Error("x");
          },
        },
      ],
      { now: c.now, onError: () => {} },
    );
    await scheduler.tick();
    fail = false;
    for (let i = 0; i < 4; i++) {
      c.advance(MINUTE);
      await scheduler.tick();
    }
    expect(runs).toEqual([0, 2, 3, 4]);
  });

  it("does not back off past the interval of a slow job", async () => {
    const c = clock(0);
    const runs: number[] = [];
    const scheduler = createScheduler(
      [
        {
          name: "daily",
          everyMs: 24 * HOUR,
          run: async () => {
            runs.push(c.now() / HOUR);
            throw new Error("x");
          },
        },
      ],
      { now: c.now, onError: () => {} },
    );
    await scheduler.tick();
    c.advance(24 * HOUR);
    await scheduler.tick();
    expect(runs).toEqual([0, 24]);
  });
});
