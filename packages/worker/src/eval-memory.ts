import { fileURLToPath } from "node:url";
import { createModels } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { startTracing, triageEvent } from "@jarvis/agents";
import { loadConfig } from "@jarvis/core";
import { loadMemory } from "@jarvis/memory";
import { compareExperiment, openDb, recentEvents, recordExperiment } from "@jarvis/store";
import { TRIAGE_MODEL } from "./models";

const DB_PATH = fileURLToPath(new URL("../../../data/jarvis.db", import.meta.url));
const MEMORY_DIR = fileURLToPath(new URL("../../../memory/", import.meta.url));
const LIMIT = Number(process.argv[2] ?? 20);

const config = loadConfig(process.env);
const stopTracing = startTracing(config.langfuse);
const db = openDb(DB_PATH);
const models = createModels();
models.setProvider(anthropicProvider());

const memory = loadMemory(MEMORY_DIR);
const events = recentEvents(db, LIMIT);
const runId = new Date().toISOString();
if (events.length < LIMIT)
  console.warn(`Only ${events.length} events available (wanted ${LIMIT}).`);
console.log(
  `run ${runId}: ${events.length} events × 2 variants, memory ${memory.version} (${memory.lines.length} lines)`,
);

const variants = [
  { name: "with_memory", lines: memory.lines },
  { name: "without_memory", lines: [] },
];
for (const event of events) {
  for (const variant of variants) {
    const result = await triageEvent(models, TRIAGE_MODEL, event, {
      memory: variant.lines,
      now: new Date(event.occurredAt.getTime() + 60_000),
      traceName: `eval:triage:${variant.name}`,
    });
    recordExperiment(db, {
      runId,
      variant: variant.name,
      eventId: event.id,
      model: result.model,
      promptHash: result.promptHash,
      memoryVersion: variant.lines.length > 0 ? memory.version : undefined,
      urgency: result.decision.urgency,
      action: result.decision.action,
      remindAt: result.decision.remindAt,
      reason: result.decision.reason,
      memoryUsed: result.decision.memoryUsed,
      traceId: result.traceId,
    });
  }
}

const comparison = compareExperiment(db, runId);
let changed = 0;
for (const row of comparison) {
  const action = (variant: string) => row.results.find((r) => r.variant === variant)?.action;
  const withMemory = action("with_memory");
  const withoutMemory = action("without_memory");
  const subject = String((row.payload as { subject?: string }).subject ?? "").slice(0, 40);
  const diff = withMemory !== withoutMemory;
  if (diff) changed++;
  const used =
    row.results.find((r) => r.variant === "with_memory")?.memoryUsed.map((l) => l.id) ?? [];
  console.log(
    `${diff ? "≠" : "="} #${row.eventId} ${subject.padEnd(40)} without=${withoutMemory} with=${withMemory}` +
      ` live=${row.liveAction ?? "-"} feedback=${row.verdict ?? "-"} memory=[${used.join(",")}]`,
  );
}
console.log(
  `\n${changed}/${comparison.length} decisions changed with memory. Stored as run_id=${runId}.`,
);
await stopTracing();
