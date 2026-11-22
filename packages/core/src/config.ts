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
] as const;

export interface Config {
  telegramBotToken: string;
  telegramOwnerChatId: string;
  langfuse: { publicKey: string; secretKey: string; baseUrl: string };
  google: {
    clientId: string;
    clientSecret: string;
    projectId: string;
  };
}

export type Env = Record<string, string | undefined>;

export function requireEnv<const N extends string>(
  env: Env,
  names: readonly N[],
): Record<N, string> {
  const missing = names.filter((name) => !env[name]);
  if (missing.length > 0) {
    throw new Error(`Missing environment variables: ${missing.join(", ")}`);
  }
  return Object.fromEntries(names.map((name) => [name, env[name]])) as Record<N, string>;
}

export function loadConfig(env: Env): Config {
  const vars = requireEnv(env, REQUIRED);
  const get = (name: (typeof REQUIRED)[number]) => vars[name];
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
    },
  };
}
