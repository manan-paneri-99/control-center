import type { DatabaseSync } from "node:sqlite";
import type { TriageInput, TriageResult } from "@jarvis/agents";
import type { MemoryFile, MemoryLine } from "@jarvis/core";
import type { MemorySnapshot } from "@jarvis/memory";
import { logMemoryOp, recordDecision, untriagedEvents } from "@jarvis/store";

const BATCH = 20;
const MEMORY_FILES: MemoryFile[] = ["semantic", "procedural"];

export function createTriageJob(deps: {
  db: DatabaseSync;
  harness: string;
  loadMemory(): MemorySnapshot;
  triage(input: TriageInput, memory: MemoryLine[]): Promise<TriageResult>;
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
