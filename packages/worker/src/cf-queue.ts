export interface CloudflareQueueOptions {
  accountId: string;
  queueId: string;
  apiToken: string;
  everyMs: number;
  onPush(): Promise<void>;
  fetch?: typeof fetch;
}

interface PulledMessage {
  lease_id: string;
}

export function listenToCloudflareQueue(options: CloudflareQueueOptions): () => Promise<void> {
  const doFetch = options.fetch ?? fetch;
  const base = `https://api.cloudflare.com/client/v4/accounts/${options.accountId}/queues/${options.queueId}/messages`;
  const post = async (path: string, body: unknown) => {
    const response = await doFetch(`${base}/${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${options.apiToken}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await response.json()) as {
      success: boolean;
      errors: unknown[];
      result: unknown;
    };
    if (!json.success)
      throw new Error(`Cloudflare queue ${path} failed: ${JSON.stringify(json.errors)}`);
    return json.result;
  };

  let running: Promise<void> | undefined;
  async function drain(): Promise<void> {
    const { messages } = (await post("pull", {
      batch_size: 100,
      visibility_timeout_ms: 120_000,
    })) as {
      messages: PulledMessage[];
    };
    if (messages.length === 0) return;
    await options.onPush();
    await post("ack", { acks: messages.map((m) => ({ lease_id: m.lease_id })), retries: [] });
  }
  const tick = () => {
    running ??= drain()
      .catch((err) => console.error("cloudflare queue pull failed", err))
      .finally(() => {
        running = undefined;
      });
    return running;
  };

  const timer = setInterval(tick, options.everyMs);
  void tick();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
