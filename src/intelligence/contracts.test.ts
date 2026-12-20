import assert from "node:assert/strict";
import testCase from "node:test";
import {
  capabilityDescriptorSchema,
  contextPlanSchema,
  routePlanSchema,
  seatPlanSchema,
  taskIntentSchema
} from "./contracts.js";

const intent = {
  kind: "engineering",
  requestedOutcome: "Review the routing architecture and identify safe next steps.",
  complexity: "complex",
  requiredCapabilities: ["reasoning", "repository_read"],
  deliberation: "recommended",
  clarificationRequired: false,
  externalActionRequested: false,
  authorization: { userExplicitlyRequested: true, scope: "read-only review" },
  confidence: 0.94,
  rationale: "The request explicitly asks for an engineering architecture review."
};

testCase("task intent is typed and bounded", () => {
  assert.equal(taskIntentSchema.parse(intent).kind, "engineering");
  assert.throws(() => taskIntentSchema.parse({ ...intent, confidence: 1.2 }));
  assert.throws(() => taskIntentSchema.parse({ ...intent, unexpectedPermission: true }));
});

testCase("context plan preserves provenance and defaults safely", () => {
  const parsed = contextPlanSchema.parse({
    sources: [{
      kind: "repository",
      reference: "src/conversation",
      purpose: "Inspect routing implementation",
      trust: "user_supplied"
    }]
  });
  assert.equal(parsed.sources[0].trust, "user_supplied");
  assert.equal(parsed.sources[0].required, false);
  assert.equal(parsed.maxContextChars, 12000);
});

testCase("capability descriptors distinguish verified from merely named capabilities", () => {
  const parsed = capabilityDescriptorSchema.parse({
    providerId: "ollama",
    modelId: "local-model",
    capabilities: ["reasoning"],
    verified: false,
    operational: true
  });
  assert.equal(parsed.verified, false);
  assert.equal(parsed.contextWindowTokens, null);
});

testCase("seat plan requires exactly the three existing voting seats", () => {
  const valid = {
    profileId: "engineering_plan",
    source: "saved_bindings",
    resolvedAt: "2026-12-11T08:00:00.000Z",
    assignments: [
      { seatId: "gpt", providerId: "openai", modelId: "model-a", rationale: "Planning" },
      { seatId: "claude", providerId: "anthropic", modelId: "model-b", rationale: "Analysis" },
      { seatId: "grok", providerId: "xai", modelId: "model-c", rationale: "Adversarial review" }
    ]
  };
  assert.equal(seatPlanSchema.parse(valid).assignments.length, 3);
  assert.throws(() => seatPlanSchema.parse({
    ...valid,
    assignments: [...valid.assignments.slice(0, 2), { ...valid.assignments[2], seatId: "voxis" }]
  }));
});

testCase("route plan cannot grant Forge invocation and cannot convene without deliberation", () => {
  const base = {
    intent,
    context: { sources: [], exclusions: [], maxContextChars: 12000 },
    seatProfileId: "engineering_plan",
    competenceOutcome: "respond",
    engineeringAction: "hold",
    mayConvene: false,
    mayResearch: false,
    mayInvokeForge: false
  };
  assert.equal(routePlanSchema.parse(base).mayInvokeForge, false);
  assert.throws(() => routePlanSchema.parse({ ...base, mayConvene: true }));
  assert.throws(() => routePlanSchema.parse({
    ...base,
    intent: { ...intent, deliberation: "required", authorization: { userExplicitlyRequested: false, scope: null } },
    competenceOutcome: "deliberate",
    mayConvene: true
  }));
  assert.throws(() => routePlanSchema.parse({ ...base, mayInvokeForge: true }));
});
