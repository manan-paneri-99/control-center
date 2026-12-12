const MAX_BACKOFF_MS = 30 * 60_000;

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
  const failures = new Map<string, number>();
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
          failures.delete(job.name);
        } catch (err) {
          const count = (failures.get(job.name) ?? 0) + 1;
          failures.set(job.name, count);
          const backoff = Math.min(job.everyMs * 2 ** count, Math.max(job.everyMs, MAX_BACKOFF_MS));
          nextRunAt.set(job.name, at + backoff);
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
