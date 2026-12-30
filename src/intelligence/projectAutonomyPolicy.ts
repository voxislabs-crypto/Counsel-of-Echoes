import { z } from "zod";

export const projectAutonomyActionCategorySchema = z.enum([
  "unclassified",
  "investigation",
  "research",
  "testing",
  "verification",
  "documentation",
  "bounded_implementation",
  "bug_fix",
  "refactoring",
  "dependency_change",
  "deployment",
  "destructive_operation",
  "sensitive_data",
  "architecture",
  "permission_change",
  "external_action"
]);

export const projectAutonomyPolicySchema = z.object({
  schemaVersion: z.literal(1),
  policyId: z.string().trim().min(8).max(160),
  version: z.number().int().positive(),
  autoApproveCategories: z.array(projectAutonomyActionCategorySchema).max(10),
  requireMilestoneReview: z.boolean(),
  enabled: z.boolean()
}).strict().superRefine((policy, context) => {
  if (new Set(policy.autoApproveCategories).size !== policy.autoApproveCategories.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["autoApproveCategories"],
      message: "Auto-approval categories must be unique."
    });
  }
  if (policy.autoApproveCategories.some((category) =>
    category === "unclassified" || category === "architecture" || category === "permission_change" || category === "external_action" || category === "dependency_change" || category === "deployment" || category === "destructive_operation" || category === "sensitive_data"
  )) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["autoApproveCategories"],
      message: "Unclassified, architecture, dependency, deployment, destructive, sensitive-data, permission, and external-action categories cannot be auto-approved."
    });
  }
});

export const projectAutonomyActionSchema = z.object({
  actionId: z.string().trim().min(8).max(160),
  category: projectAutonomyActionCategorySchema,
  withinApprovedScope: z.boolean(),
  withinApprovedBudget: z.boolean(),
  reversible: z.boolean(),
  changesPermissions: z.boolean().default(false),
  expandsScope: z.boolean().default(false),
  destructive: z.boolean().default(false),
  hasExternalSideEffect: z.boolean().default(false),
  handlesSensitiveData: z.boolean().default(false),
  changesArchitecture: z.boolean().default(false),
  uncertaintyOutsidePolicy: z.boolean().default(false),
  phaseBoundary: z.boolean().default(false)
}).strict();

export const projectAutonomyDecisionSchema = z.object({
  schemaVersion: z.literal(1),
  actionId: z.string().trim().min(8).max(160),
  policyId: z.string().trim().min(8).max(160),
  policyVersion: z.number().int().positive(),
  category: projectAutonomyActionCategorySchema,
  outcome: z.enum([
    "auto_approved",
    "milestone_review_required",
    "human_authorization_required",
    "blocked"
  ]),
  reasonCodes: z.array(z.enum([
    "policy_disabled",
    "category_not_auto_approved",
    "outside_approved_scope",
    "budget_exceeded",
    "irreversible_action",
    "permission_change",
    "scope_expansion",
    "destructive_action",
    "external_side_effect",
    "sensitive_data",
    "architecture_change",
    "uncertainty_outside_policy",
    "phase_boundary"
  ])).max(13),
  decidedAt: z.string().datetime()
}).strict();

export type ProjectAutonomyPolicy = z.infer<typeof projectAutonomyPolicySchema>;
export type ProjectAutonomyAction = z.infer<typeof projectAutonomyActionSchema>;
export type ProjectAutonomyDecision = z.infer<typeof projectAutonomyDecisionSchema>;

/**
 * Deterministic policy evaluation only. This function does not grant runtime
 * capabilities, persist approvals, or execute actions. Callers must persist
 * the returned decision in the authoritative RunStore before acting.
 */
export function evaluateProjectAutonomy(input: {
  policy: ProjectAutonomyPolicy;
  action: ProjectAutonomyAction;
  decidedAt: string;
}): ProjectAutonomyDecision {
  const policy = projectAutonomyPolicySchema.parse(input.policy);
  const action = projectAutonomyActionSchema.parse(input.action);
  const decidedAt = z.string().datetime().parse(input.decidedAt);
  const reasonCodes: ProjectAutonomyDecision["reasonCodes"] = [];

  if (!policy.enabled) reasonCodes.push("policy_disabled");
  if (!policy.autoApproveCategories.includes(action.category)) reasonCodes.push("category_not_auto_approved");
  if (!action.withinApprovedScope) reasonCodes.push("outside_approved_scope");
  if (!action.withinApprovedBudget) reasonCodes.push("budget_exceeded");
  if (!action.reversible) reasonCodes.push("irreversible_action");
  if (action.changesPermissions || action.category === "permission_change") reasonCodes.push("permission_change");
  if (action.expandsScope) reasonCodes.push("scope_expansion");
  if (action.destructive) reasonCodes.push("destructive_action");
  if (action.hasExternalSideEffect || action.category === "external_action") reasonCodes.push("external_side_effect");
  if (action.handlesSensitiveData) reasonCodes.push("sensitive_data");
  if (action.changesArchitecture || action.category === "architecture") reasonCodes.push("architecture_change");
  if (action.uncertaintyOutsidePolicy) reasonCodes.push("uncertainty_outside_policy");
  if (action.phaseBoundary && policy.requireMilestoneReview) reasonCodes.push("phase_boundary");

  const requiresHumanAuthorization = reasonCodes.some((reason) => reason !== "phase_boundary");
  const outcome = requiresHumanAuthorization
    ? (!action.withinApprovedScope || !action.withinApprovedBudget ? "blocked" : "human_authorization_required")
    : reasonCodes.includes("phase_boundary")
      ? "milestone_review_required"
      : "auto_approved";

  return projectAutonomyDecisionSchema.parse({
    schemaVersion: 1,
    actionId: action.actionId,
    policyId: policy.policyId,
    policyVersion: policy.version,
    category: action.category,
    outcome,
    reasonCodes,
    decidedAt
  });
}
