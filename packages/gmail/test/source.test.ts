import { describe, expect, it } from "vitest";
import { createGmailSource, type GmailUsers } from "../src/source";

interface FakeMailbox {
  historyId: string;
  history?: { pages: { history: unknown[]; nextPageToken?: string }[] } | "expired";
  messages: Record<string, { labelIds?: string[]; subject: string; internalDate: string }>;
  recent?: string[];
}

function fakeUsers(box: FakeMailbox) {
  const calls: string[] = [];
  const notFound = () => Object.assign(new Error("not found"), { status: 404 });
  const users = {
    getProfile: async () => ({ data: { historyId: box.historyId } }),
    history: {
      list: async ({ pageToken }: { pageToken?: string }) => {
        calls.push(`history.list:${pageToken ?? "first"}`);
        if (box.history === "expired") throw notFound();
        const pages = box.history?.pages ?? [{ history: [] }];
        const page = pages[pageToken ? Number(pageToken) : 0];
        return { data: { ...page, historyId: box.historyId } };
      },
    },
    messages: {
      get: async ({ id }: { id: string }) => {
        const m = box.messages[id];
        if (!m) throw notFound();
        return {
          data: {
            id,
            threadId: `t-${id}`,
            labelIds: m.labelIds ?? ["INBOX"],
            snippet: "hi",
            internalDate: m.internalDate,
            payload: { headers: [{ name: "Subject", value: m.subject }] },
          },
        };
      },
      list: async () => ({ data: { messages: (box.recent ?? []).map((id) => ({ id })) } }),
    },
    watch: async () => ({ data: { historyId: box.historyId, expiration: "1764979200000" } }),
  };
  return { users: users as unknown as GmailUsers, calls };
}

const added = (id: string, labelIds = ["INBOX"]) => ({
  messagesAdded: [{ message: { id, labelIds } }],
});

describe("gmail source", () => {
  it("first sync sets a baseline cursor without backfilling", async () => {
    const { users } = fakeUsers({ historyId: "100", messages: {} });
    const result = await createGmailSource(users, "topic").sync(undefined);
    expect(result).toEqual({ events: [], nextCursor: "100" });
  });

  it("turns added messages across history pages into events and skips drafts and deleted mail", async () => {
    const { users, calls } = fakeUsers({
      historyId: "120",
      history: {
        pages: [
          { history: [added("a"), added("d", ["DRAFT"])], nextPageToken: "1" },
          { history: [added("b"), added("a"), added("gone")] },
        ],
      },
      messages: {
        a: { subject: "Invoice", internalDate: "1763798400000" },
        b: { subject: "Lunch?", internalDate: "1763802000000" },
        d: { labelIds: ["DRAFT"], subject: "draft", internalDate: "1763802000000" },
      },
    });

    const result = await createGmailSource(users, "topic").sync("100");

    expect(calls).toEqual(["history.list:first", "history.list:1"]);
    expect(result.nextCursor).toBe("120");
    expect(result.events).toEqual([
      {
        sourceId: "a",
        kind: "email",
        occurredAt: new Date(1763798400000),
        payload: expect.objectContaining({ subject: "Invoice", threadId: "t-a" }),
      },
      expect.objectContaining({ sourceId: "b" }),
    ]);
  });

  it("falls back to a recent-mail resync when the cursor has expired", async () => {
    const { users } = fakeUsers({
      historyId: "500",
      history: "expired",
      messages: { x: { subject: "Missed", internalDate: "1763798400000" } },
      recent: ["x"],
    });

    const result = await createGmailSource(users, "topic").sync("1");

    expect(result.nextCursor).toBe("500");
    expect(result.events.map((e) => e.sourceId)).toEqual(["x"]);
  });

  it("describes an email by sender and subject", () => {
    const { users } = fakeUsers({ historyId: "1", messages: {} });
    const source = createGmailSource(users, "topic");
    expect(source.describe({ from: "a@b.c", subject: "Hi" })).toEqual([
      "From: a@b.c",
      "Subject: Hi",
    ]);
    expect(source.describe({})).toEqual(["From: ?", "Subject: (no subject)"]);
  });

  it("renewWatch returns the watch expiry", async () => {
    const { users } = fakeUsers({ historyId: "1", messages: {} });
    const renewal = await createGmailSource(users, "topic").renewWatch?.();
    expect(renewal).toEqual({ expiresAt: new Date(1764979200000) });
  });
});
