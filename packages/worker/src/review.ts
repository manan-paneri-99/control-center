import type { DatabaseSync } from "node:sqlite";
import type { CallReview, Resolution, ReviewInput } from "@jarvis/agents";
import type { MemoryFile, MemoryLine } from "@jarvis/core";
import {
  appendEpisode,
  loadMemory,
  type MemorySnapshot,
  remember,
  rememberRule,
} from "@jarvis/memory";
import {
  type Closure,
  logMemoryOp,
  openDecisions,
  type ProposedItem,
  type ReviewableCall,
  recordReview,
  unreviewedCalls,
} from "@jarvis/store";

const MEMORY_FILES: MemoryFile[] = ["semantic", "procedural"];

const STATUS: Record<Resolution["outcome"], Closure["status"]> = {
  kept: "confirmed",
  changed: "edited",
  dropped: "rejected",
};
const MARK: Record<Closure["status"], string> = { confirmed: "✅", edited: "✏️", rejected: "❌" };

export function createReviewJob(deps: {
  db: DatabaseSync;
  memoryDir: string;
  timeZone: string;
  loadMemory(): MemorySnapshot;
  review(input: ReviewInput): Promise<{ review: CallReview; traceId: string }>;
  notify(text: string): Promise<unknown>;
}) {
  return async function run(): Promise<void> {
    for (const call of unreviewedCalls(deps.db)) {
      const memory = deps.loadMemory();
      for (const file of MEMORY_FILES) {
        logMemoryOp(deps.db, {
          op: "read",
          file,
          memoryVersion: memory.version,
          excerpt: `call ${call.id} review`,
          byComponent: "review",
        });
      }
      const open = openDecisions(deps.db);
      const { review, traceId } = await deps.review({
        kind: call.kind,
        endedAt: call.endedAt,
        timeZone: deps.timeZone,
        memory: memory.lines,
        transcript: call.transcript,
        openDecisions: open.map((d) => ({ id: d.id, text: d.text })),
      });
      const { closed } = recordReview(
        deps.db,
        call.id,
        [
          ...review.decisions.map((text) => ({ kind: "decision" as const, text })),
          ...review.memory.map((m) => ({ kind: m.file, text: m.text })),
        ],
        review.resolved.map((r) => ({
          id: r.id,
          status: STATUS[r.outcome],
          text: r.outcome === "changed" ? r.text : undefined,
        })),
        review.summary,
        traceId,
      );
      const closedLines = closed.map(
        (c) => `${MARK[c.status]} ${c.text ?? open.find((d) => d.id === c.id)?.text}`,
      );
      const file = appendEpisode(
        deps.memoryDir,
        call.localDate,
        episode(call, review, closedLines, deps.timeZone),
      );
      logMemoryOp(deps.db, {
        op: "write",
        file,
        memoryVersion: memory.version,
        excerpt: `call ${call.id}: ${review.decisions.length} decision(s), ${review.memory.length} memory proposal(s)`,
        byComponent: "review",
        traceId,
      });
      console.log(
        `call ${call.id} reviewed: ${review.decisions.length} decision(s), ${review.memory.length} memory proposal(s), ${closed.length} closed`,
      );
      if (closedLines.length > 0) {
        await deps.notify(`Closed in this conversation:\n${closedLines.join("\n")}`);
      }
    }
  };
}

/** Writes an accepted memory proposal to its file; decisions need no write. */
export function applyMemoryProposal(
  db: DatabaseSync,
  memoryDir: string,
  item: ProposedItem,
): MemoryLine | undefined {
  if (item.kind === "decision") return undefined;
  const before = loadMemory(memoryDir).version;
  const line =
    item.kind === "semantic" ? remember(memoryDir, item.text) : rememberRule(memoryDir, item.text);
  const after = loadMemory(memoryDir).version;
  if (after === before) return line;
  logMemoryOp(db, {
    op: "write",
    file: line.file,
    memoryVersion: after,
    excerpt: `[${line.id}] ${line.text} (decision ${item.id})`,
    byComponent: "telegram:decision",
  });
  return line;
}

function episode(
  call: ReviewableCall,
  review: CallReview,
  closedLines: string[],
  timeZone: string,
): string {
  const time = call.endedAt.toLocaleTimeString("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
  });
  const list = (items: string[]) =>
    items.length ? items.map((i) => `- ${i}`).join("\n") : "- none";
  return [
    `## ${call.kind[0]?.toUpperCase()}${call.kind.slice(1)} call, ended ${time}`,
    "",
    review.summary,
    "",
    "Proposed decisions:",
    list(review.decisions),
    "",
    ...(closedLines.length ? ["Closed earlier decisions:", list(closedLines), ""] : []),
    "Proposed memory:",
    list(review.memory.map((m) => `(${m.file}) ${m.text}`)),
  ].join("\n");
}
