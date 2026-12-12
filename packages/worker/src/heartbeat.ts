export interface HeartbeatSource {
  id: string;
  silenceMs: number;
}

export interface HeartbeatOptions {
  maxFailures: number;
  watchWarnMs: number;
  startedAt: Date;
  lastEventAt(source: string): Date | undefined;
  watchExpiresAt(source: string): Date | undefined;
  notify(text: string): Promise<unknown>;
}

export function createHeartbeat(sources: HeartbeatSource[], options: HeartbeatOptions) {
  const failures = new Map<string, number>();
  const active = new Set<string>();

  async function raise(key: string, text: string) {
    if (active.has(key)) return;
    active.add(key);
    await options.notify(text);
  }

  async function clear(key: string, text?: string) {
    if (!active.delete(key)) return;
    if (text) await options.notify(text);
  }

  return {
    async succeeded(name: string) {
      failures.set(name, 0);
      await clear(`${name}:failing`, `✅ ${name} recovered`);
    },
    async failed(name: string, err: unknown) {
      const count = (failures.get(name) ?? 0) + 1;
      failures.set(name, count);
      if (count >= options.maxFailures) {
        await raise(`${name}:failing`, `⚠️ ${name} failed ${count} times in a row: ${err}`);
      }
    },
    async check(now: Date) {
      for (const { id: source, silenceMs } of sources) {
        const since = options.lastEventAt(source) ?? options.startedAt;
        const silentMs = now.getTime() - since.getTime();
        if (silentMs > silenceMs) {
          const hours = Math.floor(silentMs / 3_600_000);
          await raise(`${source}:silent`, `⚠️ no ${source} events for ${hours} h`);
        } else {
          await clear(`${source}:silent`);
        }

        const expiresAt = options.watchExpiresAt(source);
        if (expiresAt && expiresAt.getTime() - now.getTime() < options.watchWarnMs) {
          await raise(`${source}:watch`, `⚠️ ${source} watch expires at ${expiresAt.toISOString()}`);
        } else {
          await clear(`${source}:watch`);
        }
      }
    },
  };
}
