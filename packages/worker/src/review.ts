import type { DatabaseSync } from "node:sqlite";
import type { CallReview, ReviewInput } from "@jarvis/agents";
import type { MemoryFile, MemoryLine } from "@jarvis/core";
import {
  appendEpisode,
  loadMemory,
  type MemorySnapshot,
  remember,
  rememberRule,
} from "@jarvis/memory";
import {
  logMemoryOp,
  type ProposedItem,
  type ReviewableCall,
  recordReview,
  unreviewedCalls,
} from "@jarvis/store";

const MEMORY_FILES: MemoryFile[] = ["semantic", "procedural"];

export function createReviewJob(deps: {
  db: DatabaseSync;
  memoryDir: string;
  timeZone: string;
  loadMemory(): MemorySnapshot;
  review(input: ReviewInput): Promise<{ review: CallReview; traceId: string }>;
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
      const { review, traceId } = await deps.review({
        kind: call.kind,
        endedAt: call.endedAt,
        timeZone: deps.timeZone,
        memory: memory.lines,
        transcript: call.transcript,
      });
      recordReview(
        deps.db,
        call.id,
        [
          ...review.decisions.map((text) => ({ kind: "decision" as const, text })),
          ...review.memory.map((m) => ({ kind: m.file, text: m.text })),
        ],
        traceId,
      );
      const file = appendEpisode(
        deps.memoryDir,
        call.localDate,
        episode(call, review, deps.timeZone),
      );
      logMemoryOp(deps.db, {
        op: "write",
        file,
        memoryVersion: memory.version,
        excerpt: `call ${call.id}: ${review.decisions.length} decision(s), ${review.memory.length} memory proposal(s)`,
        byComponent: "review",
        traceId,
      });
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

function episode(call: ReviewableCall, review: CallReview, timeZone: string): string {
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
    "Proposed memory:",
    list(review.memory.map((m) => `(${m.file}) ${m.text}`)),
  ].join("\n");
}
