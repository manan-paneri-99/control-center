import type { DatabaseSync } from "node:sqlite";
import type { Source } from "@jarvis/core";
import { getCursor, setWatchExpiry } from "@jarvis/store";

export interface Job {
  name: string;
  everyMs: number;
  run(): Promise<void>;
}

export interface SchedulerOptions {
  now?: () => number;
  tickMs?: number;
  onError(job: string, err: unknown): void;
}

export function createScheduler(jobs: Job[], options: SchedulerOptions) {
  const now = options.now ?? Date.now;
  const nextRunAt = new Map(jobs.map((job) => [job.name, now()]));
  const running = new Set<string>();
  let timer: NodeJS.Timeout | undefined;

  async function tick(): Promise<void> {
    const at = now();
    const due = jobs.filter(
      (job) => !running.has(job.name) && (nextRunAt.get(job.name) ?? at) <= at,
    );
    await Promise.all(
      due.map(async (job) => {
        running.add(job.name);
        nextRunAt.set(job.name, at + job.everyMs);
        try {
          await job.run();
        } catch (err) {
          options.onError(job.name, err);
        } finally {
          running.delete(job.name);
        }
      }),
    );
  }

  return {
    tick,
    start() {
      timer = setInterval(() => void tick(), options.tickMs ?? 30_000);
      void tick();
    },
    stop() {
      clearInterval(timer);
    },
  };
}

export function watchRenewalJob(
  db: DatabaseSync,
  source: Source,
  options: { renewWhenLeftMs: number; everyMs: number; now?: () => number },
): Job {
  const now = options.now ?? Date.now;
  return {
    name: `${source.id}:renew-watch`,
    everyMs: options.everyMs,
    async run() {
      const row = getCursor(db, source.id);
      if (!row || !source.renewWatch) return;
      if (row.watchExpiresAt && row.watchExpiresAt.getTime() - now() > options.renewWhenLeftMs) {
        return;
      }
      const { expiresAt } = await source.renewWatch();
      setWatchExpiry(db, source.id, expiresAt);
    },
  };
}
