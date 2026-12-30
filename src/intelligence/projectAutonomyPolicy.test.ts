import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateProjectAutonomy,
  projectAutonomyPolicySchema,
  type ProjectAutonomyAction
} from "./projectAutonomyPolicy.js";

const at = "2026-12-30T20:00:00.000Z";
const policy = projectAutonomyPolicySchema.parse({
  schemaVersion: 1,
  policyId: "autonomy_policy_v1",
  version: 1,
  autoApproveCategories: ["investigation", "research", "testing", "verification", "documentation", "bounded_implementation", "refactoring"],
  requireMilestoneReview: true,
  enabled: true
});
const baseAction: ProjectAutonomyAction = {
  actionId: "action_routine_01",
  category: "testing",
  withinApprovedScope: true,
  withinApprovedBudget: true,
  reversible: true,
  changesPermissions: false,
  expandsScope: false,
  destructive: false,
  hasExternalSideEffect: false,
  handlesSensitiveData: false,
  changesArchitecture: false,
  uncertaintyOutsidePolicy: false,
  phaseBoundary: false
};

test("routine bounded and reversible work is auto-approved", () => {
  const decision = evaluateProjectAutonomy({ policy, action: baseAction, decidedAt: at });
  assert.equal(decision.outcome, "auto_approved");
  assert.deepEqual(decision.reasonCodes, []);
});

test("phase boundary batches work for milestone review", () => {
  const decision = evaluateProjectAutonomy({
    policy,
    action: { ...baseAction, phaseBoundary: true },
    decidedAt: at
  });
  assert.equal(decision.outcome, "milestone_review_required");
  assert.deepEqual(decision.reasonCodes, ["phase_boundary"]);
});

test("permission, architecture, destructive, external, sensitive, and uncertain work escalate", () => {
  const cases: Array<Partial<ProjectAutonomyAction>> = [
    { changesPermissions: true },
    { changesArchitecture: true },
    { destructive: true },
    { hasExternalSideEffect: true },
    { handlesSensitiveData: true },
    { uncertaintyOutsidePolicy: true },
    { expandsScope: true },
    { reversible: false }
  ];
  for (const change of cases) {
    const decision = evaluateProjectAutonomy({
      policy,
      action: { ...baseAction, ...change },
      decidedAt: at
    });
    assert.equal(decision.outcome, "human_authorization_required");
  }
});

test("scope and budget violations block instead of merely requesting review", () => {
  for (const change of [{ withinApprovedScope: false }, { withinApprovedBudget: false }] as const) {
    const decision = evaluateProjectAutonomy({
      policy,
      action: { ...baseAction, ...change },
      decidedAt: at
    });
    assert.equal(decision.outcome, "blocked");
  }
});

test("disabled policy never auto-approves", () => {
  const decision = evaluateProjectAutonomy({
    policy: { ...policy, enabled: false },
    action: baseAction,
    decidedAt: at
  });
  assert.equal(decision.outcome, "human_authorization_required");
  assert.ok(decision.reasonCodes.includes("policy_disabled"));
});

test("architecture and permission categories cannot be configured for auto-approval", () => {
  assert.throws(() => projectAutonomyPolicySchema.parse({
    ...policy,
    autoApproveCategories: [...policy.autoApproveCategories, "architecture"]
  }));
});

test("policy decisions carry the exact policy version and action identity", () => {
  const decision = evaluateProjectAutonomy({ policy, action: baseAction, decidedAt: at });
  assert.equal(decision.actionId, baseAction.actionId);
  assert.equal(decision.policyId, policy.policyId);
  assert.equal(decision.policyVersion, policy.version);
});


test("unclassified and high-impact categories cannot be auto-approved", () => {
  for (const category of ["unclassified", "architecture", "dependency_change", "deployment", "destructive_operation", "sensitive_data", "permission_change", "external_action"] as const) {
    const decision = evaluateProjectAutonomy({
      policy,
      action: { ...baseAction, category },
      decidedAt: at
    });
    assert.equal(decision.outcome, "human_authorization_required", category);
    assert.ok(decision.reasonCodes.includes("category_not_auto_approved"), category);
    assert.equal(decision.category, category);
  }
});

test("unclassified cannot be added to the trusted auto-approval allowlist", () => {
  assert.throws(() => projectAutonomyPolicySchema.parse({
    ...policy,
    autoApproveCategories: [...policy.autoApproveCategories, "unclassified"]
  }));
});
