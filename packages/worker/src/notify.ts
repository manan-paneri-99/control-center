import type { DatabaseSync } from "node:sqlite";
import type { ActionResult, Button } from "@jarvis/core";
import {
  answerDecision,
  type DecisionKind,
  dueReminders,
  markAlertSent,
  markDecisionSent,
  markReminderSent,
  type Notice,
  type ProposedItem,
  pendingAlerts,
  recordFeedback,
  startEdit,
  unsentDecisions,
  type Verdict,
} from "@jarvis/store";

export type Send = (text: string, buttons: Button[]) => Promise<unknown>;
export type Describe = (source: string, payload: unknown) => string[];

function feedbackButtons(decisionId: number, chosen?: Verdict): Button[] {
  return [
    { label: chosen === "up" ? "👍 ✓" : "👍", action: `fb:${decisionId}:up` },
    { label: chosen === "down" ? "👎 ✓" : "👎", action: `fb:${decisionId}:down` },
  ];
}

export async function deliverPending(
  db: DatabaseSync,
  send: Send,
  describe: Describe,
  now = new Date(),
): Promise<void> {
  const format = (heading: string, notice: Notice) =>
    [
      heading,
      ...describe(notice.event.source, notice.event.payload),
      "",
      notice.reason,
      "",
      `#${notice.decisionId}`,
    ].join("\n");

  for (const alert of pendingAlerts(db)) {
    const heading = alert.urgency === "high" ? "🔴 Needs you now" : "🟠 Needs you today";
    await send(format(heading, alert), feedbackButtons(alert.decisionId));
    markAlertSent(db, alert.decisionId);
  }
  for (const reminder of dueReminders(db, now)) {
    await send(format("⏰ Reminder", reminder), feedbackButtons(reminder.decisionId));
    markReminderSent(db, reminder.reminderId);
  }
}

type Choice = "ok" | "edit" | "no";

function decisionButtons(id: number, chosen?: Choice): Button[] {
  const button = (choice: Choice, label: string) => ({
    label: chosen === choice ? `${label} ✓` : label,
    action: `dec:${id}:${choice}`,
  });
  return [button("ok", "✅"), button("edit", "✏️"), button("no", "❌")];
}

const HEADINGS: Record<DecisionKind, string> = {
  decision: "📌 Decision",
  semantic: "🧠 Remember (fact)",
  procedural: "🧠 Remember (how you like things)",
};

export async function deliverDecisions(
  db: DatabaseSync,
  send: (text: string, buttons: Button[]) => Promise<number>,
): Promise<void> {
  for (const item of unsentDecisions(db)) {
    const messageId = await send(
      `${HEADINGS[item.kind]}\n\n${item.text}`,
      decisionButtons(item.id),
    );
    markDecisionSent(db, item.id, messageId);
    console.log(`decision ${item.id} (${item.kind}) sent to Telegram as message ${messageId}`);
  }
}

export async function handleDecisionAction(
  db: DatabaseSync,
  action: string,
  send: (text: string) => Promise<unknown>,
  onAccepted: (item: ProposedItem) => void,
): Promise<ActionResult | undefined> {
  const match = /^dec:(\d+):(ok|edit|no)$/.exec(action);
  if (!match) return undefined;
  const id = Number(match[1]);
  const choice = match[2] as Choice;
  if (choice === "edit") {
    const item = startEdit(db, id);
    if (!item) return { toast: "Not found." };
    await send(`Send the corrected text for:\n${item.text}\n\n/cancel to keep it as it is.`);
    return { buttons: decisionButtons(id, choice) };
  }
  const item = answerDecision(db, id, choice === "ok" ? "confirmed" : "rejected");
  if (!item) return { toast: "Not found." };
  if (choice === "ok") onAccepted(item);
  return {
    toast: choice === "ok" ? "Confirmed." : "Dropped.",
    buttons: decisionButtons(id, choice),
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
