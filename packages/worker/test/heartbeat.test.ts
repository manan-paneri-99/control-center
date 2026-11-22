import { describe, expect, it } from "vitest";
import { createHeartbeat } from "../src/heartbeat";

const HOUR = 3_600_000;
const start = new Date("2026-11-22T00:00:00Z");
const at = (hours: number) => new Date(start.getTime() + hours * HOUR);

function setup(state: { lastEventAt?: Date; watchExpiresAt?: Date } = {}) {
  const sent: string[] = [];
  const heartbeat = createHeartbeat(["gmail"], {
    silenceMs: 2 * HOUR,
    maxFailures: 3,
    watchWarnMs: 24 * HOUR,
    startedAt: start,
    lastEventAt: () => state.lastEventAt,
    watchExpiresAt: () => state.watchExpiresAt,
    notify: async (text) => void sent.push(text),
  });
  return { heartbeat, sent, state };
}

describe("heartbeat", () => {
  it("alerts once when a source goes silent past the threshold, and again after it recovers", async () => {
    const { heartbeat, sent, state } = setup();

    await heartbeat.check(at(1));
    await heartbeat.check(at(3));
    await heartbeat.check(at(4));
    expect(sent).toEqual(["⚠️ no gmail events for 3 h"]);

    state.lastEventAt = at(4);
    await heartbeat.check(at(5));
    await heartbeat.check(at(7));
    expect(sent).toHaveLength(2);
  });

  it("alerts after consecutive sync failures and reports recovery", async () => {
    const { heartbeat, sent } = setup();

    await heartbeat.syncFailed("gmail", new Error("401"));
    await heartbeat.syncFailed("gmail", new Error("401"));
    expect(sent).toEqual([]);
    await heartbeat.syncFailed("gmail", new Error("401"));
    await heartbeat.syncFailed("gmail", new Error("401"));
    await heartbeat.syncSucceeded("gmail");

    expect(sent).toEqual([
      "⚠️ gmail sync failed 3 times in a row: Error: 401",
      "✅ gmail sync recovered",
    ]);
  });

  it("does not count failures separated by a success", async () => {
    const { heartbeat, sent } = setup();
    await heartbeat.syncFailed("gmail", "x");
    await heartbeat.syncFailed("gmail", "x");
    await heartbeat.syncSucceeded("gmail");
    await heartbeat.syncFailed("gmail", "x");
    expect(sent).toEqual([]);
  });

  it("warns when the watch is close to expiring", async () => {
    const { heartbeat, sent } = setup({ lastEventAt: at(0), watchExpiresAt: at(20) });
    await heartbeat.check(at(1));
    expect(sent).toEqual(["⚠️ gmail watch expires at 2026-11-22T20:00:00.000Z"]);
  });
});
