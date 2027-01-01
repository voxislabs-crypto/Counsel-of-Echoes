import { z } from "zod";
import { projectExecutionGraphSchema, projectExecutionGraphProposalEventSchema, projectExecutionTransitionEventSchema } from "./projectExecutionGraphContracts.js";
import { projectAutonomyDecisionSchema } from "./projectAutonomyPolicy.js";
import { judgeDecisionSchema } from "../councilLoop/judgeDecision.js";
import {
  collaborationModeSchema,
  negotiationActionSchema,
  negotiationActionKindSchema,
  negotiationThreadSchema,
  seatWorkItemSchema
} from "./collaborationFabricContracts.js";
const id = z.string().trim().min(8).max(160);
const shortText = z.string().trim().min(1).max(2000);
const relativePath = z.string().trim().min(1).max(500)
  .refine((value) => !value.startsWith("/") && !/^[A-Za-z]:/.test(value)
    && !value.split(/[\\/]/).includes(".."), "Path must be repository-relative and traversal-free.");

export const collaborationTaskClassSchema = z.enum([
  "architecture", "investigation", "debugging", "refactoring",
  "implementation", "testing", "review", "research"
]);
export const collaborationLoopIdSchema = z.enum([
  "independent_review", "repository_investigation", "research",
  "peer_challenge", "rebuttal", "revision", "patch_construction",
  "cross_review", "verification"
]);
// Seat identity is stable; provider/model bindings are resolved independently at runtime.
export const collaborationSeatDispositionSchema = z.object({
  seatId: z.enum(["gpt", "claude", "grok"]),
  focus: shortText,
  questions: z.array(shortText).max(12),
  expectedContribution: shortText
}).strict();

export const engineeringScopeContractSchema = z.object({
  schemaVersion: z.literal(1),
  scopeId: id,
  objective: shortText,
  taskClass: collaborationTaskClassSchema,
  repository: z.object({
    repositoryId: shortText,
    rootAlias: shortText,
    branch: z.string().trim().min(1).max(300).nullable(),
    baseCommit: z.string().trim().min(1).max(128).nullable()
  }).strict(),
  deliverables: z.array(z.object({
    kind: z.enum(["analysis", "findings", "design", "candidate_patch", "verification_report"]),
    description: shortText,
    required: z.boolean()
  }).strict()).min(1).max(20),
  artifactScope: z.object({
    includePaths: z.array(relativePath).max(200),
    excludePaths: z.array(relativePath).max(200),
    maxFiles: z.number().int().min(1).max(500),
    maxBytes: z.number().int().min(1).max(20_000_000),
    allowPartial: z.boolean()
  }).strict(),
  loops: z.array(z.object({
    loopId: collaborationLoopIdSchema,
    rationale: shortText,
    required: z.boolean()
  }).strict()).min(1).max(9),
  seatDispositions: z.array(collaborationSeatDispositionSchema).length(3),
  capabilityRequirements: z.array(z.enum([
    "repository_read", "external_research", "candidate_patch_generation",
    "forge_workspace_write", "forge_test_execution"
  ])).max(8),
  constraints: z.array(shortText).max(40),
  authorization: z.object({
    readRepository: z.boolean(),
    externalResearch: z.boolean(),
    createCandidatePatch: z.boolean(),
    applyPatchToWorkspace: z.boolean(),
    runTests: z.boolean(),
    promoteOrDeploy: z.boolean()
  }).strict(),
  budgets: z.object({
    maxRounds: z.number().int().min(1).max(12),
    maxCallsPerSeat: z.number().int().min(1).max(40),
    maxProviderCalls: z.number().int().min(3).max(120),
    maxOutputCharsPerCall: z.number().int().min(256).max(50_000),
    maxTotalOutputChars: z.number().int().min(768).max(500_000),
    maxDurationMs: z.number().int().min(1000).max(3_600_000),
    maxArtifactBytes: z.number().int().min(1).max(20_000_000),
    maxResearchRequests: z.number().int().min(0).max(30)
  }).strict(),
  acceptanceCriteria: z.array(z.object({
    criterionId: id,
    description: shortText,
    verificationMethod: shortText,
    required: z.boolean()
  }).strict()).max(40),
  stoppingPolicy: z.object({
    stopAfterNoProgressRounds: z.number().int().min(1).max(4),
    maxCandidateRevisions: z.number().int().min(0).max(12),
    maxCrossReviewCycles: z.number().int().min(0).max(8)
  }).strict(),
  assumptions: z.array(shortText).max(40),
  scopeStatus: z.enum(["proposed", "approved", "rejected", "expired"]),
  createdAt: z.string().datetime(),
  approvedAt: z.string().datetime().nullable(),
  approvedBy: z.string().trim().min(1).max(200).nullable()
}).strict().superRefine((scope, context) => {
  const seats = scope.seatDispositions.map((item) => item.seatId);
  for (const seat of ["gpt", "claude", "grok"] as const) {
    if (seats.filter((value) => value === seat).length !== 1) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["seatDispositions"], message: "Exactly one disposition is required for each permanent council seat." });
    }
  }
  if (scope.scopeStatus === "approved" && (!scope.approvedAt || !scope.approvedBy)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["approvedAt"], message: "Approved scope requires host approval metadata." });
  }
  if (scope.authorization.applyPatchToWorkspace || scope.authorization.runTests || scope.authorization.promoteOrDeploy) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["authorization"], message: "Forge execution and promotion permissions cannot be granted by a Counsel collaboration scope." });
  }
});

export const artifactManifestSchema = z.object({
  schemaVersion: z.literal(1),
  snapshotId: id,
  repositoryId: shortText,
  baseCommit: z.string().trim().min(1).max(128).nullable(),
  capturedAt: z.string().datetime(),
  files: z.array(z.object({
    path: relativePath,
    sha256: z.string().regex(/^[a-f0-9]{64}$/i),
    byteLength: z.number().int().nonnegative(),
    language: z.string().trim().min(1).max(80).nullable(),
    lineCount: z.number().int().nonnegative().nullable()
  }).strict()).max(500),
  manifestHash: z.string().regex(/^[a-f0-9]{64}$/i),
  capturePolicy: z.object({
    maxFiles: z.number().int().positive(),
    maxBytes: z.number().int().positive(),
    redacted: z.boolean()
  }).strict(),
  captureStatus: z.enum(["complete", "partial", "rejected"]),
  omissions: z.array(z.object({ path: relativePath, reason: shortText }).strict())
}).strict();

export const artifactFindingSchema = z.object({
  findingId: id,
  scopeId: id,
  snapshotId: id.nullable(),
  revisionId: id.nullable(),
  seatId: z.enum(["gpt", "claude", "grok"]),
  category: z.enum(["correctness", "security", "reliability", "performance", "maintainability", "architecture", "testing", "documentation", "usability", "other"]),
  severity: z.enum(["critical", "high", "medium", "low", "informational"]),
  status: z.enum(["open", "accepted", "rejected", "mitigated", "needs_evidence", "superseded"]),
  summary: shortText,
  rationale: shortText,
  confidence: z.number().min(0).max(1),
  locations: z.array(z.object({ path: relativePath, startLine: z.number().int().positive().nullable(), endLine: z.number().int().positive().nullable(), symbol: z.string().trim().min(1).max(300).nullable() }).strict()).max(30),
  evidenceRefs: z.array(id).max(30),
  suggestedAction: shortText,
  proposedChangeRef: id.nullable(),
  hypothesisOnly: z.boolean(),
  createdAt: z.string().datetime()
}).strict();

export const collaborationContributionSchema = z.object({
  contributionId: id,
  scopeId: id,
  seatId: z.enum(["gpt", "claude", "grok"]),
  stage: collaborationLoopIdSchema,
  round: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  findingIds: z.array(id).max(100),
  evidenceRefs: z.array(id).max(100),
  position: shortText,
  rationale: shortText,
  assumptions: z.array(shortText).max(30),
  risks: z.array(shortText).max(30),
  confidence: z.number().min(0).max(1),
  proposedRevisionId: id.nullable()
}).strict();

export const challengeRecordSchema = z.object({
  challengeId: id,
  scopeId: id,
  challengerSeatId: z.enum(["gpt", "claude", "grok"]),
  targetContributionId: id,
  targetFindingIds: z.array(id).max(30),
  category: z.enum(["logic", "evidence", "edge_case", "security", "compatibility", "feasibility", "scope", "alternative"]),
  objection: shortText,
  rationale: shortText,
  requestedEvidenceOrCorrection: shortText,
  severity: z.enum(["critical", "high", "medium", "low"]),
  confidence: z.number().min(0).max(1),
  rebuttalRefs: z.array(id).max(20),
  disposition: z.enum(["open", "accepted", "partially_accepted", "rejected_with_evidence", "unresolved"])
}).strict();

export const artifactRevisionSchema = z.object({
  revisionId: id,
  scopeId: id,
  parentRevisionId: id.nullable(),
  sourceSnapshotId: id.nullable(),
  revisionNumber: z.number().int().positive(),
  createdBy: z.enum(["gpt", "claude", "grok", "collaboration_synthesizer"]),
  changedPaths: z.array(relativePath).max(200),
  fileHashes: z.array(z.object({ path: relativePath, beforeSha256: z.string().regex(/^[a-f0-9]{64}$/i).nullable(), afterSha256: z.string().regex(/^[a-f0-9]{64}$/i) }).strict()).max(200),
  patchRef: id,
  patchHash: z.string().regex(/^[a-f0-9]{64}$/i),
  rationale: shortText,
  lineageRefs: z.array(id).max(200),
  createdAt: z.string().datetime(),
  validationState: z.enum(["unvalidated", "valid", "invalid", "blocked"])
}).strict().superRefine((revision, context) => {
  if ((revision.parentRevisionId === null) === (revision.sourceSnapshotId === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["parentRevisionId"], message: "Revision must reference exactly one parent revision or source snapshot." });
  }
});

export const crossReviewRecordSchema = z.object({
  revisionId: id,
  snapshotId: id,
  diffHash: z.string().regex(/^[a-f0-9]{64}$/i),
  seatId: z.enum(["gpt", "claude", "grok"]),
  providerId: shortText,
  modelId: shortText,
  findingIds: z.array(id).max(100),
  acceptedCorrections: z.array(id).max(100),
  unresolvedConcerns: z.array(shortText).max(100),
  confidence: z.number().min(0).max(1),
  reviewStatus: z.enum(["approve", "approve_with_conditions", "changes_requested", "blocked"]),
  reviewedAt: z.string().datetime()
}).strict();

export const seatClaimDraftSchema = z.object({
  statement: shortText,
  rationale: shortText,
  confidence: z.number().min(0).max(1),
  risk: shortText,
  evidenceIds: z.array(z.string().trim().min(1).max(160)).max(3)
}).strict();

export const seatPrivateDraftSchema = z.object({
  stance: shortText,
  summary: shortText,
  claims: z.array(seatClaimDraftSchema).min(2).max(5),
  assumptions: z.array(shortText).min(1).max(4),
  risks: z.array(shortText).min(1).max(4),
  confidence: z.number().min(0).max(1)
}).strict();

export const seatPrivateNoteSchema = z.object({
  noteId: id,
  scopeId: id,
  seatId: z.enum(["gpt", "claude", "grok"]),
  kind: z.enum(["draft_position", "tool_result", "scratch"]),
  body: shortText,
  draft: seatPrivateDraftSchema.nullable(),
  createdAt: z.string().datetime()
}).strict();

export const judgePrivateNoteSchema = z.object({
  noteId: id,
  scopeId: id,
  kind: z.literal("observation"),
  body: shortText,
  createdAt: z.string().datetime()
}).strict();

export const boardEvidenceSchema = z.object({
  evidenceId: id,
  scopeId: id,
  seatId: z.enum(["gpt", "claude", "grok"]).nullable(),
  sourceKind: z.enum(["wikipedia", "reddit", "scholar", "hackernews", "fixture", "tool"]),
  title: shortText,
  excerpt: z.string().trim().min(1).max(800),
  url: z.string().trim().url().max(500).nullable(),
  recordedAt: z.string().datetime()
}).strict();

export const dissentRecordSchema = z.object({
  dissentId: id,
  scopeId: id,
  seatId: z.enum(["gpt", "claude", "grok"]).nullable(),
  subjectId: id,
  statement: shortText
}).strict();

export const collaborationEventPayloadSchemas = {
  "collaboration.project.graph.created": z.object({ graph: projectExecutionGraphSchema }).strict(),
  "collaboration.project.graph.proposed": projectExecutionGraphProposalEventSchema,
  "collaboration.project.execution.transition.recorded": projectExecutionTransitionEventSchema,
  "collaboration.project.milestone.review.recorded": z.object({
    schemaVersion: z.literal(1),
    reviewId: id,
    projectId: id,
    scopeId: id,
    phaseId: id,
    expectedGraphVersion: z.number().int().positive(),
    decision: z.enum(["accept", "reject", "request_changes"]),
    reviewerUserId: z.string().trim().min(3).max(128),
    reviewerSessionId: z.string().uuid(),
    comment: z.string().trim().max(4000),
    recordedAt: z.string().datetime()
  }).strict().superRefine((review, context) => {
    if (review.decision !== "accept" && review.comment.length === 0) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["comment"], message: "Reject and request_changes decisions require a review comment." });
    }
  }),
  "collaboration.project.worker.receipt.recorded": z.object({
    schemaVersion: z.literal(1), projectId: id, taskId: id, dispatchId: id, workerId: shortText,
    attempt: z.number().int().positive().max(10), state: z.enum(["provider_started","artifacts_persisted","verification_passed","completed","failed"]),
    providerId: z.enum(["gpt","claude","grok"]).nullable(),
    artifacts: z.array(z.object({contractId: shortText,artifactRef: shortText,sha256:z.string().regex(/^[a-f0-9]{64}$/i)}).strict()).max(30),
    reason: z.string().trim().max(2000).nullable(), recordedAt: z.string().datetime()
  }).strict(),
  "collaboration.project.autonomy.decision.recorded": z.object({
    schemaVersion: z.literal(1),
    projectId: id,
    scopeId: id,
    decision: projectAutonomyDecisionSchema
  }).strict(),
  "collaboration.scope.proposed": z.object({ scope: engineeringScopeContractSchema }).strict(),
  "collaboration.scope.approved": z.object({ scopeId: id, approvedBy: shortText, approvedAt: z.string().datetime() }).strict(),
  "collaboration.scope.rejected": z.object({ scopeId: id, reason: shortText }).strict(),
  "collaboration.artifact.captured": z.object({ scopeId: id, manifest: artifactManifestSchema }).strict(),
  "collaboration.artifact.capture_failed": z.object({ scopeId: id, reason: shortText }).strict(),
  "collaboration.loop.started": z.object({ scopeId: id, loopId: collaborationLoopIdSchema, round: z.number().int().nonnegative() }).strict(),
  "collaboration.loop.completed": z.object({ scopeId: id, loopId: collaborationLoopIdSchema, round: z.number().int().nonnegative(), completion: z.enum(["completed", "no_progress", "needs_input", "blocked"]) }).strict(),
  "collaboration.loop.failed": z.object({ scopeId: id, loopId: collaborationLoopIdSchema, reason: shortText }).strict(),
  "collaboration.seat.started": z.object({ scopeId: id, snapshotId: id.nullable(), revisionId: id.nullable(), loopId: collaborationLoopIdSchema, round: z.number().int().nonnegative(), seatId: z.enum(["gpt", "claude", "grok"]), attemptId: id }).strict(),
  "collaboration.seat.completed": z.object({ scopeId: id, loopId: collaborationLoopIdSchema, round: z.number().int().nonnegative(), contribution: collaborationContributionSchema }).strict(),
  "collaboration.seat.failed": z.object({ scopeId: id, loopId: collaborationLoopIdSchema, seatId: z.enum(["gpt", "claude", "grok"]), attemptId: id, reason: shortText }).strict(),
  "collaboration.finding.recorded": z.object({ finding: artifactFindingSchema }).strict(),
  "collaboration.challenge.recorded": z.object({ challenge: challengeRecordSchema }).strict(),
  "collaboration.rebuttal.recorded": z.object({ rebuttalId: id, scopeId: id, challengeId: id, seatId: z.enum(["gpt", "claude", "grok"]), response: shortText, disposition: z.enum(["accepted", "partially_accepted", "rejected_with_evidence", "unresolved"]), evidenceRefs: z.array(id).max(30) }).strict(),
  "collaboration.patch.candidate.created": z.object({
    candidate: z.object({
      patchId: id,
      scopeId: id,
      snapshotId: id,
      manifestHash: z.string().regex(/^[a-f0-9]{64}$/i),
      patchHash: z.string().regex(/^[a-f0-9]{64}$/i),
      files: z.array(z.object({
        path: relativePath,
        beforeSha256: z.string().regex(/^[a-f0-9]{64}$/i),
        afterSha256: z.string().regex(/^[a-f0-9]{64}$/i),
        content: z.string().max(2000000)
      }).strict()).min(1).max(100),
      sourceFindingIds: z.array(id).min(1).max(100),
      acceptedChallengeIds: z.array(id).max(100),
      unresolvedChallengeIds: z.array(id).max(100),
      authorSeat: z.enum(["gpt", "claude", "grok"]),
      rationale: shortText,
      executionStatus: z.literal("not_applied"),
      verificationStatus: z.literal("not_run"),
      createdAt: z.string().datetime()
    }).strict()
  }).strict(),
  "collaboration.revision.created": z.object({ revision: artifactRevisionSchema }).strict(),
  "collaboration.cross_review.completed": z.object({ revisionId: id, snapshotId: id, diffHash: z.string().regex(/^[a-f0-9]{64}$/i), reviews: z.array(crossReviewRecordSchema).length(3), handoffEligible: z.boolean(), reason: shortText }).strict(),
  "collaboration.verification.completed": z.object({ revisionId: id, status: z.enum(["passed", "failed", "blocked", "not_run"]), evidenceRefs: z.array(id).max(100), note: shortText }).strict(),
  "collaboration.budget.warning": z.object({ scopeId: id, budget: shortText, consumed: z.number().nonnegative(), limit: z.number().positive() }).strict(),
  "collaboration.stopped": z.object({ scopeId: id, reason: z.enum(["user_cancelled", "policy_stop", "budget_exhausted", "deadline", "provider_failure", "needs_input"]), completedLoops: z.array(collaborationLoopIdSchema), remainingWork: z.array(shortText), handoffEligible: z.boolean() }).strict(),
  "collaboration.completed": z.object({ scopeId: id, sourceRunId: id, finalRevisionId: id.nullable(), handoffEligible: z.boolean(), unresolvedDissent: z.array(shortText), residualRisks: z.array(shortText) }).strict(),
  "collaboration.negotiation.thread.opened": z.object({ thread: negotiationThreadSchema }).strict(),
  "collaboration.negotiation.action.applied": z.object({
    action: negotiationActionSchema,
    previousThreadVersion: z.number().int().nonnegative(),
    nextThread: negotiationThreadSchema
  }).strict().superRefine((event, context) => {
    if (event.action.threadId !== event.nextThread.threadId ||
        event.action.expectedThreadVersion !== event.previousThreadVersion ||
        event.nextThread.version !== event.previousThreadVersion + 1) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["nextThread"], message: "Applied negotiation action must advance the referenced thread by exactly one version." });
    }
    if (event.action.protocolId !== event.nextThread.protocolId ||
        event.action.protocolVersion !== event.nextThread.protocolVersion) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["action"], message: "Negotiation action must use the thread's exact protocol identity and version." });
    }
    if (!event.nextThread.participantSeatIds.includes(event.action.actorSeatId)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["action", "actorSeatId"], message: "Negotiation action actor must be a participant in the thread." });
    }
    if (event.action.basedOnBoardSeq >= event.nextThread.lastEventSeq) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["action", "basedOnBoardSeq"], message: "Negotiation action must be based on a cursor preceding its committed event." });
    }
  }),
  "collaboration.negotiation.action.rejected": z.object({
    threadId: id,
    actorSeatId: z.enum(["gpt", "claude", "grok"]),
    actionKind: negotiationActionKindSchema,
    basedOnThreadVersion: z.number().int().nonnegative(),
    reason: shortText
  }).strict(),
  "collaboration.work.queued": z.object({ item: seatWorkItemSchema }).strict(),
  "collaboration.work.started": z.object({
    workItemId: id,
    leaseId: id,
    workerId: shortText,
    seatId: z.enum(["gpt", "claude", "grok"]),
    attempt: z.number().int().positive(),
    leaseExpiresAt: z.string().datetime(),
    startedAt: z.string().datetime()
  }).strict(),
  "collaboration.work.completed": z.object({
    workItemId: id,
    leaseId: id,
    seatId: z.enum(["gpt", "claude", "grok"]),
    attempt: z.number().int().positive(),
    resultEventIds: z.array(id).max(50),
    completedAt: z.string().datetime()
  }).strict(),
  "collaboration.work.failed": z.object({
    workItemId: id,
    leaseId: id,
    seatId: z.enum(["gpt", "claude", "grok"]),
    attempt: z.number().int().positive(),
    retryable: z.boolean(),
    reason: shortText,
    failedAt: z.string().datetime()
  }).strict(),
  "collaboration.chamber.opened": z.object({
    scopeId: id,
    question: shortText,
    modeId: collaborationModeSchema,
    forgeAuthority: z.literal("none")
  }).strict(),
  "collaboration.chamber.closed": z.object({
    scopeId: id,
    confidenceBand: z.enum(["low", "medium", "high"]),
    claimScore: z.number().min(0).max(1),
    consensus: shortText,
    evidence: shortText,
    dissentIds: z.array(id).max(24)
  }).strict(),
  "collaboration.council.orchestration.bids.recorded": z.object({
    schemaVersion: z.literal(1),
    batchId: z.string().trim().min(1).max(160),
    bids: z.array(z.object({
      seat: z.enum(["model_a", "model_b", "model_c"]),
      move: z.enum(["extend", "branch", "challenge", "concede", "ask_user", "pass"]),
      replyTo: z.string().trim().min(1).max(100),
      urgency: z.number().min(0).max(10),
      why: z.string().trim().min(1).max(1000)
    }).strict()).max(3),
    logIndexes: z.array(z.number().int().nonnegative()).max(3),
    recordedAt: z.string().datetime()
  }).strict().superRefine((event, context) => {
    if (event.bids.length !== event.logIndexes.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["logIndexes"], message: "Every bid must have one matching log index." });
    }
    if (new Set(event.logIndexes).size !== event.logIndexes.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["logIndexes"], message: "Bid log indexes must be unique." });
    }
  }),
  "collaboration.council.orchestration.selection.recorded": z.object({
    schemaVersion: z.literal(1),
    logIndex: z.number().int().nonnegative(),
    bid: z.object({
      seat: z.enum(["model_a", "model_b", "model_c"]),
      move: z.enum(["extend", "branch", "challenge", "concede", "ask_user", "pass"]),
      replyTo: z.string().trim().min(1).max(100),
      urgency: z.number().min(0).max(10),
      why: z.string().trim().min(1).max(1000)
    }).strict(),
    reason: z.string().trim().min(1).max(2000),
    protocolAssigned: z.boolean(),
    recordedAt: z.string().datetime()
  }).strict(),
  "collaboration.council.orchestration.round.reset": z.object({
    schemaVersion: z.literal(1),
    reason: z.enum(["user_interjection", "seat_selection", "judge_release"]),
    recordedAt: z.string().datetime()
  }).strict(),
  "collaboration.council.orchestration.preference.recorded": z.object({
    schemaVersion: z.literal(1),
    preferredSeat: z.enum(["model_a", "model_b", "model_c"]).nullable(),
    recordedAt: z.string().datetime()
  }).strict(),
  "council.loop.blackboard.entry.recorded": z.object({
    schemaVersion: z.literal(1),
    entry: z.object({
      id: z.string().regex(/^b[1-9][0-9]*$/),
      seat: z.string().trim().min(1).max(80),
      text: z.string().trim().min(1).max(4000),
      references: z.array(z.string().trim().min(1).max(160)).max(30),
      timestamp: z.number().int().nonnegative()
    }).strict(),
    recordedAt: z.string().datetime()
  }).strict(),
  "collaboration.council.provider.call.recorded": z.object({
    schemaVersion: z.literal(1),
    callId: z.string().trim().min(8).max(160),
    seatId: z.enum(["architect", "contrarian", "catalyst", "judge"]),
    providerId: z.string().trim().min(1).max(120),
    modelId: z.string().trim().min(1).max(200),
    status: z.enum(["started", "completed", "failed", "interrupted"]),
    attempt: z.number().int().positive(),
    retryOfCallId: z.string().trim().min(8).max(160).nullable(),
    startedAt: z.string().datetime(),
    finishedAt: z.string().datetime().nullable(),
    durationMs: z.number().int().nonnegative().nullable(),
    outputChars: z.number().int().nonnegative().nullable(),
    errorName: z.string().trim().min(1).max(120).nullable(),
    errorCode: z.string().trim().min(1).max(120).nullable()
  }).strict().superRefine((event, context) => {
    const terminal = event.status !== "started";
    if (terminal !== (event.finishedAt !== null && event.durationMs !== null)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["finishedAt"], message: "Only terminal provider-call events require finish time and duration." });
    }
    if (event.status === "completed" && event.outputChars === null) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["outputChars"], message: "Completed provider calls require output length." });
    }
    if ((event.status === "failed" || event.status === "interrupted") !== (event.errorName !== null)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["errorName"], message: "Failed or interrupted calls require an error name." });
    }
  }),
  "collaboration.council.provider.assignments.recorded": z.object({
    schemaVersion: z.literal(1),
    assignments: z.array(z.object({
      seatId: z.enum(["architect", "contrarian", "catalyst", "judge"]),
      providerId: z.string().trim().min(1).max(120),
      modelId: z.string().trim().min(1).max(200)
    }).strict()).length(4).superRefine((assignments, context) => {
      for (const seatId of ["architect", "contrarian", "catalyst", "judge"] as const) {
        if (assignments.filter((item) => item.seatId === seatId).length !== 1) {
          context.addIssue({ code: z.ZodIssueCode.custom, message: "Exactly one provider assignment is required for each Council seat." });
        }
      }
    }),
    recordedAt: z.string().datetime()
  }).strict(),
  "collaboration.council.judge.private.recorded": z.object({ note: judgePrivateNoteSchema }).strict(),
  "collaboration.council.judge.decision.recorded": z.object({
    schemaVersion: z.literal(1),
    decision: judgeDecisionSchema,
    source: z.enum(["deliberation_observer", "user_aside"]),
    recordedAt: z.string().datetime()
  }).strict(),
  "collaboration.seat.private.recorded": z.object({ note: seatPrivateNoteSchema }).strict(),
  "collaboration.conversation.turn.recorded": z.object({
    schemaVersion: z.literal(1),
    turnId: z.string().trim().min(1).max(80),
    actorId: z.enum(["gpt", "claude", "grok", "user"]),
    text: shortText,
    stance: z.string().trim().max(500),
    confidence: z.number().min(0).max(100),
    move: z.enum(["opening", "extend", "branch", "challenge", "concede", "ask_user", "pass"]),
    replyTo: z.string().trim().min(1).max(120),
    urgency: z.number().min(0).max(10).nullable(),
    references: z.array(z.string().trim().min(1).max(160)).max(30)
  }).strict(),
  "collaboration.conversation.dialogue.recorded": z.object({
    schemaVersion: z.literal(1),
    dialogueId: z.string().trim().min(1).max(80),
    actorId: z.enum(["user", "judge"]),
    text: shortText,
    afterTurnId: z.string().trim().min(1).max(120)
  }).strict(),
  "collaboration.evidence.recorded": z.object({ item: boardEvidenceSchema }).strict(),
  "collaboration.dissent.recorded": z.object({ dissent: dissentRecordSchema }).strict()
} satisfies Record<string, z.ZodTypeAny>;

export const collaborationEventTypeSchema = z.enum(Object.keys(collaborationEventPayloadSchemas) as [keyof typeof collaborationEventPayloadSchemas, ...(keyof typeof collaborationEventPayloadSchemas)[]]);

export function validateCollaborationEventPayload(type: string, payload: Record<string, unknown>): boolean {
  const schema = collaborationEventPayloadSchemas[type as keyof typeof collaborationEventPayloadSchemas];
  return schema ? schema.safeParse(payload).success : false;
}

export type EngineeringScopeContract = z.infer<typeof engineeringScopeContractSchema>;
export type ArtifactManifest = z.infer<typeof artifactManifestSchema>;
export type ArtifactFinding = z.infer<typeof artifactFindingSchema>;
export type CollaborationContribution = z.infer<typeof collaborationContributionSchema>;
export type ChallengeRecord = z.infer<typeof challengeRecordSchema>;
export type SeatPrivateNote = z.infer<typeof seatPrivateNoteSchema>;
export type JudgePrivateNote = z.infer<typeof judgePrivateNoteSchema>;
export type SeatPrivateDraft = z.infer<typeof seatPrivateDraftSchema>;
export type BoardEvidence = z.infer<typeof boardEvidenceSchema>;
export type DissentRecord = z.infer<typeof dissentRecordSchema>;
export type ArtifactRevision = z.infer<typeof artifactRevisionSchema>;
export type CrossReviewRecord = z.infer<typeof crossReviewRecordSchema>;