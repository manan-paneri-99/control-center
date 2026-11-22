import type { DatabaseSync } from "node:sqlite";
import type { Source } from "@jarvis/core";
import { getCursor, recordSync, setWatchExpiry, type Via } from "@jarvis/store";
import type { Job } from "./scheduler";

export function createSyncRunner(db: DatabaseSync, source: Source) {
  let running: Promise<number> | undefined;
  let again = false;

  async function loop(via: Via): Promise<number> {
    let inserted = 0;
    do {
      again = false;
      const result = await source.sync(getCursor(db, source.id)?.cursor);
      inserted += recordSync(db, source.id, result.events, via, result.nextCursor);
    } while (again);
    return inserted;
  }

  return function sync(via: Via): Promise<number> {
    if (running) {
      again = true;
      return running;
    }
    running = loop(via).finally(() => {
      running = undefined;
    });
    return running;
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
