import { describe, expect, it } from "vitest";
import { listenToCloudflareQueue } from "../src/cf-queue";

function fakeCloudflare(batches: { lease_id: string }[][]) {
  const requests: { path: string; body: unknown }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const path = url.split("/messages/")[1] as string;
    const body = JSON.parse(init.body as string);
    requests.push({ path, body });
    const result =
      path === "pull" ? { messages: batches.shift() ?? [] } : { ackCount: body.acks.length };
    return new Response(JSON.stringify({ success: true, errors: [], result }));
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

const options = { accountId: "acc", queueId: "q", apiToken: "t", everyMs: 60_000 };

describe("cloudflare queue listener", () => {
  it("runs one sync per non-empty batch, then acks every lease", async () => {
    const { fetch, requests } = fakeCloudflare([[{ lease_id: "l1" }, { lease_id: "l2" }]]);
    let pushes = 0;
    const stop = listenToCloudflareQueue({ ...options, fetch, onPush: async () => void pushes++ });
    await stop();

    expect(pushes).toBe(1);
    expect(requests).toEqual([
      { path: "pull", body: { batch_size: 100, visibility_timeout_ms: 120_000 } },
      { path: "ack", body: { acks: [{ lease_id: "l1" }, { lease_id: "l2" }], retries: [] } },
    ]);
  });

  it("does not ack when the sync fails, so the messages come back after the lease", async () => {
    const { fetch, requests } = fakeCloudflare([[{ lease_id: "l1" }]]);
    const stop = listenToCloudflareQueue({
      ...options,
      fetch,
      onPush: async () => {
        throw new Error("sync failed");
      },
    });
    await stop();
    expect(requests.map((r) => r.path)).toEqual(["pull"]);
  });

  it("does nothing on an empty queue", async () => {
    const { fetch, requests } = fakeCloudflare([[]]);
    let pushes = 0;
    const stop = listenToCloudflareQueue({ ...options, fetch, onPush: async () => void pushes++ });
    await stop();
    expect(pushes).toBe(0);
    expect(requests.map((r) => r.path)).toEqual(["pull"]);
  });
});
