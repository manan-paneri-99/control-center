import { calendar } from "@googleapis/calendar";
import { gmail } from "@googleapis/gmail";
import { createCalendarSource } from "@jarvis/calendar";
import { type Env, requireEnv, type Source } from "@jarvis/core";
import { createGmailSource } from "@jarvis/gmail";
import {
  createMcpPollSource,
  keychainAuthProvider,
  type McpPollConfig,
  mcpCaller,
} from "@jarvis/mcp";
import type { OAuth2Client } from "google-auth-library";
import { listenToCloudflareQueue } from "./cf-queue";
import { listenForPushes } from "./pubsub";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

interface RowBase {
  id: string;
  catchUpEveryMs: number;
  silenceMs: number;
}

export type ConnectorRow =
  | (RowBase & { kind: "gmail" })
  | (RowBase & { kind: "calendar"; horizonDays: number })
  | (RowBase & { kind: "mcp"; url: string; poll: Omit<McpPollConfig, "id"> });

export const REGISTRY: ConnectorRow[] = [
  { id: "gmail", kind: "gmail", catchUpEveryMs: 15 * MINUTE, silenceMs: 12 * HOUR },
  {
    id: "calendar",
    kind: "calendar",
    catchUpEveryMs: 15 * MINUTE,
    silenceMs: 3 * DAY,
    horizonDays: 14,
  },
  {
    id: "wispr",
    kind: "mcp",
    catchUpEveryMs: 15 * MINUTE,
    silenceMs: 7 * DAY,
    url: "https://api.wisprflow.ai/connect/mcp",
    poll: {
      kind: "meeting",
      tool: "search_meetings",
      args: { sort: "modified", limit: 50 },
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
        { label: "Notes", field: "share_link" },
      ],
    },
  },
];

export type StopListening = () => Promise<void>;

export interface Connector {
  row: ConnectorRow;
  source: Source;
  renewWatchWhenLeftMs?: number;
  listen?(onPush: () => Promise<void>): StopListening;
}

export interface ConnectorContext {
  env: Env;
  googleAuth: OAuth2Client;
  googleProjectId: string;
}

export function buildConnector(row: ConnectorRow, ctx: ConnectorContext): Connector {
  switch (row.kind) {
    case "gmail": {
      const env = requireEnv(ctx.env, ["GMAIL_PUBSUB_TOPIC", "GMAIL_PUBSUB_SUBSCRIPTION"]);
      return {
        row,
        source: createGmailSource(
          gmail({ version: "v1", auth: ctx.googleAuth }).users,
          env.GMAIL_PUBSUB_TOPIC,
        ),
        renewWatchWhenLeftMs: 6 * DAY,
        listen: (onPush) =>
          listenForPushes({
            projectId: ctx.googleProjectId,
            subscription: env.GMAIL_PUBSUB_SUBSCRIPTION,
            authClient: ctx.googleAuth,
            onPush,
          }),
      };
    }
    case "calendar": {
      const env = requireEnv(ctx.env, [
        "CALENDAR_WEBHOOK_URL",
        "CALENDAR_CHANNEL_TOKEN",
        "CLOUDFLARE_ACCOUNT_ID",
        "CLOUDFLARE_API_TOKEN",
        "CLOUDFLARE_QUEUE_ID",
      ]);
      return {
        row,
        source: createCalendarSource(calendar({ version: "v3", auth: ctx.googleAuth }).events, {
          webhookUrl: env.CALENDAR_WEBHOOK_URL,
          channelToken: env.CALENDAR_CHANNEL_TOKEN,
          horizonDays: row.horizonDays,
        }),
        renewWatchWhenLeftMs: 2 * DAY,
        listen: (onPush) =>
          listenToCloudflareQueue({
            accountId: env.CLOUDFLARE_ACCOUNT_ID,
            queueId: env.CLOUDFLARE_QUEUE_ID,
            apiToken: env.CLOUDFLARE_API_TOKEN,
            everyMs: 30_000,
            onPush,
          }),
      };
    }
    case "mcp": {
      const auth = keychainAuthProvider(row.id, () => {
        throw new Error(`${row.id} is not authorized. Run \`pnpm mcp:auth ${row.id}\`.`);
      });
      return {
        row,
        source: createMcpPollSource({ id: row.id, ...row.poll }, mcpCaller(row.url, auth)),
      };
    }
  }
}
