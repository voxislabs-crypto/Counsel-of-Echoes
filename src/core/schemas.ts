import { z } from "zod";
import { agentIds, type AgentId } from "./agents.js";
import { evidenceFindingSchema, type EvidenceBundle } from "../research/schemas.js";
import { advisoryPacketSchema } from "../intelligence/advisory.js";
import { collaborationEventTypeSchema, validateCollaborationEventPayload } from "../intelligence/collaborationSchemas.js";

export const agentIdSchema = z.enum(agentIds);

export const claimSchema = z.object({
  id: z.string().min(1),
  statement: z.string().min(1),
  rationale: z.string().min(1),
  confidence: z.number().min(0).max(1),
  risk: z.string().min(1),
  evidenceIds: z.array(z.string().min(1)).max(3).default([])
});

export function namespaceClaimId(agentId: AgentId, index: number): string {
  return `${agentId}:c${index + 1}`;
}

export const proposalSchema = z.object({
  agentId: agentIdSchema,
  model: z.string().min(1),
  stance: z.string().min(1),
  summary: z.string().min(1),
  claims: z.array(claimSchema).min(2).max(5),
  assumptions: z.array(z.string().min(1)).min(1).max(4),
  risks: z.array(z.string().min(1)).min(1).max(4),
  confidence: z.number().min(0).max(1)
}).transform((proposal) => ({
  ...proposal,
  claims: proposal.claims.map((claim, index) => ({
    ...claim,
    id: namespaceClaimId(proposal.agentId, index)
  }))
}));

export const critiqueSchema = z.object({
  agentId: agentIdSchema,
  targetAgentId: agentIdSchema,
  challengedClaimIds: z.array(z.string().min(1)).max(4),
  usefulAgreements: z.array(z.string().min(1)).max(3),
  concerns: z.array(z.string().min(1)).min(1).max(4),
  recommendation: z.string().min(1),
  severity: z.enum(["low", "medium", "high"]),
  evidenceFindings: z.array(evidenceFindingSchema).max(6).default([])
});

export const supportingClaimSchema = z.object({
  statement: z.string().min(1),
  sourceAgents: z.array(agentIdSchema).min(1),
  supportCount: z.number().int().nonnegative(),
  challengeCount: z.number().int().nonnegative(),
  confidence: z.number().min(0).max(1)
});

export const resolutionTraceItemSchema = z.object({
  claimRef: z.string().min(1),
  statement: z.string().min(1),
  disposition: z.enum(["accepted", "monitor", "rejected"]),
  sourceAgents: z.array(agentIdSchema).min(1),
  challengedBy: z.array(agentIdSchema),
  score: z.number().min(0).max(1),
  rationale: z.string().min(1),
  evidenceStatus: z.enum(["supported", "contradicted", "unsupported", "unchecked"])
});

export const deliberationViewpointSchema = z.object({
  agentId: agentIdSchema,
  perspective: z.string().min(1),
  primaryClaim: z.string().min(1),
  disposition: z.enum(["accepted", "monitor", "rejected"])
});

export const deliberationVoteItemSchema = z.object({
  agentId: agentIdSchema,
  ballot: z.enum(["accepted", "monitor", "rejected"]),
  reason: z.string().min(1)
});

export const deliberationSummarySchema = z.object({
  agreementState: z.enum(["full-agreement", "disagreement"]),
  viewpoints: z.array(deliberationViewpointSchema).min(2).max(4),
  voteRequired: z.boolean(),
  votes: z.array(deliberationVoteItemSchema).min(2).max(4),
  winningDisposition: z.enum(["accepted", "monitor", "rejected"]),
  consensusSummary: z.string().min(1)
});

export const decisionRationaleSchema = z.object({
  summary: z.string().min(1),
  keyFactors: z.array(z.string().min(1)).min(2).max(4)
});

export const synthesisSchema = z.object({
  finalAnswer: z.string().min(1),
  supportingClaims: z.array(supportingClaimSchema).max(6),
  disagreements: z.array(z.string().min(1)).max(6),
  uncertainties: z.array(z.string().min(1)).max(6),
  confidenceBand: z.enum(["low", "medium", "high"]),
  nextActions: z.array(z.string().min(1)).min(1).max(5),
  resolutionTrace: z.array(resolutionTraceItemSchema).min(1).max(12),
  deliberation: deliberationSummarySchema,
  decisionRationale: decisionRationaleSchema
});

export const runRequestSchema = z.object({
  question: z.string().min(10).max(4000),
  context: z.string().max(12000).optional().default(""),
  contextBudgetChars: z.number().int().min(256).max(12000).optional(),
  disableVoxisIntegration: z.boolean().optional(),
  seatContexts: z.record(z.string(), z.string().max(4000)).optional(),
  mode: z.enum(["mock", "live", "ollama"]).optional(),
  research: z.boolean().optional().default(false),
  lens: z.enum(["general", "code"]).optional().default("general"),
  critiqueRounds: z.number().int().min(1).max(2).optional(),
  // Explicit synthesis provider seat; absent preserves the legacy preference order.
  judgeAgentId: agentIdSchema.optional(),
  // Opt-in mirror onto the shared Blackboard. Absent means the classic chamber loop only.
  workspace: z.boolean().optional(),
  advisory: advisoryPacketSchema.optional(),
  researchOptions: z.object({
    subreddits: z.array(z.string().min(1).max(40)).max(8).optional(),
    scholarQuery: z.string().min(1).max(300).optional()
  }).optional()
});

export const councilEventTypeSchema = z.enum([
  "run.started",
  "route.selected",
  "research.started",
  "research.completed",
  "research.failed",
  "proposal.started",
  "proposal.delta",
  "proposal.completed",
  "proposal.failed",
  "critique.started",
  "critique.completed",
  "critique.failed",
  "critique.round",
  "synthesis.started",
  "synthesis.fallback",
  "synthesis.completed",
  "run.completed",
  "run.failed",
  "voxis.context",
  "voxis.write",
  "advisory.input",
  "council.loop.started",
  "council.loop.checkpoint",
  "council.loop.recovered",
  "council.loop.seat.delta",
  "council.loop.turn.recorded",
  "council.loop.dialogue.recorded",
  "council.loop.seat.completed",
  "council.loop.seat.failed",
  "council.loop.user.interjected",
  "council.loop.judge.decision",
  "council.loop.judge.preference.ignored",
  "council.loop.judge.branch.lifecycle",
  "council.loop.boundary.enforced",
  "council.loop.completed",
  "council.loop.failed",
  ...collaborationEventTypeSchema.options
]);

export const councilEventSchema = z.object({
  eventId: z.string().min(1),
  runId: z.string().min(1),
  seq: z.number().int().nonnegative(),
  ts: z.string().min(1),
  type: councilEventTypeSchema,
  agentId: agentIdSchema.optional(),
  payload: z.record(z.string(), z.unknown())
}).superRefine((event, context) => {
  if (event.type.startsWith("collaboration.") && !validateCollaborationEventPayload(event.type, event.payload)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["payload"],
      message: `Invalid payload for collaboration event type: ${event.type}`
    });
    return;
  }

  if (event.type === "council.loop.judge.branch.lifecycle") {
    const status = event.payload.status;
    const source = event.payload.source;
    if ((status !== "pending_confirmation" && status !== "confirmed" && status !== "rejected")
      || typeof event.payload.objective !== "string" || !event.payload.objective.trim()
      || typeof event.payload.reason !== "string" || !event.payload.reason.trim()
      || (source !== "judge_recommendation" && source !== "seat_recommendation" && source !== "explicit_user_confirmation")) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["payload"], message: "Invalid Judge branch lifecycle event." });
    }
  }

  if (event.type === "collaboration.negotiation.thread.opened") {
    const thread = event.payload.thread as { runId?: string; lastEventSeq?: number; openedBySeatId?: string | null };
    if (thread.runId !== event.runId || thread.lastEventSeq !== event.seq) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["payload", "thread"], message: "Opened thread must belong to the event run and record its committed sequence." });
    }
    if (event.agentId && thread.openedBySeatId && event.agentId !== thread.openedBySeatId) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["agentId"], message: "Event actor must match the thread opener." });
    }
  }

  if (event.type === "collaboration.negotiation.action.applied") {
    const action = event.payload.action as { actorSeatId?: string };
    const nextThread = event.payload.nextThread as { runId?: string; lastEventSeq?: number };
    if (nextThread.runId !== event.runId || nextThread.lastEventSeq !== event.seq) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["payload", "nextThread"], message: "Negotiation transition must belong to the event run and record its committed sequence." });
    }
    if (event.agentId && event.agentId !== action.actorSeatId) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["agentId"], message: "Event actor must match the negotiation action actor." });
    }
  }

  if (event.type === "collaboration.work.queued") {
    const item = event.payload.item as { runId?: string };
    if (item.runId !== event.runId) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["payload", "item"], message: "Queued work item must belong to the event run." });
    }
  }
});

export const runStatusSchema = z.enum(["pending", "running", "completed", "failed"]);

export type Claim = z.infer<typeof claimSchema>;
export type Proposal = z.infer<typeof proposalSchema>;
export type Critique = z.infer<typeof critiqueSchema>;
export type Synthesis = z.infer<typeof synthesisSchema>;
export type ResolutionTraceItem = z.infer<typeof resolutionTraceItemSchema>;
export type DeliberationSummary = z.infer<typeof deliberationSummarySchema>;
export type DeliberationViewpoint = z.infer<typeof deliberationViewpointSchema>;
export type DeliberationVoteItem = z.infer<typeof deliberationVoteItemSchema>;
export type DecisionRationale = z.infer<typeof decisionRationaleSchema>;
export type RunRequest = z.infer<typeof runRequestSchema>;
export type CouncilEvent = z.infer<typeof councilEventSchema>;
export type RunStatus = z.infer<typeof runStatusSchema>;

export type RunRecord = {
  runId: string;
  request: RunRequest;
  configurationSnapshot?: Array<{
    seatId: AgentId;
    providerId: string;
    modelId: string;
    endpoint: string;
  }>;
  status: RunStatus;
  createdAt: string;
  updatedAt: string;
  events: CouncilEvent[];
  eventIdempotency?: Record<string, { digest: string; eventId: string; seq: number }>;
  proposals: Proposal[];
  critiques: Critique[];
  synthesis?: Synthesis;
  evidence?: EvidenceBundle;
  error?: string;
};