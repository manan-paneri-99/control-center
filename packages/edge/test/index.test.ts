import { describe, expect, it } from "vitest";
import worker, { type Env } from "../src/index";

function setup() {
  const sent: { body: unknown; options: unknown }[] = [];
  const env = {
    CALENDAR_CHANNEL_TOKEN: "secret",
    CALENDAR_QUEUE: {
      send: async (body: unknown, options: unknown) => void sent.push({ body, options }),
    },
  } as unknown as Env;
  return { env, sent };
}

const ping = (token: string, path = "/google/calendar", method = "POST") =>
  new Request(`https://edge.example${path}`, {
    method,
    headers: {
      "x-goog-channel-token": token,
      "x-goog-resource-state": "exists",
      "x-goog-channel-id": "ch1",
      "x-goog-message-number": "7",
    },
  });

describe("edge worker", () => {
  it("queues a Calendar ping with the right token and returns 200", async () => {
    const { env, sent } = setup();
    const response = await worker.fetch(ping("secret"), env);
    expect(response.status).toBe(200);
    expect(sent).toEqual([
      {
        body: expect.objectContaining({
          source: "calendar",
          state: "exists",
          channelId: "ch1",
          messageNumber: "7",
        }),
        options: { contentType: "json" },
      },
    ]);
  });

  it("rejects a wrong channel token without queuing", async () => {
    const { env, sent } = setup();
    expect((await worker.fetch(ping("nope"), env)).status).toBe(403);
    expect(sent).toEqual([]);
  });

  it("returns 404 for other paths and methods", async () => {
    const { env, sent } = setup();
    expect((await worker.fetch(ping("secret", "/other"), env)).status).toBe(404);
    expect((await worker.fetch(ping("secret", "/google/calendar", "GET"), env)).status).toBe(404);
    expect(sent).toEqual([]);
  });

  it("serves the call page without caching or leaking the referrer", async () => {
    const { env } = setup();
    const response = await worker.fetch(new Request("https://edge.example/call"), env);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await response.text();
    expect(html).toContain("livekit-client@2.23.0");
    expect(html).toContain("history.replaceState");
  });
});
