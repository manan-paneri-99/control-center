import type { DatabaseSync } from "node:sqlite";
import type { TriageInput, TriageResult } from "@jarvis/agents";
import type { ActionResult, Button } from "@jarvis/core";
import type { MemoryFile, MemoryLine, MemorySnapshot } from "@jarvis/memory";
import {
  logMemoryOp,
  markAlertSent,
  type Notice,
  pendingAlerts,
  recordDecision,
  recordFeedback,
  untriagedEvents,
  type Verdict,
} from "@jarvis/store";

const BATCH = 20;

export type Notify = (text: string, buttons: Button[]) => Promise<void>;

export function feedbackButtons(decisionId: number, chosen?: Verdict): Button[] {
  return [
    { label: chosen === "up" ? "👍 ✓" : "👍", action: `fb:${decisionId}:up` },
    { label: chosen === "down" ? "👎 ✓" : "👎", action: `fb:${decisionId}:down` },
  ];
}

export function formatNotice(heading: string, notice: Notice): string {
  const payload = notice.event.payload as { from?: string; subject?: string };
  return [
    heading,
    `From: ${payload.from ?? "?"}`,
    `Subject: ${payload.subject ?? "(no subject)"}`,
    "",
    notice.reason,
    "",
    `#${notice.decisionId}`,
  ].join("\n");
}

export function createTriageJob(deps: {
  db: DatabaseSync;
  harness: string;
  loadMemory(): MemorySnapshot;
  triage(input: TriageInput, memory: MemoryLine[]): Promise<TriageResult>;
  notify: Notify;
}) {
  let running: Promise<void> | undefined;

  async function run(): Promise<void> {
    const failures: unknown[] = [];
    const events = untriagedEvents(deps.db, BATCH);
    const memory = events.length > 0 ? deps.loadMemory() : undefined;
    for (const event of events) {
      try {
        const snapshot = memory as MemorySnapshot;
        const result = await deps.triage(event, snapshot.lines);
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
          memoryVersion: snapshot.version,
        });
        for (const file of ["semantic", "procedural"] satisfies MemoryFile[]) {
          logMemoryOp(deps.db, {
            op: "read",
            file,
            memoryVersion: snapshot.version,
            excerpt: JSON.stringify(
              result.decision.memoryUsed.filter((l) => l.file === file).map((l) => l.id),
            ),
            byComponent: "triage",
            traceId: result.traceId,
          });
        }
      } catch (err) {
        failures.push(err);
      }
    }
    for (const alert of pendingAlerts(deps.db)) {
      const heading = alert.urgency === "high" ? "🔴 Needs you now" : "🟠 Needs you today";
      await deps.notify(formatNotice(heading, alert), feedbackButtons(alert.decisionId));
      markAlertSent(deps.db, alert.decisionId);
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

export function handleFeedbackAction(db: DatabaseSync, action: string): ActionResult | undefined {
  const match = /^fb:(\d+):(up|down)$/.exec(action);
  if (!match) return undefined;
  const decisionId = Number(match[1]);
  const verdict = match[2] as Verdict;
  recordFeedback(db, decisionId, verdict);
  return { toast: "Thanks, noted.", buttons: feedbackButtons(decisionId, verdict) };
}
