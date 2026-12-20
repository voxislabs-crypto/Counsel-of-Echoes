import assert from "node:assert/strict";
import testCase from "node:test";
import { taskIntentSchema } from "./contracts.js";
import {
  DeliberationModeRegistry,
  deliberationModeProfileSchema,
  resolveDeliberationMode
} from "./deliberationModes.js";

function intent(kind: "conversation" | "research" | "architecture" | "code_review" | "engineering" | "memory_review", overrides: Record<string, unknown> = {}) {
  return taskIntentSchema.parse({
    kind,
    requestedOutcome: "Evaluate the requested task.",
    complexity: "moderate",
    requiredCapabilities: ["reasoning"],
    deliberation: "required",
    clarificationRequired: false,
    externalActionRequested: false,
    authorization: { userExplicitlyRequested: true, scope: "analysis only" },
    confidence: 0.95,
    rationale: "Explicit test fixture.",
    ...overrides
  });
}

testCase("registry exposes four versioned modes and defensive copies", () => {
  const registry = new DeliberationModeRegistry();
  assert.equal(registry.list().length, 4);
  const profile = registry.get("conversational_round_table")!;
  profile.stages.push("challenge");
  assert.equal(registry.get("conversational_round_table")!.stages.includes("challenge"), false);
});

testCase("registry rejects duplicate, incomplete, and invalid profiles", () => {
  const registry = new DeliberationModeRegistry();
  const profile = registry.get("conversational_round_table")!;
  assert.throws(() => new DeliberationModeRegistry([...registry.list(), profile]), /Duplicate/);
  assert.throws(() => deliberationModeProfileSchema.parse({ ...profile, stages: ["orient", "orient"] }));
  assert.throws(() => new DeliberationModeRegistry(registry.list().slice(1)));
});

testCase("explicit mode selection wins only when compatible with task kind", () => {
  const selected = resolveDeliberationMode({
    intent: intent("conversation"),
    taskId: "task-1",
    explicitModeId: "conversational_round_table"
  });
  assert.equal(selected.status, "resolved");
  if (selected.status === "resolved") assert.equal(selected.plan.resolution.source, "explicit_user_selection");
  const incompatible = resolveDeliberationMode({
    intent: intent("conversation"),
    taskId: "task-2",
    explicitModeId: "engineering_council"
  });
  assert.equal(incompatible.status, "clarification_required");
});

testCase("W3 task profiles map to the correct engineering subprofiles", () => {
  const code = resolveDeliberationMode({ intent: intent("code_review"), taskId: "review-1", taskProfileId: "code_review" });
  const architecture = resolveDeliberationMode({ intent: intent("architecture"), taskId: "arch-1", taskProfileId: "creative_architecture" });
  const plan = resolveDeliberationMode({ intent: intent("engineering"), taskId: "plan-1", taskProfileId: "engineering_plan" });
  assert.equal(code.status, "resolved");
  assert.equal(architecture.status, "resolved");
  assert.equal(plan.status, "resolved");
  if (code.status === "resolved") assert.equal(code.plan.subprofileId, "code_review");
  if (architecture.status === "resolved") assert.equal(architecture.plan.subprofileId, "architecture_review");
  if (plan.status === "resolved") assert.equal(plan.plan.subprofileId, "engineering_plan");
});

testCase("ordinary conversation falls back to round table without formal vote or privileged actions", () => {
  const result = resolveDeliberationMode({ intent: intent("conversation"), taskId: "chat-1" });
  assert.equal(result.status, "resolved");
  if (result.status !== "resolved") return;
  assert.equal(result.plan.modeId, "conversational_round_table");
  assert.equal(result.plan.permissions.formalVote, false);
  assert.equal(result.plan.permissions.mayResearch, false);
  assert.equal(result.plan.permissions.mayReadRepository, false);
  assert.equal(result.plan.permissions.mayInvokeForge, false);
  assert.equal(result.plan.permissions.mayMutateVoxis, false);
});

testCase("research and repository permissions require parent authorization", () => {
  const researchDenied = resolveDeliberationMode({ intent: intent("research"), taskId: "research-1" });
  const researchAllowed = resolveDeliberationMode({
    intent: intent("research"),
    taskId: "research-2",
    parentPermissions: { mayResearch: true }
  });
  const repoDenied = resolveDeliberationMode({ intent: intent("code_review"), taskId: "review-2" });
  const repoAllowed = resolveDeliberationMode({
    intent: intent("code_review"),
    taskId: "review-3",
    parentPermissions: { mayReadRepository: true }
  });
  assert.equal(researchDenied.status, "resolved");
  assert.equal(researchAllowed.status, "resolved");
  assert.equal(repoDenied.status, "resolved");
  assert.equal(repoAllowed.status, "resolved");
  if (researchDenied.status === "resolved" && researchAllowed.status === "resolved") {
    assert.equal(researchDenied.plan.permissions.mayResearch, false);
    assert.equal(researchAllowed.plan.permissions.mayResearch, true);
  }
  if (repoDenied.status === "resolved" && repoAllowed.status === "resolved") {
    assert.equal(repoDenied.plan.permissions.mayReadRepository, false);
    assert.equal(repoAllowed.plan.permissions.mayReadRepository, true);
  }
});

testCase("ambiguous intent requires clarification rather than guessing", () => {
  const result = resolveDeliberationMode({
    intent: intent("conversation", { confidence: 0.4 }),
    taskId: "ambiguous-1"
  });
  assert.equal(result.status, "clarification_required");
});

testCase("Voxis reflection is advisory-only and never grants mutation authority", () => {
  const result = resolveDeliberationMode({
    intent: intent("memory_review"),
    taskId: "reflection-1",
    explicitModeId: "voxis_reflection"
  });
  assert.equal(result.status, "resolved");
  if (result.status !== "resolved") return;
  assert.equal(result.plan.permissions.mayMutateVoxis, false);
  assert.equal(result.plan.permissions.mayInvokeForge, false);
  assert.equal(result.plan.permissions.formalVote, false);
});
