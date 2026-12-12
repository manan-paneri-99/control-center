import { createHash, randomUUID } from "node:crypto";
import type { calendar_v3 } from "@googleapis/calendar";
import type { Source, SourceEvent } from "@jarvis/core";

export type CalendarEvents = calendar_v3.Calendar["events"];

export interface CalendarSourceOptions {
  webhookUrl: string;
  channelToken: string;
  horizonDays: number;
  now?: () => Date;
}

const CALENDAR_ID = "primary";
const DAY = 24 * 60 * 60 * 1000;
const WATCH_TTL_SECONDS = 7 * 24 * 60 * 60;

async function listAll(events: CalendarEvents, params: calendar_v3.Params$Resource$Events$List) {
  const items: calendar_v3.Schema$Event[] = [];
  let pageToken: string | undefined;
  let syncToken: string | undefined;
  do {
    const { data } = await events.list({ ...params, calendarId: CALENDAR_ID, pageToken });
    items.push(...(data.items ?? []));
    pageToken = data.nextPageToken ?? undefined;
    syncToken = data.nextSyncToken ?? syncToken;
  } while (pageToken);
  return { items, syncToken };
}

export interface UpcomingMeeting {
  summary: string;
  start: string;
  end: string;
  myResponse: string | undefined;
}

export async function listUpcoming(
  events: CalendarEvents,
  from: Date,
  to: Date,
): Promise<UpcomingMeeting[]> {
  const { items } = await listAll(events, {
    singleEvents: true,
    orderBy: "startTime",
    timeMin: from.toISOString(),
    timeMax: to.toISOString(),
  });
  return items
    .filter((e) => e.status !== "cancelled")
    .map((e) => ({
      summary: e.summary ?? "(no title)",
      start: e.start?.dateTime ?? e.start?.date ?? "",
      end: e.end?.dateTime ?? e.end?.date ?? "",
      myResponse: e.attendees?.find((a) => a.self)?.responseStatus ?? undefined,
    }));
}

export function createCalendarSource(
  events: CalendarEvents,
  options: CalendarSourceOptions,
): Source {
  const now = options.now ?? (() => new Date());
  const list = (params: calendar_v3.Params$Resource$Events$List) => listAll(events, params);

  async function horizon() {
    const { items } = await list({
      singleEvents: true,
      timeMin: new Date(now().getTime() - DAY).toISOString(),
      timeMax: new Date(now().getTime() + options.horizonDays * DAY).toISOString(),
    });
    return items.map(toEvent);
  }

  function inHorizon(event: calendar_v3.Schema$Event): boolean {
    const start = startOf(event);
    if (!start) return false;
    const t = start.getTime() - now().getTime();
    return t > -DAY && t < options.horizonDays * DAY;
  }

  async function baseline(): Promise<string> {
    const { syncToken } = await list({ showDeleted: true, maxResults: 2500 });
    if (!syncToken) throw new Error("Calendar returned no sync token");
    return syncToken;
  }

  return {
    id: "calendar",
    async sync(cursor) {
      if (!cursor) return { events: await horizon(), nextCursor: await baseline() };
      try {
        const { items, syncToken } = await list({ syncToken: cursor, showDeleted: true });
        return { events: items.filter(inHorizon).map(toEvent), nextCursor: syncToken ?? cursor };
      } catch (err) {
        if ((err as { status?: number }).status !== 410) throw err;
        return { events: await horizon(), nextCursor: await baseline() };
      }
    },
    async renewWatch() {
      const { data } = await events.watch({
        calendarId: CALENDAR_ID,
        requestBody: {
          id: randomUUID(),
          type: "web_hook",
          address: options.webhookUrl,
          token: options.channelToken,
          params: { ttl: String(WATCH_TTL_SECONDS) },
        },
      });
      return { expiresAt: new Date(Number(data.expiration)) };
    },
    describe(payload) {
      const event = payload as {
        summary?: string;
        start?: string;
        status?: string;
        organizer?: string;
      };
      return [
        `Event: ${event.summary ?? "(no title)"}${event.status === "cancelled" ? " (cancelled)" : ""}`,
        `When: ${event.start ?? "?"}`,
        `Organizer: ${event.organizer ?? "?"}`,
      ];
    },
  };
}

function startOf(event: calendar_v3.Schema$Event): Date | undefined {
  const value = event.start?.dateTime ?? event.start?.date;
  return value ? new Date(value) : undefined;
}

function contentHash(event: calendar_v3.Schema$Event): string {
  const attendees = [
    ...new Set((event.attendees ?? []).map((a) => `${a.email?.toLowerCase()}:${a.responseStatus}`)),
  ].sort();
  const start = event.start?.dateTime ?? event.start?.date;
  const end = event.end?.dateTime ?? event.end?.date;
  return createHash("sha256")
    .update(JSON.stringify([event.status, event.summary, start, end, attendees]))
    .digest("hex")
    .slice(0, 12);
}

function toEvent(event: calendar_v3.Schema$Event): SourceEvent {
  const hash = contentHash(event);
  return {
    sourceId: `${event.id}:${event.updated}`,
    kind: "calendar_event",
    occurredAt: new Date(event.updated ?? Date.now()),
    dedupeKey: { entity: event.id ?? "", hash },
    payload: {
      id: event.id,
      contentHash: hash,
      status: event.status,
      summary: event.summary,
      start: event.start?.dateTime ?? event.start?.date,
      end: event.end?.dateTime ?? event.end?.date,
      organizer: event.organizer?.email,
      attendees: (event.attendees ?? []).map((a) => ({
        email: a.email,
        responseStatus: a.responseStatus,
        self: a.self ?? false,
      })),
      location: event.location,
      htmlLink: event.htmlLink,
    },
  };
}
