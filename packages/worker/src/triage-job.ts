import type { DatabaseSync } from "node:sqlite";
import type { TriageInput, TriageResult } from "@jarvis/agents";
import type { ActionResult, Button } from "@jarvis/core";
import {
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
  ].join("\n");
}

export function createTriageJob(deps: {
  db: DatabaseSync;
  harness: string;
  triage(input: TriageInput): Promise<TriageResult>;
  notify: Notify;
}) {
  let running: Promise<void> | undefined;

  async function run(): Promise<void> {
    const failures: unknown[] = [];
    for (const event of untriagedEvents(deps.db, BATCH)) {
      try {
        const result = await deps.triage(event);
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
        });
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
