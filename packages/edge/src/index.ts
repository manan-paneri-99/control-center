import { CALL_PAGE } from "./call-page";

export interface Env {
  CALENDAR_QUEUE: Queue;
  CALENDAR_CHANNEL_TOKEN: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === "/call") {
      return new Response(CALL_PAGE, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
          "permissions-policy": "microphone=(self)",
        },
      });
    }
    if (request.method !== "POST" || path !== "/google/calendar") {
      return new Response("not found", { status: 404 });
    }
    if (request.headers.get("x-goog-channel-token") !== env.CALENDAR_CHANNEL_TOKEN) {
      return new Response("forbidden", { status: 403 });
    }
    await env.CALENDAR_QUEUE.send(
      {
        source: "calendar",
        state: request.headers.get("x-goog-resource-state"),
        channelId: request.headers.get("x-goog-channel-id"),
        messageNumber: request.headers.get("x-goog-message-number"),
        receivedAt: new Date().toISOString(),
      },
      { contentType: "json" },
    );
    return new Response(null, { status: 200 });
  },
};
