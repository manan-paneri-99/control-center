import type { DatabaseSync } from "node:sqlite";
import { dueReminders, markReminderSent } from "@jarvis/store";
import { feedbackButtons, formatNotice, type Notify } from "./triage-job";

export function createReminderJob(deps: { db: DatabaseSync; notify: Notify; now?: () => Date }) {
  const now = deps.now ?? (() => new Date());
  return async function sendDueReminders(): Promise<void> {
    for (const reminder of dueReminders(deps.db, now())) {
      await deps.notify(
        formatNotice("⏰ Reminder", reminder),
        feedbackButtons(reminder.decisionId),
      );
      markReminderSent(deps.db, reminder.reminderId);
    }
  };
}
