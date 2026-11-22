import type { gmail_v1 } from "@googleapis/gmail";
import type { Source, SourceEvent } from "@jarvis/core";

export type GmailUsers = gmail_v1.Gmail["users"];

const HEADERS = ["From", "To", "Cc", "Subject", "Date"];
const RESYNC_QUERY = "newer_than:7d";

export function createGmailSource(users: GmailUsers, topicName: string): Source {
  async function currentHistoryId(): Promise<string> {
    const { data } = await users.getProfile({ userId: "me" });
    return data.historyId as string;
  }

  async function addedSince(cursor: string): Promise<{ ids: string[]; historyId: string }> {
    const ids = new Set<string>();
    let historyId = cursor;
    let pageToken: string | undefined;
    do {
      const { data } = await users.history.list({
        userId: "me",
        startHistoryId: cursor,
        historyTypes: ["messageAdded"],
        pageToken,
      });
      for (const entry of data.history ?? []) {
        for (const added of entry.messagesAdded ?? []) {
          const message = added.message;
          if (message?.id && !message.labelIds?.includes("DRAFT")) ids.add(message.id);
        }
      }
      historyId = data.historyId ?? historyId;
      pageToken = data.nextPageToken ?? undefined;
    } while (pageToken);
    return { ids: [...ids], historyId };
  }

  async function recentIds(): Promise<string[]> {
    const ids: string[] = [];
    let pageToken: string | undefined;
    do {
      const { data } = await users.messages.list({ userId: "me", q: RESYNC_QUERY, pageToken });
      for (const message of data.messages ?? []) if (message.id) ids.push(message.id);
      pageToken = data.nextPageToken ?? undefined;
    } while (pageToken);
    return ids;
  }

  async function toEvents(ids: string[]): Promise<SourceEvent[]> {
    const events: SourceEvent[] = [];
    for (const id of ids) {
      try {
        const { data } = await users.messages.get({
          userId: "me",
          id,
          format: "metadata",
          metadataHeaders: HEADERS,
        });
        events.push(toEvent(data));
      } catch (err) {
        if (statusOf(err) !== 404) throw err;
      }
    }
    return events;
  }

  return {
    id: "gmail",
    async sync(cursor) {
      if (!cursor) return { events: [], nextCursor: await currentHistoryId() };
      try {
        const { ids, historyId } = await addedSince(cursor);
        return { events: await toEvents(ids), nextCursor: historyId };
      } catch (err) {
        if (statusOf(err) !== 404) throw err;
        const nextCursor = await currentHistoryId();
        return { events: await toEvents(await recentIds()), nextCursor };
      }
    },
    describe(payload) {
      const email = payload as { from?: string; subject?: string };
      return [`From: ${email.from ?? "?"}`, `Subject: ${email.subject ?? "(no subject)"}`];
    },
    async renewWatch() {
      const { data } = await users.watch({
        userId: "me",
        requestBody: { topicName, labelIds: ["INBOX"], labelFilterBehavior: "include" },
      });
      return { expiresAt: new Date(Number(data.expiration)) };
    },
  };
}

function toEvent(message: gmail_v1.Schema$Message): SourceEvent {
  const header = (name: string) =>
    message.payload?.headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ??
    undefined;
  return {
    sourceId: message.id as string,
    kind: "email",
    occurredAt: new Date(Number(message.internalDate)),
    payload: {
      threadId: message.threadId,
      labelIds: message.labelIds ?? [],
      snippet: message.snippet,
      from: header("From"),
      to: header("To"),
      cc: header("Cc"),
      subject: header("Subject"),
      date: header("Date"),
    },
  };
}

function statusOf(err: unknown): number | undefined {
  return (err as { status?: number }).status;
}
