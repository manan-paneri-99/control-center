import { describe, expect, it } from "vitest";
import { type CalendarEvents, createCalendarSource, listUpcoming } from "../src/source";

const now = new Date("2026-11-22T10:00:00Z");

const event = (
  id: string,
  start: string,
  updated = "2026-11-22T09:00:00Z",
  status = "confirmed",
) => ({
  id,
  status,
  summary: `s-${id}`,
  updated,
  start: { dateTime: start },
  end: { dateTime: start },
  organizer: { email: "o@example.com" },
  attendees: [{ email: "me@example.com", responseStatus: "needsAction", self: true }],
});

function fakeEvents(handler: (params: Record<string, unknown>) => unknown) {
  const calls: Record<string, unknown>[] = [];
  const events = {
    list: async (params: Record<string, unknown>) => {
      calls.push(params);
      return { data: handler(params) };
    },
    watch: async (params: Record<string, unknown>) => {
      calls.push(params);
      return { data: { expiration: "1764979200000" } };
    },
  };
  return { events: events as unknown as CalendarEvents, calls };
}

const options = {
  webhookUrl: "https://edge.example/google/calendar",
  channelToken: "tok",
  horizonDays: 14,
  now: () => now,
};

describe("calendar source", () => {
  it("first sync emits the upcoming horizon and pages to the end for a sync token", async () => {
    const { events, calls } = fakeEvents((p) => {
      if (p.singleEvents) return { items: [event("existing", "2026-11-22T15:00:00Z")] };
      return p.pageToken
        ? { items: [], nextSyncToken: "sync-1" }
        : { items: [event("a", "2026-11-23T10:00:00Z")], nextPageToken: "p2" };
    });
    const result = await createCalendarSource(events, options).sync(undefined);
    expect(result.nextCursor).toBe("sync-1");
    expect(result.events.map((e) => e.sourceId)).toEqual(["existing:2026-11-22T09:00:00Z"]);
    expect(calls[0]).toMatchObject({ singleEvents: true, timeMin: "2026-11-21T10:00:00.000Z" });
  });

  it("emits changed events within the horizon, keyed by id and update time", async () => {
    const { events, calls } = fakeEvents(() => ({
      items: [
        event("soon", "2026-11-23T10:00:00Z"),
        event("cancelled", "2026-11-24T10:00:00Z", "2026-11-22T09:30:00Z", "cancelled"),
        event("far", "2027-02-01T10:00:00Z"),
        event("past", "2026-11-01T10:00:00Z"),
      ],
      nextSyncToken: "sync-2",
    }));

    const result = await createCalendarSource(events, options).sync("sync-1");

    expect(calls[0]).toMatchObject({ syncToken: "sync-1", showDeleted: true });
    expect(result.nextCursor).toBe("sync-2");
    expect(
      result.events.map((e) => [e.sourceId, (e.payload as { status: string }).status]),
    ).toEqual([
      ["soon:2026-11-22T09:00:00Z", "confirmed"],
      ["cancelled:2026-11-22T09:30:00Z", "cancelled"],
    ]);
    expect(result.events[0]?.payload).toMatchObject({
      summary: "s-soon",
      start: "2026-11-23T10:00:00Z",
      organizer: "o@example.com",
      attendees: [{ email: "me@example.com", responseStatus: "needsAction", self: true }],
    });
  });

  it("hashes what matters: time and RSVPs change it; attendee order, case, duplicates and location do not", async () => {
    const base = event("m", "2026-11-23T10:00:00Z");
    const two = [
      { email: "me@example.com", responseStatus: "needsAction", self: true },
      { email: "a@example.com", responseStatus: "accepted" },
    ];
    const variants = [
      { ...base, attendees: two },
      {
        ...base,
        attendees: [two[1], two[0], { email: "A@example.com", responseStatus: "accepted" }],
      },
      { ...base, attendees: two, location: "Room 2", updated: "2026-11-22T09:10:00Z" },
      { ...base, attendees: [two[0], { email: "a@example.com", responseStatus: "declined" }] },
      { ...base, attendees: two, start: { dateTime: "2026-11-23T11:00:00Z" } },
    ];
    const { events } = fakeEvents(() => ({ items: variants, nextSyncToken: "s" }));
    const result = await createCalendarSource(events, options).sync("s0");
    const hashes = result.events.map((e) => e.dedupeKey?.hash);

    expect(result.events[0]?.dedupeKey).toEqual({ entity: "m", hash: hashes[0] });
    expect(result.events[0]?.payload).toMatchObject({ id: "m", contentHash: hashes[0] });
    expect(hashes[1]).toBe(hashes[0]);
    expect(hashes[2]).toBe(hashes[0]);
    expect(hashes[3]).not.toBe(hashes[0]);
    expect(hashes[4]).not.toBe(hashes[0]);
  });

  it("on an expired sync token, emits upcoming events and takes a fresh token", async () => {
    const { events, calls } = fakeEvents((p) => {
      if (p.syncToken) throw Object.assign(new Error("gone"), { status: 410 });
      if (p.singleEvents) return { items: [event("soon", "2026-11-23T10:00:00Z")] };
      return { items: [], nextSyncToken: "sync-new" };
    });

    const result = await createCalendarSource(events, options).sync("stale");

    expect(result.nextCursor).toBe("sync-new");
    expect(result.events.map((e) => e.sourceId)).toEqual(["soon:2026-11-22T09:00:00Z"]);
    expect(calls[1]).toMatchObject({ singleEvents: true, timeMin: "2026-11-21T10:00:00.000Z" });
  });

  it("renews the watch with the webhook address and channel token", async () => {
    const { events, calls } = fakeEvents(() => ({}));
    const renewal = await createCalendarSource(events, options).renewWatch?.();
    expect(renewal).toEqual({ expiresAt: new Date(1764979200000) });
    expect(calls[0]).toMatchObject({
      calendarId: "primary",
      requestBody: {
        type: "web_hook",
        address: options.webhookUrl,
        token: "tok",
        params: { ttl: "604800" },
      },
    });
  });

  it("describes an event", () => {
    const source = createCalendarSource(fakeEvents(() => ({})).events, options);
    expect(
      source.describe({
        summary: "Sync",
        start: "2026-11-23T10:00:00Z",
        status: "cancelled",
        organizer: "o@x",
      }),
    ).toEqual(["Event: Sync (cancelled)", "When: 2026-11-23T10:00:00Z", "Organizer: o@x"]);
  });

  it("lists upcoming meetings in time order with my response, skipping cancelled ones", async () => {
    const { events, calls } = fakeEvents(() => ({
      items: [
        event("standup", "2026-11-22T10:30:00Z"),
        event("gone", "2026-11-22T11:00:00Z", undefined, "cancelled"),
      ],
    }));
    const meetings = await listUpcoming(events, now, new Date("2026-11-23T10:00:00Z"));
    expect(calls[0]).toMatchObject({
      singleEvents: true,
      orderBy: "startTime",
      timeMin: now.toISOString(),
    });
    expect(meetings).toEqual([
      {
        summary: "s-standup",
        start: "2026-11-22T10:30:00Z",
        end: "2026-11-22T10:30:00Z",
        myResponse: "needsAction",
      },
    ]);
  });
});
