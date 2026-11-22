import type { Source, SourceEvent } from "@jarvis/core";
import type { CallTool } from "./client";

export interface McpPollConfig {
  id: string;
  kind: string;
  tool: string;
  args: Record<string, unknown>;
  items: string;
  itemId: string;
  itemTime: string;
  itemVersion: string;
  include?: Record<string, unknown>;
  nextCursor: string;
  cursorArg: string;
  describe: { label: string; field: string }[];
}

type Item = Record<string, unknown>;

export function createMcpPollSource(config: McpPollConfig, call: CallTool): Source {
  const included = (item: Item) =>
    Object.entries(config.include ?? {}).every(([key, value]) => item[key] === value);

  return {
    id: config.id,
    async sync(cursor) {
      const fresh: Item[] = [];
      let newest = cursor;
      let page: string | undefined;
      pages: do {
        const response = (await call(config.tool, {
          ...config.args,
          ...(page ? { [config.cursorArg]: page } : {}),
        })) as Item;
        for (const item of (response[config.items] as Item[] | undefined) ?? []) {
          const version = String(item[config.itemVersion]);
          if (cursor === undefined || version <= cursor) {
            newest ??= version;
            break pages;
          }
          if (version > (newest ?? "")) newest = version;
          if (included(item)) fresh.push(item);
        }
        page = response[config.nextCursor] as string | undefined;
      } while (page);

      const events: SourceEvent[] = fresh.map((item) => ({
        sourceId: String(item[config.itemId]),
        kind: config.kind,
        occurredAt: new Date(String(item[config.itemTime])),
        payload: item,
      }));
      return { events, nextCursor: newest ?? "" };
    },
    describe(payload) {
      const item = payload as Item;
      return config.describe.map(({ label, field }) => `${label}: ${item[field] ?? "?"}`);
    },
  };
}
