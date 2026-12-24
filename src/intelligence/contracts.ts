import { z } from "zod";
import { councilSeatIds } from "../providers/seatBindings.js";
import { providerIds } from "../providers/registry.js";

export const taskKinds = [
  "conversation",
  "factual_lookup",
  "research",
  "decision",
  "creative",
  "architecture",
  "code_review",
  "engineering",
  "memory_review"
] as const;

export const taskComplexities = ["routine", "moderate", "complex", "high_consequence"] as const;
export const deliberationNeeds = ["none", "optional", "recommended", "required"] as const;
export const contextSourceKinds = [
  "conversation",
  "user_material",
  "repository",
  "research",
  "voxis_context",
  "prior_artifact"
] as const;
export const capabilityKinds = [
  "reasoning",
  "structured_output",
  "web_research",
  "repository_read",
  "repository_write",
  "code_execution",
  "image_input",
  "audio_input",
  "planning",
  "evidence_evaluation",
  "adversarial_analysis",
  "code_reasoning",
  "long_context_reasoning"
] as const;

const boundedText = (max: number) => z.string().trim().min(1).max(max);

export const taskIntentSchema = z.object({
  kind: z.enum(taskKinds),
  requestedOutcome: boundedText(1000),
  complexity: z.enum(taskComplexities),
  requiredCapabilities: z.array(z.enum(capabilityKinds)).max(8).default([]),
  deliberation: z.enum(deliberationNeeds),
  clarificationRequired: z.boolean().default(false),
  externalActionRequested: z.boolean().default(false),
  authorization: z.object({
    userExplicitlyRequested: z.boolean(),
    scope: boundedText(500).nullable().default(null)
  }).strict(),
  confidence: z.number().min(0).max(1),
  rationale: boundedText(1000)
}).strict();

export const contextSourceSchema = z.object({
  kind: z.enum(contextSourceKinds),
  reference: boundedText(500).nullable().default(null),
  purpose: boundedText(500),
  required: z.boolean().default(false),
  trust: z.enum(["user_supplied", "first_party", "external_unverified", "system_context"]),
  retrievedAt: z.string().datetime().nullable().default(null)
}).strict();

export const contextPlanSchema = z.object({
  sources: z.array(contextSourceSchema).max(20).default([]),
  exclusions: z.array(boundedText(300)).max(20).default([]),
  maxContextChars: z.number().int().min(0).max(100000).default(12000)
}).strict();

export const capabilityDescriptorSchema = z.object({
  providerId: z.enum(providerIds),
  modelId: boundedText(200),
  capabilities: z.array(z.enum(capabilityKinds)).max(8),
  verified: z.boolean(),
  contextWindowTokens: z.number().int().positive().nullable().default(null),
  operational: z.boolean(),
  observedAt: z.string().datetime().nullable().default(null)
}).strict();

export const seatAssignmentSchema = z.object({
  seatId: z.enum(councilSeatIds),
  providerId: z.enum(providerIds),
  modelId: boundedText(200),
  rationale: boundedText(500)
}).strict();

export const seatPlanSchema = z.object({
  profileId: boundedText(80),
  assignments: z.array(seatAssignmentSchema).length(3),
  source: z.enum(["explicit_run_selection", "task_profile", "saved_bindings", "legacy_mode"]),
  resolvedAt: z.string().datetime()
}).strict().superRefine((plan, context) => {
  const ids = plan.assignments.map((assignment) => assignment.seatId);
  for (const seatId of councilSeatIds) {
    if (ids.filter((id) => id === seatId).length !== 1) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Seat plan must contain exactly one assignment for ${seatId}.`,
        path: ["assignments"]
      });
    }
  }
});

export const routePlanSchema = z.object({
  intent: taskIntentSchema,
  context: contextPlanSchema,
  seatProfileId: boundedText(80).nullable().default(null),
  competenceOutcome: z.enum(["respond", "clarify", "research", "offer", "deliberate", "orchestrate"]),
  engineeringAction: z.enum(["none", "hold", "needs_objective", "invoke"]),
  mayConvene: z.boolean(),
  mayResearch: z.boolean(),
  mayInvokeForge: z.literal(false).default(false)
}).strict().superRefine((plan, context) => {
  if (plan.mayConvene && (plan.competenceOutcome !== "deliberate" || !plan.intent.authorization.userExplicitlyRequested || plan.intent.deliberation !== "required")) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Only an explicitly authorized required-deliberation route may convene the chamber.", path: ["mayConvene"] });
  }
  if (plan.mayResearch && plan.competenceOutcome !== "research" && !plan.intent.requiredCapabilities.includes("web_research")) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Research requires an explicit research route or declared research capability.", path: ["mayResearch"] });
  }
});

export type TaskIntent = z.infer<typeof taskIntentSchema>;
export type ContextSource = z.infer<typeof contextSourceSchema>;
export type ContextPlan = z.infer<typeof contextPlanSchema>;
export type CapabilityDescriptor = z.infer<typeof capabilityDescriptorSchema>;
export type SeatAssignment = z.infer<typeof seatAssignmentSchema>;
export type SeatPlan = z.infer<typeof seatPlanSchema>;
export type RoutePlan = z.infer<typeof routePlanSchema>;
