import assert from "node:assert/strict";
import test from "node:test";
import { parseJudgeDecision } from "./judgeDecision.js";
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
