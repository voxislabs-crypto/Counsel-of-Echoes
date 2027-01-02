import { z } from "zod";

export const judgeControlActions = [
  "continue_deliberation",
  "redirect_branch",
  "request_workflow",
  "ask_user",
  "conclude"
] as const;

export const judgeWorkflowKinds = [
  "research",
  "planning",
  "engineering",
  "voxis_reflection",
  "memory_review"
] as const;

export const judgeEvidenceSchema = z.object({
  turnIds: z.array(z.string().min(1)).max(50).default([]),
  providerCallIds: z.array(z.string().min(1)).max(50).default([]),
  hostFactsUsed: z.boolean().default(false)
}).strict();

export const judgeDecisionSchema = z.object({
  action: z.enum(judgeControlActions),
  reason: z.string().trim().min(1).max(500),
  confidence: z.number().min(0).max(1),
  targetSeat: z.enum(["model_a", "model_b", "model_c"]).nullable().default(null),
  branchObjective: z.string().trim().min(1).max(1000).nullable().default(null),
  workflow: z.enum(judgeWorkflowKinds).nullable().default(null),
  workflowObjective: z.string().trim().min(1).max(1000).nullable().default(null),
  requiresUserConfirmation: z.boolean().default(true),
  evidence: judgeEvidenceSchema.default({ turnIds: [], providerCallIds: [], hostFactsUsed: false })
}).strict().superRefine((decision, context) => {
  if (decision.action === "redirect_branch" && !decision.branchObjective) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["branchObjective"], message: "A branch redirect requires a bounded objective." });
  }
  if (decision.action === "request_workflow" && (!decision.workflow || !decision.workflowObjective)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["workflow"], message: "A workflow request requires a registered workflow and objective." });
  }
  if (decision.action !== "request_workflow" && (decision.workflow !== null || decision.workflowObjective !== null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["workflow"], message: "Workflow fields are only valid for request_workflow." });
  }
  if (decision.action !== "redirect_branch" && decision.branchObjective !== null) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["branchObjective"], message: "Branch objective is only valid for redirect_branch." });
  }
  if ((decision.action === "redirect_branch" || decision.action === "request_workflow") && !decision.requiresUserConfirmation) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["requiresUserConfirmation"], message: "Branch and workflow transitions require independent confirmation." });
  }
});

export type JudgeDecision = z.infer<typeof judgeDecisionSchema>;

export function parseJudgeDecision(value: unknown): JudgeDecision | null {
  const parsed = judgeDecisionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
