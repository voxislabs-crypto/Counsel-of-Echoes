import assert from "node:assert/strict";
import test from "node:test";
import { validateJudgeDecisionEvidence } from "./evidence.js";
import { parseJudgeDecision, type JudgeDecision } from "./judgeDecision.js";
import type { ProviderCallTelemetry, Turn } from "./types.js";
import { councilEventSchema, councilEventTypeSchema } from "../core/schemas.js";

test("workflow and branch recommendations require independent confirmation", () => {
  assert.equal(parseJudgeDecision({
    action: "request_workflow",
    reason: "The discussion requires implementation planning.",
    confidence: 0.9,
    workflow: "engineering",
    workflowObjective: "Prepare a bounded engineering handoff.",
    requiresUserConfirmation: false
  }), null);
  assert.equal(parseJudgeDecision({
    action: "redirect_branch",
    reason: "A new line of inquiry emerged.",
    confidence: 0.8,
    branchObjective: "Investigate the newly introduced evidence.",
    requiresUserConfirmation: true
  })?.action, "redirect_branch");
});

test("Judge decisions reject unknown workflows and malformed control actions", () => {
  assert.equal(parseJudgeDecision({
    action: "request_workflow",
    reason: "Unknown workflow.",
    confidence: 0.7,
    workflow: "shell_access",
    workflowObjective: "Run arbitrary commands.",
    requiresUserConfirmation: true
  }), null);
  assert.equal(parseJudgeDecision({
    action: "continue_deliberation",
    reason: "Continue.",
    confidence: 0.6,
    targetSeat: "model_z"
  }), null);
});

test("Judge control decisions have a canonical RunStore event type", () => {
  assert.equal(councilEventTypeSchema.safeParse("council.loop.judge.decision").success, true);
});


test("Judge decisions persist as strictly typed collaboration events", () => {
  const event = {
    eventId: "event_judge_12345678", runId: "run_judge_12345678", seq: 4,
    ts: "2026-12-28T12:00:00.000Z", type: "collaboration.council.judge.decision.recorded",
    payload: {
      schemaVersion: 1,
      decision: { action: "continue_deliberation", reason: "Evidence review remains incomplete.", confidence: 0.8, targetSeat: "model_a", branchObjective: null, workflow: null, workflowObjective: null, requiresUserConfirmation: true },
      source: "deliberation_observer", recordedAt: "2026-12-28T12:00:00.000Z"
    }
  };
  assert.equal(councilEventSchema.parse(event).type, event.type);
  assert.throws(() => councilEventSchema.parse({ ...event, payload: { ...event.payload, source: "unknown" } }));
  assert.throws(() => councilEventSchema.parse({ ...event, payload: { ...event.payload, decision: { action: "execute_shell", reason: "No.", confidence: 1 } } }));
});

test("Judge evidence defaults when omitted and accepts cited real turns and calls", () => {
  const defaulted = parseJudgeDecision({ action: "conclude", reason: "Done.", confidence: 0.9 });
  assert.deepEqual(defaulted?.evidence, { turnIds: [], providerCallIds: [], hostFactsUsed: false });

  const decision = decisionWithEvidence(["t1"], ["call-1"]);
  assert.equal(validateJudgeDecisionEvidence(decision, {
    transcript: [turn("t1")],
    providerCalls: [providerCall("call-1", "completed")],
    hostBoundary: null
  }), true);
});

test("Judge evidence rejects turn and provider call IDs missing from host records", () => {
  const base = {
    transcript: [turn("t1")],
    providerCalls: [providerCall("call-1", "completed")],
    hostBoundary: null
  };
  assert.equal(validateJudgeDecisionEvidence(decisionWithEvidence(["t999"], ["call-1"]), base), false);
  assert.equal(validateJudgeDecisionEvidence(decisionWithEvidence(["t1"], ["missing-call"]), base), false);
});

test("Judge failure and unverified claims require matching host evidence", () => {
  const base = {
    transcript: [turn("t1", "extend")],
    providerCalls: [providerCall("call-1", "completed")],
    hostBoundary: null
  };
  const failureWithoutRecord = parseJudgeDecision({
    action: "continue_deliberation",
    reason: "The Architect provider timed out.",
    confidence: 0.8,
    evidence: { turnIds: ["t1"], providerCallIds: ["call-1"], hostFactsUsed: false }
  })!;
  assert.equal(validateJudgeDecisionEvidence(failureWithoutRecord, base), false);

  const failureWithRecord = parseJudgeDecision({
    action: "continue_deliberation",
    reason: "The Architect provider failed before completing a turn.",
    confidence: 0.8,
    evidence: { turnIds: [], providerCallIds: ["call-failed"], hostFactsUsed: false }
  })!;
  assert.equal(validateJudgeDecisionEvidence(failureWithRecord, {
    ...base,
    providerCalls: [providerCall("call-failed", "failed")]
  }), true);

  const unverified = parseJudgeDecision({
    action: "continue_deliberation",
    reason: "Seat-turn completion is unverified.",
    confidence: 0.7
  })!;
  assert.equal(validateJudgeDecisionEvidence(unverified, base), false);
});

test("host boundary facts must be acknowledged by the Judge decision evidence", () => {
  const context = {
    transcript: [turn("t1", "extend")],
    providerCalls: [],
    hostBoundary: { maxNonOpeningSeatTurns: 1, concludeNow: false, source: "stop after 1" }
  };
  assert.equal(validateJudgeDecisionEvidence(decisionWithEvidence([], [], false), context), false);
  assert.equal(validateJudgeDecisionEvidence(decisionWithEvidence([], [], true), context), true);
});

function decisionWithEvidence(turnIds: string[], providerCallIds: string[], hostFactsUsed = false): JudgeDecision {
  return parseJudgeDecision({
    action: "continue_deliberation",
    reason: "Host evidence supports continuing.",
    confidence: 0.8,
    evidence: { turnIds, providerCallIds, hostFactsUsed }
  })!;
}

function turn(id: string, move: Turn["move"] = "opening"): Turn {
  return {
    id,
    seat: "model_a",
    text: "Recorded turn.",
    stance: "hold",
    confidence: 60,
    move,
    replyTo: "question"
  };
}

function providerCall(callId: string, status: ProviderCallTelemetry["status"]): ProviderCallTelemetry {
  return {
    callId,
    seatId: "architect",
    providerId: "openrouter",
    modelId: "test-model",
    status,
    attempt: 1,
    durationMs: status === "started" ? null : 12,
    outputChars: status === "completed" ? 24 : null,
    errorName: status === "failed" || status === "interrupted" ? "Error" : null,
    errorCode: status === "failed" ? "ETIMEDOUT" : null
  };
}
