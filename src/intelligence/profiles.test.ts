import assert from "node:assert/strict";
import testCase from "node:test";
import { taskIntentSchema, type CapabilityDescriptor } from "./contracts.js";
import { CapabilityCatalog, profileForIntent, resolveSeatPlan } from "./profiles.js";

const intent = (kind: "conversation" | "research" | "architecture" | "code_review" | "engineering") => taskIntentSchema.parse({
  kind,
  requestedOutcome: "Complete the requested work.",
  complexity: "complex",
  requiredCapabilities: ["reasoning"],
  deliberation: "required",
  clarificationRequired: false,
  externalActionRequested: false,
  authorization: { userExplicitlyRequested: true, scope: "analysis only" },
  confidence: 0.95,
  rationale: "Explicit test fixture."
});

const savedBindings = [
  { seatId: "gpt", providerId: "openai", modelId: "saved-gpt" },
  { seatId: "claude", providerId: "anthropic", modelId: "saved-claude" },
  { seatId: "grok", providerId: "xai", modelId: "saved-grok" }
] as const;

function descriptor(providerId: CapabilityDescriptor["providerId"], modelId: string, capabilities: CapabilityDescriptor["capabilities"], overrides: Partial<CapabilityDescriptor> = {}): CapabilityDescriptor {
  return {
    providerId,
    modelId,
    capabilities,
    verified: true,
    operational: true,
    contextWindowTokens: null,
    observedAt: "2026-12-11T08:00:00.000Z",
    ...overrides
  };
}

testCase("task intent selects the intended bounded profile", () => {
  assert.equal(profileForIntent(intent("conversation")).id, "general");
  assert.equal(profileForIntent(intent("research")).id, "research");
  assert.equal(profileForIntent(intent("architecture")).id, "creative_architecture");
  assert.equal(profileForIntent(intent("code_review")).id, "code_review");
  assert.equal(profileForIntent(intent("engineering")).id, "engineering_plan");
});

testCase("catalog rejects duplicate provider/model entries and returns defensive copies", () => {
  const catalog = new CapabilityCatalog([descriptor("openai", "model-a", ["reasoning"])]);
  assert.throws(() => catalog.replace([
    descriptor("openai", "model-a", ["reasoning"]),
    descriptor("openai", "model-a", ["reasoning", "planning"])
  ]));
  const copy = catalog.list();
  copy[0].capabilities.push("planning");
  assert.deepEqual(catalog.list()[0].capabilities, ["reasoning"]);
});

testCase("resolver selects a complete task profile only from verified operational models", () => {
  const catalog = new CapabilityCatalog([
    descriptor("openai", "planner", ["reasoning", "planning"]),
    descriptor("anthropic", "analyst", ["reasoning", "evidence_evaluation"]),
    descriptor("xai", "critic", ["reasoning", "adversarial_analysis"]),
    descriptor("ollama", "unverified", ["reasoning", "planning", "evidence_evaluation", "adversarial_analysis"], { verified: false }),
    descriptor("ollama", "offline", ["reasoning", "planning"], { operational: false })
  ]);
  const result = resolveSeatPlan({
    intent: intent("research"),
    savedBindings: [...savedBindings],
    catalog,
    now: () => "2026-12-11T08:00:00.000Z"
  });
  assert.equal(result.status, "resolved");
  if (result.status !== "resolved") return;
  assert.equal(result.plan.source, "task_profile");
  assert.deepEqual(result.plan.assignments.map((assignment) => assignment.modelId), ["planner", "analyst", "critic"]);
  assert.equal(result.plan.assignments.length, 3);
});

testCase("resolver retains the entire saved three-seat configuration when any role lacks a verified match", () => {
  const catalog = new CapabilityCatalog([
    descriptor("openai", "new-planner", ["reasoning", "planning"]),
    descriptor("anthropic", "new-analyst", ["reasoning", "evidence_evaluation"])
  ]);
  const result = resolveSeatPlan({
    intent: intent("research"),
    savedBindings: [...savedBindings],
    catalog
  });
  assert.equal(result.status, "resolved");
  if (result.status !== "resolved") return;
  assert.equal(result.plan.source, "saved_bindings");
  assert.deepEqual(result.plan.assignments.map((assignment) => assignment.modelId), ["saved-gpt", "saved-claude", "saved-grok"]);
});

testCase("resolver refuses to invent a plan when neither verified capabilities nor saved bindings are complete", () => {
  const result = resolveSeatPlan({
    intent: intent("code_review"),
    savedBindings: savedBindings.slice(0, 2),
    catalog: new CapabilityCatalog()
  });
  assert.deepEqual(result, {
    status: "unavailable",
    profileId: "code_review",
    reason: "No complete verified task-profile match or complete saved three-seat configuration is available."
  });
});

testCase("saved binding wins a tie among verified candidates for its seat", () => {
  const catalog = new CapabilityCatalog([
    descriptor("openai", "alternative", ["reasoning", "planning"]),
    descriptor("openai", "saved-gpt", ["reasoning", "planning"]),
    descriptor("anthropic", "saved-claude", ["reasoning"]),
    descriptor("xai", "saved-grok", ["reasoning"])
  ]);
  const result = resolveSeatPlan({
    intent: intent("conversation"),
    savedBindings: [...savedBindings],
    catalog
  });
  assert.equal(result.status, "resolved");
  if (result.status !== "resolved") return;
  assert.equal(result.plan.assignments[0].modelId, "saved-gpt");
});
