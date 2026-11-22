const REQUIRED = [
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_OWNER_CHAT_ID",
  "ANTHROPIC_API_KEY",
  "LANGFUSE_PUBLIC_KEY",
  "LANGFUSE_SECRET_KEY",
  "LANGFUSE_BASE_URL",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_PROJECT_ID",
  "GMAIL_PUBSUB_TOPIC",
  "GMAIL_PUBSUB_SUBSCRIPTION",
] as const;

export interface Config {
  telegramBotToken: string;
  telegramOwnerChatId: string;
  langfuse: { publicKey: string; secretKey: string; baseUrl: string };
  google: {
    clientId: string;
    clientSecret: string;
    projectId: string;
    gmailTopic: string;
    gmailSubscription: string;
  };
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const missing = REQUIRED.filter((name) => !env[name]);
  if (missing.length > 0) {
    throw new Error(`Missing environment variables: ${missing.join(", ")}`);
  }
  const get = (name: (typeof REQUIRED)[number]) => env[name] as string;
  return {
    telegramBotToken: get("TELEGRAM_BOT_TOKEN"),
    telegramOwnerChatId: get("TELEGRAM_OWNER_CHAT_ID"),
    langfuse: {
      publicKey: get("LANGFUSE_PUBLIC_KEY"),
      secretKey: get("LANGFUSE_SECRET_KEY"),
      baseUrl: get("LANGFUSE_BASE_URL"),
    },
    google: {
      clientId: get("GOOGLE_CLIENT_ID"),
      clientSecret: get("GOOGLE_CLIENT_SECRET"),
      projectId: get("GOOGLE_PROJECT_ID"),
      gmailTopic: get("GMAIL_PUBSUB_TOPIC"),
      gmailSubscription: get("GMAIL_PUBSUB_SUBSCRIPTION"),
    },
  };
}
