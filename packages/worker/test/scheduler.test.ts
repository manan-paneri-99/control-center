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
