import assert from "node:assert/strict";
import testCase from "node:test";
import { resolveDeliberationMode } from "./deliberationModes.js";
import { taskIntentSchema, seatPlanSchema } from "./contracts.js";
import {
  RoundTableSessionManager,
  type RoundTableSessionSnapshot
} from "./roundTableSession.js";
import type { RoundTableSeatExecutor } from "./executionAdapters.js";

function fixture() {
  const intent = taskIntentSchema.parse({
    kind: "conversation",
    requestedOutcome: "Discuss the supplied objective and explore useful perspectives.",
    complexity: "moderate",
    requiredCapabilities: ["reasoning"],
    deliberation: "required",
    clarificationRequired: false,
    externalActionRequested: false,
    authorization: { userExplicitlyRequested: true, scope: "conversational discussion only" },
    confidence: 0.99,
    rationale: "Explicit round-table test."
  });
  const resolved = resolveDeliberationMode({
    intent,
    taskId: "round-table-session-test",
    parentPermissions: {
      mayResearch: false,
      mayReadRepository: false,
      mayFormalVote: false
    }
  });
  assert.equal(resolved.status, "resolved");
  if (resolved.status !== "resolved") throw new Error("Expected resolved round-table mode.");
  const seatPlan = seatPlanSchema.parse({
    profileId: "general",
    assignments: [
      { seatId: "gpt", providerId: "openai", modelId: "gpt-test", rationale: "Fixture." },
      { seatId: "claude", providerId: "anthropic", modelId: "claude-test", rationale: "Fixture." },
      { seatId: "grok", providerId: "xai", modelId: "grok-test", rationale: "Fixture." }
    ],
    source: "task_profile",
    resolvedAt: "2026-12-17T00:00:00.000Z"
  });
  return {
    modePlan: resolved.plan,
    intent,
    seatPlan,
    contextPlan: {
      sources: [],
      exclusions: ["No external research or repository access."],
      maxContextChars: 4000
    },
    question: "Discuss this bounded question and provide independent perspectives.",
    context: "Only this user-supplied context is in scope.",
    parentPermissions: { mayResearch: false, mayReadRepository: false, mayFormalVote: false }
  };
}

function clock(startAt = 1000) {
  let value = startAt;
  return () => ++value;
}

const successfulExecutor: RoundTableSeatExecutor = async (seatId, input) =>
  `${seatId} perspective for ${input.brief.stage}.`;

testCase("session starts, records a full round, and pauses for user direction", async () => {
  const saves: RoundTableSessionSnapshot[] = [];
  const session = RoundTableSessionManager.create({
    sessionId: "session-start-test",
    execution: fixture(),
    executor: successfulExecutor,
    options: { now: clock(), persistence: { async save(snapshot) { saves.push(snapshot); } } }
  });
  const snapshot = await session.start();
  const status = session.status();
  assert.equal(status.controller.status, "running");
  assert.equal(status.controller.currentStage, "soft_close");
  assert.equal(status.awaitingUserDirection, true);
  assert.deepEqual(status.turns.map((turn) => turn.seatId), ["gpt", "claude", "grok"]);
  assert.ok(saves.length >= 5);
  assert.equal(snapshot.controllerTrace.filter((event: any) => event.type === "output.recorded").length, 3);
});

testCase("user continuation creates a new round, uses explore stage, and closes explicitly", async () => {
  const session = RoundTableSessionManager.create({
    sessionId: "session-continuation-test",
    execution: fixture(),
    executor: successfulExecutor,
    options: { now: clock() }
  });
  await session.start();
  const second = await session.continueByUser("explore");
  assert.equal(second.turns.length, 6);
  assert.ok(second.turns.every((turn, index) => turn.round === (index < 3 ? 1 : 2)));
  assert.ok(second.turns.slice(3).every((turn) => turn.stage === "explore"));
  const closed = await session.close("The user is satisfied with the discussion.");
  assert.equal(session.status().controller.status, "closed");
  assert.equal(session.status().controller.currentStage, "close");
  assert.equal(closed.turns.length, 6);
});

testCase("session cannot continue without user direction at soft-close", async () => {
  const session = RoundTableSessionManager.create({
    sessionId: "session-gating-test",
    execution: fixture(),
    executor: successfulExecutor,
    options: { now: clock() }
  });
  await assert.rejects(session.continueByUser("explore"), /only accepted while the session is paused/);
  await session.start();
  assert.equal(session.status().awaitingUserDirection, true);
});

testCase("seat failure preserves completed contributions and terminates as failed", async () => {
  const executor: RoundTableSeatExecutor = async (seatId) => {
    if (seatId === "claude") throw new Error("Provider unavailable.");
    return "GPT contribution retained.";
  };
  const session = RoundTableSessionManager.create({
    sessionId: "session-failure-test",
    execution: fixture(),
    executor,
    options: { now: clock() }
  });
  const snapshot = await session.start();
  assert.equal(snapshot.turns.length, 1);
  assert.equal(snapshot.turns[0]?.seatId, "gpt");
  assert.equal(session.status().controller.status, "failed");
  assert.match(session.status().controller.terminalReason ?? "", /Provider unavailable/);
});

testCase("restored session replays controller trace and continues without losing transcript", async () => {
  const original = RoundTableSessionManager.create({
    sessionId: "session-restore-test",
    execution: fixture(),
    executor: successfulExecutor,
    options: { now: clock() }
  });
  await original.start();
  const saved = original.snapshot();
  const restored = RoundTableSessionManager.restore({
    snapshot: saved,
    executor: successfulExecutor,
    options: { now: clock(saved.updatedAtMs + 100) }
  });
  assert.equal(restored.status().awaitingUserDirection, true);
  assert.deepEqual(restored.status().turns, original.status().turns);
  await restored.continueByUser("explore");
  assert.equal(restored.status().turns.length, 6);
  assert.equal(restored.status().controller.round, 2);
});

testCase("restore rejects transcript tampering and trace tampering", async () => {
  const original = RoundTableSessionManager.create({
    sessionId: "session-tamper-test",
    execution: fixture(),
    executor: successfulExecutor,
    options: { now: clock() }
  });
  await original.start();
  const saved = original.snapshot();
  const changedTurn = structuredClone(saved);
  changedTurn.turns[0]!.content = "tampered content with a different length";
  assert.throws(() => RoundTableSessionManager.restore({
    snapshot: changedTurn,
    executor: successfulExecutor
  }), /transcript|accounting/i);

  const changedTrace = structuredClone(saved);
  (changedTrace.controllerTrace[0] as any).eventId = "forged-event";
  assert.throws(() => RoundTableSessionManager.restore({
    snapshot: changedTrace,
    executor: successfulExecutor
  }), /sequence|identity/i);
});

testCase("cancel requested immediately after start is not lost before the first provider call", async () => {
  let calls = 0;
  const session = RoundTableSessionManager.create({
    sessionId: "session-early-cancel-test",
    execution: fixture(),
    executor: async () => { calls++; return "Should not execute."; },
    options: { now: clock() }
  });
  const starting = session.start();
  await session.cancel();
  const snapshot = await starting;
  assert.equal(session.status().controller.status, "cancelled");
  assert.equal(snapshot.turns.length, 0);
  assert.equal(calls, 0);
});

testCase("cancel aborts an active seat call and leaves a replayable cancelled session", async () => {
  let signalReady!: (signal: AbortSignal) => void;
  const started = new Promise<AbortSignal>((resolve) => { signalReady = resolve; });
  const executor: RoundTableSeatExecutor = async (seatId, input) => {
    if (seatId === "gpt") return "First contribution retained.";
    signalReady(input.signal!);
    return new Promise<string>((_resolve, reject) => {
      input.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  };
  const session = RoundTableSessionManager.create({
    sessionId: "session-cancel-test",
    execution: fixture(),
    executor,
    options: { now: clock() }
  });
  const starting = session.start();
  const signal = await started;
  assert.equal(signal.aborted, false);
  await session.cancel();
  const snapshot = await starting;
  assert.equal(signal.aborted, true);
  assert.equal(session.status().controller.status, "cancelled");
  assert.equal(snapshot.turns.length, 1);
  assert.equal(snapshot.turns[0]?.seatId, "gpt");
  const restored = RoundTableSessionManager.restore({
    snapshot,
    executor: successfulExecutor,
    options: { now: clock() }
  });
  assert.equal(restored.status().controller.status, "cancelled");
});
