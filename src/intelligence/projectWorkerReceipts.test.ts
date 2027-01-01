import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { RunStore } from "../store/runStore.js";
import { RunStoreBlackboardAdapter } from "./collaborationBlackboard.js";
import { ProjectWorkerReceiptStore } from "./projectWorkerReceipts.js";
import type { CollaborationBlackboard } from "./collaborationFabricContracts.js";

function fixture() {
  const events: any[] = [];
  const board = {
    async readEvents({ afterSeq, limit }: { afterSeq: number; limit: number }) {
      const available = events.filter((event) => event.seq > afterSeq);
      const page = available.slice(0, limit);
      return { events: page, cursor: { runId: "run_receipt_001", seq: page.at(-1)?.seq ?? events.at(-1)?.seq ?? -1 },
        hasMore: available.length > page.length, nextSeq: page.at(-1)?.seq ?? null };
    },
    async append(input: any) {
      const duplicate = events.find((event) => event.idempotencyKey === input.idempotencyKey);
      if (duplicate) return { event: duplicate.event, cursor: { runId: input.runId, seq: duplicate.event.seq }, duplicate: true };
      if (input.expectedLastSeq !== (events.at(-1)?.seq ?? -1)) throw Error("sequence conflict");
      const event = { eventId: "event_" + events.length, runId: input.runId, seq: events.length, ts: new Date().toISOString(), ...input.event };
      events.push(event);
      return { event, cursor: { runId: input.runId, seq: event.seq }, duplicate: false };
    },
    async readSnapshot() { throw Error("unused"); }
  } as unknown as CollaborationBlackboard;
  return { board, events };
}

const base = {
  projectId: "project_receipt_01", taskId: "task_receipt_01", dispatchId: "dispatch_receipt_01",
  workerId: "worker-01", attempt: 1, providerId: "gpt" as const, recordedAt: "2026-12-30T18:00:00.000Z"
};

test("worker receipt journal is append-only, idempotent, and replayable", async () => {
  const { board, events } = fixture();
  const store = new ProjectWorkerReceiptStore(board);
  assert.equal(await store.begin("run_receipt_001", base), "started");
  assert.equal(await store.begin("run_receipt_001", base), "already_started");
  const artifacts = [{ contractId: "out_main", artifactRef: "coe-artifact:abc", sha256: "a".repeat(64) }];
  await store.append("run_receipt_001", { ...base, state: "artifacts_persisted", artifacts, reason: null });
  await store.append("run_receipt_001", { ...base, state: "verification_passed", artifacts, reason: null });
  await store.append("run_receipt_001", { ...base, state: "completed", artifacts, reason: null });
  assert.equal(await store.begin("run_receipt_001", base), "completed");
  assert.equal((await store.readDispatch("run_receipt_001", base.dispatchId)).length, 4);
  assert.equal(events.length, 4);
});

test("concurrent worker receipt starts elect exactly one provider caller", async () => {
  const { board, events } = fixture();
  const store = new ProjectWorkerReceiptStore(board);
  const results = await Promise.all([
    store.begin("run_receipt_001", base),
    store.begin("run_receipt_001", base)
  ]);
  assert.deepEqual(results.sort(), ["already_started", "started"]);
  assert.equal(events.length, 1);
});

test("worker receipt journal rejects skipped and conflicting transitions", async () => {
  const { board } = fixture();
  const store = new ProjectWorkerReceiptStore(board);
  await assert.rejects(() => store.append("run_receipt_001", { ...base, state: "completed", artifacts: [], reason: null }), /begin at provider_started/);
  await store.begin("run_receipt_001", base);
  await assert.rejects(() => store.append("run_receipt_001", { ...base, state: "completed", artifacts: [], reason: null }), /Illegal receipt transition/);
  await assert.rejects(() => store.append("run_receipt_001", { ...base, state: "provider_started", artifacts: [{ contractId: "x", artifactRef: "ref", sha256: "b".repeat(64) }], reason: null }), /Duplicate receipt state conflicts/);
});

test("RunStore-backed worker receipts survive adapter and RunStore reconstruction", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "coe-worker-receipts-"));
  try {
    const firstRunStore = new RunStore(directory);
    await firstRunStore.initialize();
    const run = firstRunStore.createRun({ question: "Receipt durability", context: "", research: false, lens: "general", mode: "mock" });
    const first = new ProjectWorkerReceiptStore(new RunStoreBlackboardAdapter(firstRunStore));
    assert.equal(await first.begin(run.runId, base), "started");
    const artifacts = [{ contractId: "out_main", artifactRef: "coe-artifact:abc", sha256: "a".repeat(64) }];
    await first.append(run.runId, { ...base, state: "artifacts_persisted", artifacts, reason: null });

    const restartedRunStore = new RunStore(directory);
    await restartedRunStore.initialize();
    const restarted = new ProjectWorkerReceiptStore(new RunStoreBlackboardAdapter(restartedRunStore));
    assert.equal(await restarted.begin(run.runId, base), "already_started");
    const replay = await restarted.readDispatch(run.runId, base.dispatchId);
    assert.deepEqual(replay.map((item) => item.state), ["provider_started", "artifacts_persisted"]);
    assert.equal(replay[1]?.artifacts[0]?.sha256, "a".repeat(64));
    await assert.rejects(() => restarted.append(run.runId, { ...base, state: "artifacts_persisted", artifacts: [], reason: null }), /Duplicate receipt state conflicts/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
