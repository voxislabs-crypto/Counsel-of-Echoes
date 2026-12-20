import assert from "node:assert/strict";
import testCase from "node:test";
import { seatPlanSchema, taskIntentSchema, type TaskIntent } from "./contracts.js";
import { resolveDeliberationMode, type ModePlan } from "./deliberationModes.js";
import {
  executeConversationalRoundTable,
  executeEngineeringCouncil,
  prepareConversationalRoundTableRound,
  prepareModeExecution,
  type ModeExecutionInput
} from "./executionAdapters.js";

function intent(kind: TaskIntent["kind"], outcome = "Evaluate the requested objective and return a useful result."): TaskIntent {
  return taskIntentSchema.parse({
    kind,
    requestedOutcome: outcome,
    complexity: "moderate",
    requiredCapabilities: ["reasoning"],
    deliberation: "required",
    clarificationRequired: false,
    externalActionRequested: false,
    authorization: { userExplicitlyRequested: true, scope: "deliberation only" },
    confidence: 0.98,
    rationale: "Explicit adapter test fixture."
  });
}

function executionInput(kind: TaskIntent["kind"], permissions = {}) : ModeExecutionInput {
  const taskIntent = intent(kind);
  const parentPermissions = {
    mayResearch: false,
    mayReadRepository: kind === "code_review" || kind === "engineering" || kind === "architecture",
    mayFormalVote: kind !== "conversation",
    ...permissions
  };
  const resolved = resolveDeliberationMode({
    intent: taskIntent,
    taskId: `adapter-${kind}`,
    taskProfileId: kind === "code_review" ? "code_review" : kind === "architecture" ? "creative_architecture" : kind === "factual_lookup" ? "research" : undefined,
    parentPermissions
  });
  assert.equal(resolved.status, "resolved");
  if (resolved.status !== "resolved") throw new Error("Expected a resolved mode.");
  const seatPlan = seatPlanSchema.parse({
    profileId: kind === "code_review" ? "code_review" : "general",
    assignments: [
      { seatId: "gpt", providerId: "openai", modelId: "gpt-test", rationale: "Test assignment." },
      { seatId: "claude", providerId: "anthropic", modelId: "claude-test", rationale: "Test assignment." },
      { seatId: "grok", providerId: "xai", modelId: "grok-test", rationale: "Test assignment." }
    ],
    source: "task_profile" as const,
    resolvedAt: "2026-12-17T00:00:00.000Z"
  });
  return {
    modePlan: resolved.plan,
    intent: taskIntent,
    seatPlan,
    contextPlan: {
      sources: [{ kind: "user_material", reference: "fixture:1", purpose: "Test context.", required: true, trust: "user_supplied", retrievedAt: null }],
      exclusions: ["No external access."],
      maxContextChars: 4000
    },
    question: "Evaluate this bounded adapter behavior and explain the result.",
    context: "Fixture context supplied by the user.",
    parentPermissions
  };
}

testCase("engineering adapter delegates to CouncilService with exactly three composed seat contexts", async () => {
  const prepared = prepareModeExecution(executionInput("code_review"));
  assert.equal(prepared.kind, "engineering_council");
  if (prepared.kind !== "engineering_council") throw new Error("Expected engineering adapter.");
  assert.equal(Object.keys(prepared.runRequest.seatContexts ?? {}).length, 3);
  assert.equal(prepared.runRequest.disableVoxisIntegration, true);
  assert.equal(prepared.runRequest.research, false);
  for (const seatId of ["gpt", "claude", "grok"] as const) {
    const context = prepared.runRequest.seatContexts?.[seatId] ?? "";
    assert.match(context, /PROPOSAL \/ INDEPENDENT STAGE/);
    assert.match(context, /CRITIQUE \/ CHALLENGE STAGE/);
    assert.match(context, /Fixture context supplied by the user/);
  }

  let received: unknown;
  const expected = { runId: "council-run", status: "completed" } as never;
  const result = await executeEngineeringCouncil(prepared, {
    async runAndWait(input) {
      received = input;
      return expected;
    }
  });
  assert.equal(received, prepared.runRequest);
  assert.equal(result, expected);
});

testCase("engineering adapter cannot elevate research beyond parent authorization", () => {
  const prepared = prepareModeExecution({
    ...executionInput("engineering", { mayReadRepository: true, mayFormalVote: true }),
    researchRequested: true
  });
  assert.equal(prepared.kind, "engineering_council");
  if (prepared.kind !== "engineering_council") throw new Error("Expected engineering adapter.");
  assert.equal(prepared.runRequest.research, false);
});

testCase("conversational adapter executes three seats sequentially without a council vote", async () => {
  const prepared = prepareModeExecution(executionInput("conversation"));
  assert.equal(prepared.kind, "conversational_round_table");
  if (prepared.kind !== "conversational_round_table") throw new Error("Expected round-table adapter.");
  assert.equal(prepared.formalVote, false);
  assert.equal(prepared.research, false);
  assert.equal(prepared.repositoryAccess, false);

  const order: string[] = [];
  const outputs = await executeConversationalRoundTable(prepared, async (seatId, input) => {
    order.push(seatId);
    assert.equal(input.previousTurns.length, order.length - 1);
    return `${seatId} contribution`;
  });
  assert.deepEqual(order, ["gpt", "claude", "grok"]);
  assert.deepEqual(outputs.map((turn) => turn.seatId), ["gpt", "claude", "grok"]);
  assert.equal(outputs.length, 3);

  const nextRound = prepareConversationalRoundTableRound(executionInput("conversation"), "explore", 2, outputs);
  assert.equal(nextRound.stage, "explore");
  assert.equal(nextRound.round, 2);
  assert.equal(nextRound.briefSet.stage, "explore");
  assert.equal(nextRound.previousTurns.length, 3);
});

testCase("conversational adapter rejects research requests and formal-vote plans", () => {
  const input = executionInput("conversation");
  assert.throws(() => prepareModeExecution({ ...input, researchRequested: true }), /cannot acquire research/);
  const invalidPlan: ModePlan = {
    ...input.modePlan,
    permissions: { ...input.modePlan.permissions, formalVote: true }
  };
  assert.throws(() => prepareModeExecution({ ...input, modePlan: invalidPlan }), /cannot execute with formal voting/);
});

testCase("unsupported modes fail closed rather than falling through to a generic council", () => {
  const input = executionInput("factual_lookup", { mayFormalVote: false });
  assert.throws(() => prepareModeExecution(input), /No W4.4 execution adapter is registered/);
});

testCase("round-table executor rejects a seat output beyond the mode budget", async () => {
  const prepared = prepareModeExecution(executionInput("conversation"));
  if (prepared.kind !== "conversational_round_table") throw new Error("Expected round-table adapter.");
  const limited = {
    ...prepared,
    modePlan: {
      ...prepared.modePlan,
      roundPolicy: { ...prepared.modePlan.roundPolicy, maxOutputCharsPerSeat: 100 }
    }
  };
  await assert.rejects(
    executeConversationalRoundTable(limited, async () => "x".repeat(101)),
    /exceeded the mode's per-seat output budget/
  );
});
