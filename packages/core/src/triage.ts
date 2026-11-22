export const URGENCIES = ["high", "normal", "low"] as const;
export type Urgency = (typeof URGENCIES)[number];

export const TRIAGE_ACTIONS = ["alert_now", "remind_at", "brief", "ignore"] as const;
export type TriageAction = (typeof TRIAGE_ACTIONS)[number];

export type MemoryFile = "semantic" | "procedural";

export interface MemoryLine {
  id: string;
  file: MemoryFile;
  text: string;
}
