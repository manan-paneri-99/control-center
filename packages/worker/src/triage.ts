import type { DatabaseSync } from "node:sqlite";
import { ModelRequestError, type TriageInput, type TriageResult } from "@jarvis/agents";
import type { MemoryFile, MemoryLine } from "@jarvis/core";
import type { MemorySnapshot } from "@jarvis/memory";
import {
  logMemoryOp,
  MAX_TRIAGE_ATTEMPTS,
  recordDecision,
  recordTriageFailure,
  untriagedEvents,
} from "@jarvis/store";

const BATCH = 20;
const MEMORY_FILES: MemoryFile[] = ["semantic", "procedural"];

export function createTriageJob(deps: {
  db: DatabaseSync;
  harness: string;
  loadMemory(): MemorySnapshot;
  triage(input: TriageInput, memory: MemoryLine[]): Promise<TriageResult>;
  describe(source: string, payload: unknown): string[];
  notify(text: string): Promise<unknown>;
}) {
  let running: Promise<void> | undefined;

  async function run(): Promise<void> {
    const events = untriagedEvents(deps.db, BATCH);
    if (events.length === 0) return;
    const memory = deps.loadMemory();
    for (const file of MEMORY_FILES) {
      const lines = memory.lines.filter((l) => l.file === file).length;
      logMemoryOp(deps.db, {
        op: "read",
        file,
        memoryVersion: memory.version,
        excerpt: `${lines} lines for ${events.length} event(s)`,
        byComponent: "triage",
      });
    }

    const failures: unknown[] = [];
    for (const event of events) {
      try {
        const result = await deps.triage(event, memory.lines);
        recordDecision(deps.db, {
          eventId: event.id,
          model: result.model,
          harness: deps.harness,
          promptHash: result.promptHash,
          urgency: result.decision.urgency,
          action: result.decision.action,
          remindAt: result.decision.remindAt,
          reason: result.decision.reason,
          traceId: result.traceId,
          memoryUsed: result.decision.memoryUsed,
          memoryVersion: memory.version,
        });
      } catch (err) {
        failures.push(err);
        if (err instanceof ModelRequestError) continue;
        const attempts = recordTriageFailure(deps.db, event.id, String(err));
        if (attempts === MAX_TRIAGE_ATTEMPTS) {
          const [line] = deps.describe(event.source, event.payload);
          await deps.notify(`⚠️ skipped triage for ${event.source} item ${line}: ${err}`);
        }
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, `${failures.length} event(s) failed triage`);
    }
  }

  return function triageNow(): Promise<void> {
    running ??= run().finally(() => {
      running = undefined;
    });
    return running;
  };
}
