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


test("Blackboard exposes a session timeline and folds the latest lifecycle state", async () => {
  await withBlackboard(async (board, store) => {
    const sessionId = "22345678-1234-4234-8234-123456789abc";
    const base = {
      sessionId,
      occurredAt: at,
      payload: {
        schemaVersion: 1 as const,
        personalityId: 25,
        createdAt: at,
        lastActivityAt: at,
        absoluteExpiresAt: "2026-12-22T12:00:00.000Z",
        expiredAt: null,
        expiryReason: null
      }
    };
    await store.appendSessionEvent({ ...base, type: "conversation.session.created" });
    await store.appendSessionEvent({
      ...base,
      type: "conversation.session.activity",
      occurredAt: "2026-12-21T12:10:00.000Z",
      payload: { ...base.payload, lastActivityAt: "2026-12-21T12:10:00.000Z" }
    });
    await store.appendSessionEvent({
      ...base,
      type: "conversation.session.expired",
      occurredAt: "2026-12-21T12:30:00.000Z",
      payload: { ...base.payload, lastActivityAt: "2026-12-21T12:10:00.000Z", expiredAt: "2026-12-21T12:30:00.000Z", expiryReason: "idle_timeout" }
    });
    const snapshot = await board.readSessionSnapshot({ sessionId });
    assert.equal(snapshot.status, "expired");
    assert.equal(snapshot.personalityId, 25);
    assert.equal(snapshot.expiryReason, "idle_timeout");
    assert.equal(snapshot.lastActivityAt, "2026-12-21T12:10:00.000Z");
    const timeline = await board.readSessionTimeline({ sessionId, afterSeq: 0 });
    assert.equal(timeline.events.length, 2);
    assert.deepEqual(timeline.events.map((event) => event.seq), [1, 2]);
  });
});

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

test("Council provider assignment events require one unique binding for each permanent seat and stay private in replay", async () => {
  await withBlackboard(async (board, store) => {
    const run = store.createRun(request);
    const assignments = [
      { seatId: "architect", providerId: "openrouter", modelId: "gpt-test" },
      { seatId: "contrarian", providerId: "openrouter", modelId: "claude-test" },
      { seatId: "catalyst", providerId: "openrouter", modelId: "grok-test" },
      { seatId: "judge", providerId: "openrouter", modelId: "judge-test" }
    ];
    await store.appendEvent(run.runId, {
      type: "collaboration.council.provider.assignments.recorded",
      payload: { schemaVersion: 1, assignments, recordedAt: at }
    });
    await assert.rejects(() => store.appendEvent(run.runId, {
      type: "collaboration.council.provider.assignments.recorded",
      payload: {
        schemaVersion: 1,
        assignments: [...assignments.slice(0, 3), { ...assignments[3]!, seatId: "architect" }],
        recordedAt: at
      }
    }));
    const selectedBid = { seat: "model_a", move: "challenge", replyTo: "t2", urgency: 8, why: "Test the unsupported assumption." };
    await store.appendEvent(run.runId, {
      type: "collaboration.council.orchestration.bids.recorded",
      payload: {
        schemaVersion: 1,
        batchId: run.runId + ":bids:1",
        bids: [selectedBid],
        logIndexes: [0],
        recordedAt: at
      }
    });
    await store.appendEvent(run.runId, {
      type: "collaboration.council.orchestration.selection.recorded",
      payload: {
        schemaVersion: 1,
        logIndex: 1,
        bid: selectedBid,
        reason: "Highest value challenge.",
        protocolAssigned: false,
        recordedAt: at
      }
    });
    await assert.rejects(() => store.appendEvent(run.runId, {
      type: "collaboration.council.orchestration.bids.recorded",
      payload: {
        schemaVersion: 1,
        batchId: run.runId + ":invalid",
        bids: [selectedBid],
        logIndexes: [],
        recordedAt: at
      }
    }));
    const publicPage = await board.readEvents({ runId: run.runId, afterSeq: -1, limit: 20 });
    assert.deepEqual(publicPage.events, []);
    assert.equal(publicPage.cursor.seq, 2);
  });
});

test("conversational workspace deterministically projects canonical public turns", async () => {
  await withBlackboard(async (board, store) => {
    const run = store.createRun(request);
    for (const [turnId, actorId] of [["t1", "gpt"], ["t2", "claude"], ["t3", "grok"]] as const) {
      await board.append({
        runId: run.runId,
        idempotencyKey: `turn:${turnId}`,
        event: {
          type: "collaboration.conversation.turn.recorded",
          payload: {
            schemaVersion: 1,
            turnId,
            actorId,
            text: `${actorId} opening contribution.`,
            stance: "Proceed with evidence.",
            confidence: 72,
            move: "opening",
            replyTo: "question",
            urgency: 7,
            references: ["question"]
          }
        }
      });
    }
    await board.appendDialogue({
      runId: run.runId,
      dialogue: { dialogueId: "a1", actorId: "user", text: "Consider this additional evidence.", afterTurnId: "t3" }
    });
    await board.appendDialogue({
      runId: run.runId,
      dialogue: { dialogueId: "a2", actorId: "judge", text: "I will carry that into the debate.", afterTurnId: "t3" }
    });
    const workspace = await board.readConversationalWorkspace({ runId: run.runId });
    assert.equal(workspace.objective, request.question);
    assert.equal(workspace.turns.length, 3);
    assert.deepEqual(workspace.turns.map((turn) => turn.actorId), ["gpt", "claude", "grok"]);
    assert.deepEqual(workspace.turns.map((turn) => turn.seq), [0, 1, 2]);
    assert.deepEqual(workspace.dialogue.map((line) => [line.actorId, line.dialogueId]), [["user", "a1"], ["judge", "a2"]]);
    assert.equal(workspace.cursor.seq, 4);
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


test("private seat notes and Judge audit records stay out of public event replay", async () => {
  await withBlackboard(async (board, store) => {
    const run = store.createRun(request);
    const now = new Date().toISOString();
    await board.appendSeatPrivateNote({
      runId: run.runId,
      note: {
        noteId: "seat_note_12345678",
        scopeId,
        seatId: "gpt",
        kind: "scratch",
        body: "Private structured working note.",
        draft: null,
        createdAt: now
      }
    });
    await board.appendJudgePrivateNote({
      runId: run.runId,
      note: {
        noteId: "judge_note_12345678",
        scopeId,
        kind: "observation",
        body: "Judge-only supervisory observation.",
        createdAt: now
      }
    });
    await board.appendJudgeDecision({
      runId: run.runId,
      record: {
        decision: {
          action: "continue_deliberation",
          reason: "The evidence review is incomplete.",
          confidence: 0.8,
          targetSeat: "model_a",
          branchObjective: null,
          workflow: null,
          workflowObjective: null,
          requiresUserConfirmation: true,
          evidence: { turnIds: [], providerCallIds: [], hostFactsUsed: false }
        },
        source: "deliberation_observer",
        recordedAt: now
      }
    });

    const ownNotes = await board.readSeatPrivateNotes({
      runId: run.runId,
      seatId: "gpt",
      requesterSeatId: "gpt"
    });
    assert.equal(ownNotes.length, 1);
    assert.equal(ownNotes[0]?.body, "Private structured working note.");
    await assert.rejects(() => board.readSeatPrivateNotes({
      runId: run.runId,
      seatId: "gpt",
      requesterSeatId: "claude"
    }), /only its own private notes/);

    assert.equal((await board.readJudgePrivateNotes({ runId: run.runId, access: "judge_audit" })).length, 1);
    assert.equal((await board.readJudgeDecisions({ runId: run.runId, access: "judge_audit" })).length, 1);

    const publicPage = await board.readEvents({ runId: run.runId, afterSeq: -1, limit: 50 });
    assert.deepEqual(publicPage.events, []);
    assert.equal(publicPage.cursor.seq, 2);
  });
});
