import type { DatabaseSync } from "node:sqlite";
import type { ActionResult, Button } from "@jarvis/core";
import {
  dueReminders,
  markAlertSent,
  markReminderSent,
  type Notice,
  pendingAlerts,
  recordFeedback,
  type Verdict,
} from "@jarvis/store";

export type Send = (text: string, buttons: Button[]) => Promise<void>;

function feedbackButtons(decisionId: number, chosen?: Verdict): Button[] {
  return [
    { label: chosen === "up" ? "👍 ✓" : "👍", action: `fb:${decisionId}:up` },
    { label: chosen === "down" ? "👎 ✓" : "👎", action: `fb:${decisionId}:down` },
  ];
}

function formatNotice(heading: string, notice: Notice): string {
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

export async function deliverPending(
  db: DatabaseSync,
  send: Send,
  now = new Date(),
): Promise<void> {
  for (const alert of pendingAlerts(db)) {
    const heading = alert.urgency === "high" ? "🔴 Needs you now" : "🟠 Needs you today";
    await send(formatNotice(heading, alert), feedbackButtons(alert.decisionId));
    markAlertSent(db, alert.decisionId);
  }
  for (const reminder of dueReminders(db, now)) {
    await send(formatNotice("⏰ Reminder", reminder), feedbackButtons(reminder.decisionId));
    markReminderSent(db, reminder.reminderId);
  }
}

export function handleFeedbackAction(db: DatabaseSync, action: string): ActionResult | undefined {
  const match = /^fb:(\d+):(up|down)$/.exec(action);
  if (!match) return undefined;
  const decisionId = Number(match[1]);
  const verdict = match[2] as Verdict;
  recordFeedback(db, decisionId, verdict);
  return { toast: "Thanks, noted.", buttons: feedbackButtons(decisionId, verdict) };
}
