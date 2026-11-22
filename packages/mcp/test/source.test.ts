import { describe, expect, it } from "vitest";
import type { CallTool } from "../src/client";
import { createMcpPollSource, type McpPollConfig } from "../src/source";

const config: McpPollConfig = {
  id: "wispr",
  kind: "meeting",
  tool: "search_meetings",
  args: { sort: "modified", limit: 2 },
  items: "meetings",
  itemId: "id",
  itemTime: "start",
  itemVersion: "modified_at",
  include: { finalized: true },
  nextCursor: "next_cursor",
  cursorArg: "cursor",
  describe: [
    { label: "Meeting", field: "title" },
    { label: "Start", field: "start" },
  ],
};

const meeting = (id: string, modified: string, finalized = true) => ({
  id,
  title: `t-${id}`,
  start: "2026-11-22T10:00:00Z",
  modified_at: modified,
  finalized,
});

function fakeServer(pages: ReturnType<typeof meeting>[][]) {
  const calls: Record<string, unknown>[] = [];
  const call: CallTool = async (name, args) => {
    expect(name).toBe("search_meetings");
    calls.push(args);
    const index = args.cursor ? Number(args.cursor) : 0;
    return {
      meetings: pages[index],
      next_cursor: index + 1 < pages.length ? String(index + 1) : undefined,
    };
  };
  return { call, calls };
}

describe("mcp poll source", () => {
  it("first sync records the newest version as a baseline without backfilling", async () => {
    const { call } = fakeServer([
      [meeting("a", "2026-11-22T10:05:00Z"), meeting("b", "2026-11-21T09:00:00Z")],
    ]);
    const result = await createMcpPollSource(config, call).sync(undefined);
    expect(result).toEqual({ events: [], nextCursor: "2026-11-22T10:05:00Z" });
  });

  it("pages until it reaches the cursor and emits only newer, included items", async () => {
    const { call, calls } = fakeServer([
      [meeting("c", "2026-11-22T12:00:00Z"), meeting("draft", "2026-11-22T11:30:00Z", false)],
      [meeting("b", "2026-11-22T11:00:00Z"), meeting("a", "2026-11-22T10:05:00Z")],
      [meeting("old", "2026-11-20T00:00:00Z")],
    ]);

    const result = await createMcpPollSource(config, call).sync("2026-11-22T10:05:00Z");

    expect(calls).toEqual([
      { sort: "modified", limit: 2 },
      { sort: "modified", limit: 2, cursor: "1" },
    ]);
    expect(result.nextCursor).toBe("2026-11-22T12:00:00Z");
    expect(result.events.map((e) => [e.sourceId, e.kind, e.occurredAt.toISOString()])).toEqual([
      ["c", "meeting", "2026-11-22T10:00:00.000Z"],
      ["b", "meeting", "2026-11-22T10:00:00.000Z"],
    ]);
  });

  it("keeps the cursor when nothing changed", async () => {
    const { call } = fakeServer([[meeting("a", "2026-11-22T10:05:00Z")]]);
    const result = await createMcpPollSource(config, call).sync("2026-11-22T10:05:00Z");
    expect(result).toEqual({ events: [], nextCursor: "2026-11-22T10:05:00Z" });
  });

  it("describes an item from the configured fields", () => {
    const source = createMcpPollSource(config, fakeServer([]).call);
    expect(source.describe({ title: "Standup" })).toEqual(["Meeting: Standup", "Start: ?"]);
  });
});
