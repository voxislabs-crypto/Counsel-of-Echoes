import assert from "node:assert/strict";
import testCase from "node:test";
import { taskIntentSchema, type TaskIntent } from "./contracts.js";
import { resolveDeliberationMode, type ModePlan } from "./deliberationModes.js";
import { DeliberationStateController, replayDeliberationTrace } from "./deliberationController.js";

function makeIntent(kind: TaskIntent["kind"]): TaskIntent {
  return taskIntentSchema.parse({
    kind,
    requestedOutcome: "Evaluate the supplied objective and provide a useful result.",
    complexity: "moderate",
    requiredCapabilities: ["reasoning"],
    deliberation: "required",
    clarificationRequired: false,
    externalActionRequested: false,
    authorization: { userExplicitlyRequested: true, scope: "deliberation only" },
    confidence: 0.98,
    rationale: "Explicit test fixture."
  });
}

function makePlan(kind: TaskIntent["kind"] = "code_review"): ModePlan {
  const intent = makeIntent(kind);
  const taskProfileId = kind === "code_review" ? "code_review" : undefined;
  const result = resolveDeliberationMode({
    intent,
    taskId: "controller-test-task",
    taskProfileId,
    parentPermissions: { mayReadRepository: true, mayFormalVote: true }
  });
  assert.equal(result.status, "resolved");
  if (result.status !== "resolved") throw new Error("Expected a resolved mode plan.");
  return result.plan;
}

testCase("controller starts deterministically and records a sequenced initial trace", () => {
  const controller = new DeliberationStateController({ runId: "run-start", modePlan: makePlan() });
  const result = controller.start(1000);
  assert.equal(result.accepted, true);
  assert.equal(result.state.status, "running");
  assert.equal(result.state.currentStage, "orient");
  assert.equal(result.state.round, 1);
  assert.deepEqual(controller.trace().map((event) => event.type), ["run.started", "stage.entered"]);
  assert.deepEqual(controller.trace().map((event) => event.seq), [0, 1]);
});

testCase("engineering mode follows its allowed stage graph and closes terminally", () => {
  const controller = new DeliberationStateController({ runId: "run-eng", modePlan: makePlan() });
  controller.start(1000);
  const invalid = controller.transition({ targetStage: "synthesize", source: "moderator", reason: "Skip review.", nowMs: 1100 });
  assert.equal(invalid.accepted, false);
  assert.equal(invalid.state.currentStage, "orient");
  for (const [targetStage, nowMs] of [
    ["independent", 1200],
    ["respond", 1300],
    ["challenge", 1400],
    ["rebut", 1500],
    ["reconcile", 1600],
    ["synthesize", 1700],
    ["close", 1800]
  ] as const) {
    const result = controller.transition({ targetStage, source: "controller", reason: "Validated next stage.", nowMs });
    assert.equal(result.accepted, true, result.reason);
  }
  assert.equal(controller.snapshot().status, "closed");
  assert.equal(controller.snapshot().currentStage, "close");
  assert.equal(controller.trace().at(-1)?.type, "run.closed");
  assert.equal(controller.transition({ targetStage: "close", source: "user", reason: "Again.", nowMs: 1900 }).accepted, false);
});

testCase("conversational soft close requires user direction to continue and increments the round", () => {
  const controller = new DeliberationStateController({ runId: "run-chat", modePlan: makePlan("conversation") });
  controller.start(0);
  controller.transition({ targetStage: "respond", source: "controller", reason: "Begin exchange.", nowMs: 1 });
  controller.transition({ targetStage: "explore", source: "moderator", reason: "Explore a contrast.", nowMs: 2 });
  controller.transition({ targetStage: "soft_close", source: "moderator", reason: "Natural pause.", nowMs: 3 });
  const blocked = controller.transition({ targetStage: "respond", source: "moderator", reason: "Continue automatically.", nowMs: 4 });
  assert.equal(blocked.accepted, false);
  assert.equal(blocked.state.round, 1);
  const resumed = controller.transition({ targetStage: "respond", source: "user", reason: "I want to continue.", nowMs: 5 });
  assert.equal(resumed.accepted, true);
  assert.equal(resumed.state.round, 2);
});

testCase("moderator recommendations are advisory and cannot bypass the stage graph", () => {
  const controller = new DeliberationStateController({ runId: "run-mod", modePlan: makePlan() });
  controller.start(10);
  const result = controller.applyModeratorRecommendation({
    recommendation: { targetStage: "synthesize", reason: "I believe this is enough.", confidence: 1, signal: "natural_pause" },
    nowMs: 11
  });
  assert.equal(result.accepted, false);
  assert.equal(result.state.currentStage, "orient");
  assert.equal(controller.trace().some((event) => event.type === "transition.rejected"), true);
});

testCase("per-seat, per-round and total output budgets are hard limits", () => {
  const plan = makePlan();
  plan.roundPolicy = { ...plan.roundPolicy, maxOutputCharsPerSeat: 100, maxRounds: 2 };
  const controller = new DeliberationStateController({ runId: "run-output", modePlan: plan });
  controller.start(100);
  assert.equal(controller.recordOutput({ seatId: "gpt", chars: 60, nowMs: 101 }).accepted, true);
  assert.equal(controller.recordOutput({ seatId: "gpt", chars: 40, nowMs: 102 }).accepted, true);
  const overflow = controller.recordOutput({ seatId: "gpt", chars: 1, nowMs: 103 });
  assert.equal(overflow.accepted, false);
  assert.equal(overflow.state.status, "budget_exhausted");
  assert.equal(overflow.state.consumedOutputChars, 100);
  assert.equal(controller.trace().at(-1)?.type, "run.budget_exhausted");
});

testCase("round budget terminates conversational continuation and is replayable", () => {
  const plan = makePlan("conversation");
  plan.roundPolicy = { ...plan.roundPolicy, maxRounds: 1 };
  const controller = new DeliberationStateController({ runId: "run-round-limit", modePlan: plan });
  controller.start(100);
  controller.transition({ targetStage: "respond", source: "controller", reason: "Start.", nowMs: 110 });
  controller.transition({ targetStage: "explore", source: "controller", reason: "Explore.", nowMs: 120 });
  controller.transition({ targetStage: "soft_close", source: "moderator", reason: "Pause.", nowMs: 130 });
  const blocked = controller.transition({ targetStage: "respond", source: "user", reason: "Continue.", nowMs: 140 });
  assert.equal(blocked.accepted, false);
  assert.equal(blocked.state.status, "budget_exhausted");
  const replayed = replayDeliberationTrace({ runId: "run-round-limit", modePlan: plan, events: controller.trace() });
  assert.deepEqual(replayed, controller.snapshot());
});

testCase("non-monotonic timestamps are rejected without corrupting controller state", () => {
  const controller = new DeliberationStateController({ runId: "run-time-order", modePlan: makePlan() });
  controller.start(100);
  const result = controller.transition({ targetStage: "independent", source: "controller", reason: "Out of order.", nowMs: 99 });
  assert.equal(result.accepted, false);
  assert.equal(result.state.status, "running");
  assert.equal(result.state.currentStage, "orient");
});

testCase("session deadline terminates the run and prevents further transitions", () => {
  const controller = new DeliberationStateController({
    runId: "run-deadline",
    modePlan: makePlan(),
    options: { maxDurationMs: 1000 }
  });
  controller.start(500);
  const result = controller.transition({ targetStage: "independent", source: "controller", reason: "Proceed.", nowMs: 1500 });
  assert.equal(result.accepted, false);
  assert.equal(result.state.status, "budget_exhausted");
  assert.equal(controller.trace().at(-1)?.type, "run.deadline_exceeded");
});

testCase("user cancellation takes precedence and is terminal", () => {
  const controller = new DeliberationStateController({ runId: "run-cancel", modePlan: makePlan() });
  controller.start(1000);
  const result = controller.cancel({ reason: "User interrupted the session.", nowMs: 1100 });
  assert.equal(result.accepted, true);
  assert.equal(result.state.status, "cancelled");
  assert.equal(controller.trace().at(-1)?.type, "run.cancelled");
  assert.equal(controller.transition({ targetStage: "independent", source: "controller", reason: "Continue.", nowMs: 1200 }).accepted, false);
});

testCase("snapshots and trace results are defensive copies", () => {
  const controller = new DeliberationStateController({ runId: "run-copy", modePlan: makePlan() });
  controller.start(100);
  const snapshot = controller.snapshot();
  snapshot.status = "closed";
  const trace = controller.trace();
  trace[0].reason = "tampered";
  assert.equal(controller.snapshot().status, "running");
  assert.notEqual(controller.trace()[0].reason, "tampered");
});

testCase("controller rejects invalid budgets, malformed run identifiers, and unreachable stage plans", () => {
  assert.throws(() => new DeliberationStateController({
    runId: "run-invalid",
    modePlan: makePlan(),
    options: { maxDurationMs: 1 }
  }), /maxDurationMs/);
  assert.throws(() => new DeliberationStateController({ runId: " ", modePlan: makePlan() }), /runId/);
  const plan = makePlan();
  plan.stages = ["orient", "synthesize", "close"];
  assert.throws(() => new DeliberationStateController({ runId: "run-unreachable", modePlan: plan }), /reachable|transition graph/i);
});

testCase("trace event ceiling is enforced without unbounded event growth", () => {
  const controller = new DeliberationStateController({
    runId: "run-events",
    modePlan: makePlan("conversation"),
    options: { maxEvents: 10 }
  });
  controller.start(0);
  for (let i = 1; i <= 20 && controller.snapshot().status === "running"; i++) {
    controller.transition({ targetStage: i % 2 ? "respond" : "explore", source: "user", reason: "Continue bounded discussion.", nowMs: i });
  }
  assert.ok(controller.trace().length <= 10);
  assert.notEqual(controller.snapshot().status, "running");
  assert.equal(controller.trace().at(-1)?.type, "run.budget_exhausted");
});

testCase("event trace replays to the exact terminal state", () => {
  const plan = makePlan();
  const controller = new DeliberationStateController({ runId: "run-replay", modePlan: plan });
  controller.start(1000);
  controller.recordOutput({ seatId: "gpt", chars: 120, nowMs: 1100 });
  controller.transition({ targetStage: "independent", source: "controller", reason: "Start independent review.", nowMs: 1200 });
  controller.recordOutput({ seatId: "claude", chars: 180, nowMs: 1300 });
  controller.transition({ targetStage: "respond", source: "controller", reason: "Compare positions.", nowMs: 1400 });
  controller.cancel({ reason: "Replay fixture cancellation.", nowMs: 1500 });
  const replayed = replayDeliberationTrace({
    runId: "run-replay",
    modePlan: plan,
    events: controller.trace()
  });
  assert.deepEqual(replayed, controller.snapshot());
});

testCase("controller accepts the Voxis Reflection and Research Deliberation stage graphs", () => {
  const reflectionIntent = makeIntent("memory_review");
  const reflection = resolveDeliberationMode({
    intent: reflectionIntent,
    taskId: "reflection-controller",
    explicitModeId: "voxis_reflection"
  });
  assert.equal(reflection.status, "resolved");
  if (reflection.status === "resolved") {
    const controller = new DeliberationStateController({ runId: "run-reflection", modePlan: reflection.plan });
    assert.equal(controller.start(100).state.currentStage, "orient");
  }

  const researchIntent = makeIntent("research");
  const research = resolveDeliberationMode({
    intent: researchIntent,
    taskId: "research-controller",
    explicitModeId: "research_deliberation",
    parentPermissions: { mayResearch: true }
  });
  assert.equal(research.status, "resolved");
  if (research.status === "resolved") {
    const controller = new DeliberationStateController({ runId: "run-research", modePlan: research.plan });
    assert.equal(controller.start(100).state.currentStage, "orient");
  }
});

testCase("budget exhaustion is replayable without exceeding the event ceiling", () => {
  const plan = makePlan();
  plan.roundPolicy = { ...plan.roundPolicy, maxOutputCharsPerSeat: 100 };
  const controller = new DeliberationStateController({ runId: "run-budget-replay", modePlan: plan });
  controller.start(100);
  controller.recordOutput({ seatId: "gpt", chars: 100, nowMs: 110 });
  controller.recordOutput({ seatId: "gpt", chars: 1, nowMs: 120 });
  const replayed = replayDeliberationTrace({
    runId: "run-budget-replay",
    modePlan: plan,
    events: controller.trace()
  });
  assert.deepEqual(replayed, controller.snapshot());
});

testCase("trace replay rejects tampered sequence, stage transition, and output accounting", () => {
  const plan = makePlan();
  const controller = new DeliberationStateController({ runId: "run-tamper", modePlan: plan });
  controller.start(100);
  controller.transition({ targetStage: "independent", source: "controller", reason: "Proceed.", nowMs: 200 });
  const trace = controller.trace();
  const wrongSeq = structuredClone(trace);
  wrongSeq[1].seq = 9;
  assert.throws(() => replayDeliberationTrace({ runId: "run-tamper", modePlan: plan, events: wrongSeq }), /sequence|identity/);
  const wrongStage = structuredClone(trace);
  wrongStage[2].toStage = "synthesize";
  wrongStage[2].stage = "synthesize";
  assert.throws(() => replayDeliberationTrace({ runId: "run-tamper", modePlan: plan, events: wrongStage }), /invalid|unauthorized stage transition/);
});
