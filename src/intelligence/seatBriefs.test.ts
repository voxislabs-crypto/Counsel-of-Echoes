import assert from "node:assert/strict";
import testCase from "node:test";
import { taskIntentSchema, seatPlanSchema, contextPlanSchema } from "./contracts.js";
import { resolveDeliberationMode } from "./deliberationModes.js";
import { composeSeatBriefs, serializeSeatBriefSnapshot } from "./seatBriefs.js";

const taskIntent = taskIntentSchema.parse({
  kind: "code_review",
  requestedOutcome: "Review the patch for correctness and regressions.",
  complexity: "complex",
  requiredCapabilities: ["reasoning", "code_reasoning"],
  deliberation: "required",
  clarificationRequired: false,
  externalActionRequested: false,
  authorization: { userExplicitlyRequested: true, scope: "read-only review" },
  confidence: 0.98,
  rationale: "User explicitly requested a code review."
});

const seatPlan = seatPlanSchema.parse({
  profileId: "code_review",
  assignments: [
    { seatId: "gpt", providerId: "openai", modelId: "gpt-test", rationale: "test" },
    { seatId: "claude", providerId: "anthropic", modelId: "claude-test", rationale: "test" },
    { seatId: "grok", providerId: "xai", modelId: "grok-test", rationale: "test" }
  ],
  source: "task_profile",
  resolvedAt: "2026-12-17T00:00:00.000Z"
});

const contextPlan = contextPlanSchema.parse({
  sources: [{ kind: "repository", reference: "src/example.ts", purpose: "Review target", required: true, trust: "first_party", retrievedAt: null }],
  exclusions: ["Do not modify files."],
  maxContextChars: 8000
});

function composition() {
  const resolution = resolveDeliberationMode({
    intent: taskIntent,
    taskId: "code-review-123",
    taskProfileId: "code_review",
    parentPermissions: { mayReadRepository: true, mayFormalVote: true }
  });
  assert.equal(resolution.status, "resolved");
  if (resolution.status !== "resolved") throw new Error("Expected resolved mode.");
  return composeSeatBriefs({
    modePlan: resolution.plan,
    intent: taskIntent,
    seatPlan,
    contextPlan,
    stage: "challenge",
    round: 2,
    parentPermissions: { mayReadRepository: true, mayFormalVote: true }
  });
}

testCase("composer emits exactly one bounded brief for each stable seat", () => {
  const result = composition();
  assert.deepEqual(result.briefSet.briefs.map((brief) => brief.seatId), ["gpt", "claude", "grok"]);
  assert.deepEqual(result.briefSet.briefs.map((brief) => brief.permanentIdentityRef), ["gpt", "claude", "grok"]);
  assert.equal(result.briefSet.briefs[0].functionalTitle, "Behavior Tracer");
  assert.equal(result.briefSet.briefs[1].functionalTitle, "Contract Analyst");
  assert.equal(result.briefSet.briefs[2].functionalTitle, "Adversarial Tester");
  assert.ok(result.briefSet.briefs.every((brief) => brief.authorization.mayReadRepository));
  assert.ok(result.briefSet.briefs.every((brief) => !brief.authorization.mayInvokeForge && !brief.authorization.mayMutateVoxis));
  assert.ok(result.briefSet.briefs.every((brief) => brief.mandate.includes("Trace") || brief.mandate.includes("Inspect") || brief.mandate.includes("Try to break")));
});

testCase("composer preserves provider/model bindings in the immutable input snapshot", () => {
  const result = composition();
  assert.deepEqual(result.snapshot.seatPlan.assignments.map((item) => item.modelId), ["gpt-test", "claude-test", "grok-test"]);
  assert.equal(result.snapshot.seatPlan.assignments.length, 3);
});

testCase("snapshot serialization is deterministic for identical inputs", () => {
  const first = serializeSeatBriefSnapshot(composition());
  const second = serializeSeatBriefSnapshot(composition());
  assert.equal(first, second);
});

testCase("composer rejects stage mismatch, round budget overflow, and mismatched task intent", () => {
  const result = composition();
  assert.throws(() => composeSeatBriefs({
    modePlan: result.snapshot.modePlan,
    intent: taskIntent,
    seatPlan,
    contextPlan,
    stage: "soft_close",
    round: 2
  }), /stage is not available/);
  assert.throws(() => composeSeatBriefs({
    modePlan: result.snapshot.modePlan,
    intent: taskIntent,
    seatPlan,
    contextPlan,
    stage: "challenge",
    round: 99
  }), /round exceeds/);
  assert.throws(() => composeSeatBriefs({
    modePlan: result.snapshot.modePlan,
    intent: taskIntentSchema.parse({ ...taskIntent, kind: "engineering" }),
    seatPlan,
    contextPlan,
    stage: "challenge",
    round: 2
  }), /task kind does not match/);
});

testCase("conversational brief prohibits formal verdicts and privileged capabilities", () => {
  const intent = taskIntentSchema.parse({
    ...taskIntent,
    kind: "conversation",
    requestedOutcome: "Discuss the best approach casually."
  });
  const resolution = resolveDeliberationMode({ intent, taskId: "chat-brief-1" });
  assert.equal(resolution.status, "resolved");
  if (resolution.status !== "resolved") return;
  const result = composeSeatBriefs({
    modePlan: resolution.plan,
    intent,
    seatPlan: seatPlanSchema.parse({ ...seatPlan, profileId: "general" }),
    contextPlan: contextPlanSchema.parse({ sources: [], exclusions: [], maxContextChars: 3000 }),
    stage: "respond",
    round: 1
  });
  assert.ok(result.briefSet.briefs.every((brief) => brief.prohibitedActions.some((item) => item.includes("formal vote"))));
  assert.ok(result.briefSet.briefs.every((brief) => !brief.authorization.mayResearch && !brief.authorization.mayReadRepository));
});

testCase("composer rejects forged permission escalation beyond mode policy and parent authorization", () => {
  const intent = taskIntentSchema.parse({
    ...taskIntent,
    kind: "conversation",
    requestedOutcome: "Discuss the topic."
  });
  const resolution = resolveDeliberationMode({ intent, taskId: "chat-escalation-1" });
  assert.equal(resolution.status, "resolved");
  if (resolution.status !== "resolved") return;
  const escalated = structuredClone(resolution.plan);
  escalated.permissions.mayResearch = true;
  assert.throws(() => composeSeatBriefs({
    modePlan: escalated,
    intent,
    seatPlan: seatPlanSchema.parse({ ...seatPlan, profileId: "general" }),
    contextPlan: contextPlanSchema.parse({ sources: [], exclusions: [], maxContextChars: 3000 }),
    stage: "respond",
    round: 1
  }), /Research permission exceeds/);
});
