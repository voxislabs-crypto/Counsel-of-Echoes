import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { CouncilEvent, RunRequest } from "../core/schemas.js";
import { RunStore } from "../store/runStore.js";
import { RunStoreBlackboardAdapter } from "./collaborationBlackboard.js";
import { seatWorkItemSchema, type SeatWorkItem } from "./collaborationFabricContracts.js";
import { BlackboardWorkQueue, EventReactiveScheduler } from "./reactiveScheduler.js";

const request: RunRequest = {
  question: "How should reactive work stay on the blackboard?",
  context: "",
  research: false,
  lens: "general",
  mode: "mock"
};

test("a private note schedules nothing and a thread wakes only its responder", () => {
  const scheduler = new EventReactiveScheduler();
  const snapshot = { runId: "run_12345678", scopeId: "scope_12345678", queuedWorkItems: [] as SeatWorkItem[] };
  const privateNote = event("collaboration.seat.private.recorded", { note: { scopeId: snapshot.scopeId } });
  return scheduler.planFromEvent({ runId: snapshot.runId, event: privateNote, snapshot }).then((items) => {
    assert.deepEqual(items, []);
  }).then(async () => {
    const opened = event("collaboration.negotiation.thread.opened", {
      thread: {
        threadId: "thread_12345678",
        runId: snapshot.runId,
        scopeId: snapshot.scopeId,
        expectedResponderSeatId: "claude",
        status: "awaiting_response",
        subject: { kind: "contribution", id: "contrib_12345678", revision: null }
      }
    });
    const planned = await scheduler.planFromEvent({ runId: snapshot.runId, event: opened, snapshot });
    assert.equal(planned.length, 1);
    assert.equal(planned[0]?.seatId, "claude");
    assert.equal(planned[0]?.kind, "answer_challenge");
    assert.equal(planned[0]?.dependsOnWorkItemIds.length, 0);
    const again = await scheduler.planFromEvent({
      runId: snapshot.runId,
      event: opened,
      snapshot: { ...snapshot, queuedWorkItems: planned }
    });
    assert.deepEqual(again, []);
  });
});

test("the work queue leases independent items together and waits on dependencies", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "coe-work-queue-"));
  try {
    const store = new RunStore(directory);
    await store.initialize();
    const run = store.createRun(request);
    const board = new RunStoreBlackboardAdapter(store);
    await store.appendEvent(run.runId, {
      type: "collaboration.chamber.opened",
      payload: {
        scopeId: "scope_12345678",
        question: request.question,
        modeId: "research_deliberation",
        forgeAuthority: "none"
      }
    });
    const opened = store.getRun(run.runId)!.events[0]!;
    const queue = new BlackboardWorkQueue(board, store, run.runId);
    const first = work(run.runId, opened.eventId, "gpt", "research-gpt", []);
    const second = work(run.runId, opened.eventId, "claude", "research-claude", []);
    const blocked = work(run.runId, opened.eventId, "grok", "synthesis", [first.workItemId]);
    await queue.enqueue([first, second, blocked]);

    const wave = [];
    for (;;) {
      const lease = await queue.claimNext({
        workerId: "test-worker",
        now: "2026-12-22T12:00:00.000Z",
        leaseDurationMs: 60_000
      });
      if (!lease) break;
      wave.push(lease);
    }
    assert.deepEqual(wave.map((lease) => lease.workItem.seatId).sort(), ["claude", "gpt"]);
    const gpt = wave.find((lease) => lease.workItem.seatId === "gpt");
    assert.ok(gpt);
    await queue.acknowledge({
      leaseId: gpt.leaseId,
      resultEventIds: [opened.eventId],
      acknowledgedAt: "2026-12-22T12:01:00.000Z"
    });
    const released = await queue.claimNext({
      workerId: "test-worker",
      now: "2026-12-22T12:02:00.000Z",
      leaseDurationMs: 60_000
    });
    assert.equal(released?.workItem.seatId, "grok");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

function event(type: CouncilEvent["type"], payload: Record<string, unknown>): CouncilEvent {
  return {
    eventId: "event_12345678",
    runId: "run_12345678",
    seq: 4,
    ts: "2026-12-22T12:00:00.000Z",
    type,
    payload
  };
}

function work(runId: string, sourceEventId: string, seatId: "gpt" | "claude" | "grok", dedupeKey: string, dependsOnWorkItemIds: string[]): SeatWorkItem {
  return seatWorkItemSchema.parse({
    schemaVersion: 1,
    workItemId: `work-${seatId}-12345678`,
    runId,
    scopeId: "scope_12345678",
    seatId,
    kind: dependsOnWorkItemIds.length > 0 ? "prepare_synthesis" : "research",
    reason: "initial_assignment",
    sourceEventId,
    threadId: null,
    subjectRefs: [],
    readAfterSeq: 0,
    expectedOutputContractId: "seat_contribution.v1",
    priority: seatId === "gpt" ? 10 : 20,
    dedupeKey,
    dependsOnWorkItemIds,
    attemptCount: 0,
    maxAttempts: 1,
    status: "queued",
    queuedAt: `2026-12-22T12:00:0${seatId === "gpt" ? "1" : "2"}.000Z`,
    notBefore: null,
    expiresAt: null
  });
}
