import { ModelRequestError } from "@jarvis/agents";
import type { MemoryLine } from "@jarvis/core";
import { pendingBriefItems } from "@jarvis/store";
import { describe, expect, it } from "vitest";
import { createTriageJob } from "../src/triage";
import { fakeTriage, jobDeps, MEMORY, seed } from "./fixtures";

describe("triage job", () => {
  it("records one decision per event with the memory each used", async () => {
    const db = seed(["urgent", "later", "fyi", "promo"]);
    const { triage, seen, memorySeen } = fakeTriage();
    const run = createTriageJob({ db, ...jobDeps, triage });

    await run();
    await run();

    expect(seen).toEqual(["urgent", "later", "fyi", "promo"]);
    expect(memorySeen).toEqual([MEMORY, MEMORY, MEMORY, MEMORY]);
    const rows = db
      .prepare(
        "SELECT action, trace_id, harness, memory_used_json, memory_version FROM triage_decisions ORDER BY id",
      )
      .all();
    expect(
      rows.map((r) => [
        r.action,
        r.trace_id,
        r.harness,
        JSON.parse(r.memory_used_json as string).map((l: MemoryLine) => l.id),
        r.memory_version,
      ]),
    ).toEqual([
      ["alert_now", "t-urgent", "pi", ["aaa111"], "v1"],
      ["remind_at", "t-later", "pi", [], "v1"],
      ["brief", "t-fyi", "pi", [], "v1"],
      ["ignore", "t-promo", "pi", ["bbb222"], "v1"],
    ]);
    expect(pendingBriefItems(db).map((n) => n.reason)).toEqual(["Shipping update."]);
  });

  it("logs one read per memory file per run that had events", async () => {
    const db = seed(["urgent", "promo"]);
    const run = createTriageJob({ db, ...jobDeps, triage: fakeTriage().triage });
    await run();
    await run();
    const ops = db
      .prepare("SELECT op, file, memory_version, excerpt FROM memory_ops ORDER BY id")
      .all();
    expect(ops.map((o) => [o.op, o.file, o.memory_version, o.excerpt])).toEqual([
      ["read", "semantic", "v1", "1 lines for 2 event(s)"],
      ["read", "procedural", "v1", "1 lines for 2 event(s)"],
    ]);
  });

  it("keeps going past a failing event, retries it next run, and reports the failure", async () => {
    const db = seed(["urgent", "promo"]);
    let failing = true;
    const { triage, seen } = fakeTriage((s) => s === "urgent" && failing);
    const run = createTriageJob({ db, ...jobDeps, triage });

    await expect(run()).rejects.toThrow("1 event(s) failed triage");
    failing = false;
    await run();

    expect(seen).toEqual(["urgent", "promo", "urgent"]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM triage_decisions").get()?.n).toBe(2);
  });

  it("skips an event after 3 failures of its own, notifying once, and moves on", async () => {
    const db = seed(["urgent", "promo"]);
    const { triage, seen } = fakeTriage((s) => s === "urgent");
    const notices: string[] = [];
    const run = createTriageJob({
      db,
      ...jobDeps,
      triage,
      notify: async (text) => void notices.push(text),
    });

    for (let i = 0; i < 4; i++) await run().catch(() => {});

    expect(seen).toEqual(["urgent", "promo", "urgent", "urgent"]);
    expect(notices).toEqual(["⚠️ skipped triage for gmail item urgent: Error: model timeout"]);
  });

  it("does not count model request failures against the event", async () => {
    const db = seed(["urgent"]);
    let calls = 0;
    const run = createTriageJob({
      db,
      ...jobDeps,
      triage: async () => {
        calls++;
        throw new ModelRequestError("credit balance is too low");
      },
    });

    for (let i = 0; i < 5; i++) await run().catch(() => {});

    expect(calls).toBe(5);
    expect(db.prepare("SELECT COUNT(*) AS n FROM triage_failures").get()?.n).toBe(0);
  });

  it("does not triage the same event twice when runs overlap", async () => {
    const db = seed(["urgent"]);
    const { triage, seen } = fakeTriage();
    const run = createTriageJob({ db, ...jobDeps, triage });
    await Promise.all([run(), run(), run()]);
    expect(seen).toEqual(["urgent"]);
  });
});
