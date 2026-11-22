import type { DatabaseSync } from "node:sqlite";
import type { Source } from "@jarvis/core";
import { getCursor, recordSync, type Via } from "@jarvis/store";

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
