import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { RunRequest } from "../core/schemas.js";
import { RunStore } from "../store/runStore.js";
import { RunStoreBlackboardAdapter } from "./collaborationBlackboard.js";

const request: RunRequest = {
  question: "How should the Council preserve shared collaboration state?",
  context: "",
  research: false,
  lens: "general",
  mode: "mock"
};

const at = "2026-12-21T12:00:00.000Z";
const runId = "run_12345678";
const scopeId = "scope_12345678";

async function withBlackboard(callback: (board: RunStoreBlackboardAdapter, store: RunStore) => Promise<void>) {
  const directory = await mkdtemp(path.join(tmpdir(), "coe-blackboard-"));
  const store = new RunStore(directory);
  await store.initialize();
  const run = store.createRun(request);
  const board = new RunStoreBlackboardAdapter(store);
  try {
    await callback(board, store);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const thread = {
  schemaVersion: 1 as const,
  threadId: "thread_12345678",
  runId,
  scopeId,
  protocolId: "claim-challenge",
  protocolVersion: "1.0.0",
  modeId: "engineering_council" as const,
  subject: { kind: "finding" as const, id: "finding_12345678", revision: null },
  participantSeatIds: ["gpt", "claude"] as const,
  openedBySeatId: "claude" as const,
  responsibleSeatId: "gpt" as const,
  expectedResponderSeatId: "gpt" as const,
  status: "awaiting_response" as const,
  exchangeCount: 0,
  maxExchanges: 4,
  version: 0,
  lastEventSeq: 1,
  createdAt: at,
  updatedAt: at
};

const workItem = {
  schemaVersion: 1 as const,
  workItemId: "work_12345678",
  runId,
  scopeId,
  seatId: "gpt" as const,
  kind: "answer_challenge" as const,
  reason: "challenge_received" as const,
  sourceEventId: "event_12345678",
  threadId: thread.threadId,
  subjectRefs: [thread.subject],
  readAfterSeq: 3,
  expectedOutputContractId: "negotiation_action.v1",
  priority: 80,
  dedupeKey: "thread_12345678:gpt:answer",
  dependsOnWorkItemIds: [],
  attemptCount: 0,
  maxAttempts: 2,
  status: "queued" as const,
  queuedAt: at,
  notBefore: null,
  expiresAt: null
};

test("Blackboard rebuilds its snapshot and thread/work projections from RunStore history", async () => {
  await withBlackboard(async (board, store) => {
    const run = store.createRun(request);
    await store.appendEvent(run.runId, {
      type: "collaboration.artifact.capture_failed",
      payload: { scopeId, reason: "Fixture establishes the collaboration scope." }
    });
    await store.appendEvent(run.runId, {
      type: "collaboration.negotiation.thread.opened",
      payload: { thread: { ...thread, runId: run.runId } }
    });
    await store.appendEvent(run.runId, {
      type: "collaboration.negotiation.action.applied",
      payload: {
        action: {
          schemaVersion: 1, actionId: "action_12345678", threadId: thread.threadId,
          protocolId: thread.protocolId, protocolVersion: thread.protocolVersion, actorSeatId: "claude",
          kind: "challenge", subject: thread.subject, targetActionId: null,
          body: "The finding needs evidence.", rationale: "The artifact does not establish the claim.",
          evidenceRefs: [], position: "disagree", confidence: 0.8, expectedThreadVersion: 0,
          basedOnBoardSeq: 1, createdAt: at
        },
        previousThreadVersion: 0,
        nextThread: { ...thread, runId: run.runId, status: "under_review", version: 1, lastEventSeq: 2 }
      }
    });
    await store.appendEvent(run.runId, {
      type: "collaboration.work.queued",
      payload: { item: { ...workItem, runId: run.runId } }
    });
    await store.appendEvent(run.runId, {
      type: "collaboration.work.started",
      payload: {
        workItemId: workItem.workItemId,
        leaseId: "lease_12345678",
        workerId: "seat-worker-gpt",
        seatId: "gpt",
        attempt: 1,
        leaseExpiresAt: "2026-12-21T12:05:00.000Z",
        startedAt: at
      }
    });

    const snapshot = await board.readSnapshot({ runId: run.runId });
    assert.equal(snapshot.scopeId, scopeId);
    assert.equal(snapshot.cursor.seq, 4);
    assert.equal(snapshot.boardVersion, 4);
    assert.equal(snapshot.negotiationThreads.length, 1);
    assert.equal(snapshot.negotiationThreads[0]?.threadId, thread.threadId);
    assert.equal(snapshot.negotiationThreads[0]?.version, 1);
    assert.equal(snapshot.queuedWorkItems[0]?.status, "leased");
    assert.equal(snapshot.queuedWorkItems[0]?.attemptCount, 1);

    const replay = await board.readEvents({ runId: run.runId, afterSeq: 0, limit: 10 });
    assert.deepEqual(replay.events.map((event) => event.seq), [1, 2, 3, 4]);
    assert.equal(replay.hasMore, false);
    assert.equal(replay.cursor.seq, 4);

    const rebuilt = await new RunStoreBlackboardAdapter(store).readSnapshot({ runId: run.runId });
    assert.deepEqual(
      rebuilt.negotiationThreads.map((item) => [item.threadId, item.version, item.lastEventSeq]),
      snapshot.negotiationThreads.map((item) => [item.threadId, item.version, item.lastEventSeq])
    );
    assert.deepEqual(rebuilt.queuedWorkItems, snapshot.queuedWorkItems);
  });
});

test("Blackboard append validates collaboration payloads and preserves RunStore idempotency receipts", async () => {
  await withBlackboard(async (board, store) => {
    const run = store.createRun(request);
    const input = {
      runId: run.runId,
      idempotencyKey: "blackboard:scope-failure:1",
      expectedLastSeq: -1,
      event: {
        type: "collaboration.artifact.capture_failed" as const,
        payload: { scopeId, reason: "A bounded fixture event." }
      }
    };

    const first = await board.append(input);
    const duplicate = await board.append(input);
    assert.equal(first.duplicate, false);
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.event.eventId, first.event.eventId);
    assert.deepEqual(first.cursor, { runId: run.runId, seq: 0 });

    await assert.rejects(() => board.append({
      ...input,
      idempotencyKey: "blackboard:invalid:1",
      event: {
        type: "collaboration.artifact.capture_failed",
        payload: { scopeId, reason: "" }
      }
    }));
    await assert.rejects(() => board.append({
      ...input,
      idempotencyKey: "blackboard:stale:1",
      event: {
        type: "collaboration.artifact.capture_failed",
        payload: { scopeId, reason: "Stale expected head." }
      }
    }));
    assert.equal((await store.readEvents(run.runId, -1, 10))?.events.length, 1);
  });
});

test("Blackboard rejects future snapshot cursors and runs without a collaboration scope", async () => {
  await withBlackboard(async (board, store) => {
    const run = store.createRun(request);
    await store.appendEvent(run.runId, {
      type: "collaboration.artifact.capture_failed",
      payload: { scopeId, reason: "Scope exists." }
    });
    await assert.rejects(() => board.readSnapshot({ runId: run.runId, afterSeq: 1 }));
    const noScopeRun = store.createRun(request);
    await assert.rejects(() => board.readSnapshot({ runId: noScopeRun.runId }));
    await assert.rejects(() => board.readSnapshot({ runId: "00000000-0000-4000-8000-000000000000" }));
  });
});
