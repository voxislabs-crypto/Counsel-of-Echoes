import { z } from "zod";
import { councilSeatIds } from "../providers/seatBindings.js";
import type { CouncilEvent } from "../core/schemas.js";

const id = z.string().trim().min(8).max(160);
const text = (max: number) => z.string().trim().min(1).max(max);
const seatIdSchema = z.enum(councilSeatIds);

export const collaborationModeSchema = z.enum([
  "engineering_council",
  "conversational_round_table",
  "voxis_reflection",
  "research_deliberation",
  "council_chamber"
]);

export const collaborationSubjectKindSchema = z.enum([
  "claim",
  "finding",
  "contribution",
  "challenge",
  "question",
  "artifact_snapshot",
  "artifact_revision",
  "candidate_patch",
  "decision"
]);

export const collaborationSubjectRefSchema = z.object({
  kind: collaborationSubjectKindSchema,
  id,
  revision: z.number().int().nonnegative().nullable().default(null)
}).strict();

export const negotiationThreadStatusSchema = z.enum([
  "open",
  "awaiting_response",
  "awaiting_evidence",
  "under_review",
  "resolved",
  "unresolved",
  "cancelled"
]);

export const negotiationThreadSchema = z.object({
  schemaVersion: z.literal(1),
  threadId: id,
  runId: id,
  scopeId: id,
  protocolId: text(100),
  protocolVersion: text(40),
  modeId: collaborationModeSchema,
  subject: collaborationSubjectRefSchema,
  participantSeatIds: z.array(seatIdSchema).min(2).max(3),
  openedBySeatId: seatIdSchema.nullable(),
  responsibleSeatId: seatIdSchema.nullable(),
  expectedResponderSeatId: seatIdSchema.nullable(),
  status: negotiationThreadStatusSchema,
  exchangeCount: z.number().int().nonnegative().max(40),
  maxExchanges: z.number().int().min(1).max(40),
  version: z.number().int().nonnegative(),
  lastEventSeq: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime()
}).strict().superRefine((thread, context) => {
  if (new Set(thread.participantSeatIds).size !== thread.participantSeatIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["participantSeatIds"], message: "Negotiation participants must be unique." });
  }
  for (const [field, seatId] of [
    ["openedBySeatId", thread.openedBySeatId],
    ["responsibleSeatId", thread.responsibleSeatId],
    ["expectedResponderSeatId", thread.expectedResponderSeatId]
  ] as const) {
    if (seatId && !thread.participantSeatIds.includes(seatId)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: "Thread seat references must name a participant." });
    }
  }
  if (thread.exchangeCount > thread.maxExchanges) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["exchangeCount"], message: "Negotiation thread exceeds its exchange limit." });
  }
  if (thread.updatedAt < thread.createdAt) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["updatedAt"], message: "Thread update time cannot precede creation." });
  }
});

export const negotiationActionKindSchema = z.enum([
  "propose",
  "question",
  "challenge",
  "answer",
  "rebut",
  "request_evidence",
  "revise",
  "endorse",
  "accept",
  "reject_with_evidence",
  "withdraw",
  "mark_unresolved"
]);

export const negotiationPositionSchema = z.enum([
  "support",
  "qualified_support",
  "disagree",
  "abstain"
]);

export const negotiationActionProposalSchema = z.object({
  schemaVersion: z.literal(1),
  threadId: id,
  protocolId: text(100),
  protocolVersion: text(40),
  actorSeatId: seatIdSchema,
  kind: negotiationActionKindSchema,
  subject: collaborationSubjectRefSchema,
  targetActionId: id.nullable().default(null),
  body: text(6000),
  rationale: text(6000),
  evidenceRefs: z.array(id).max(40),
  position: negotiationPositionSchema.nullable().default(null),
  confidence: z.number().min(0).max(1),
  expectedThreadVersion: z.number().int().nonnegative(),
  basedOnBoardSeq: z.number().int().nonnegative()
}).strict();

export const negotiationActionSchema = negotiationActionProposalSchema.extend({
  actionId: id,
  createdAt: z.string().datetime()
}).strict();

export const seatWorkKindSchema = z.enum([
  "independent_review",
  "research",
  "answer_question",
  "answer_challenge",
  "evaluate_evidence",
  "review_revision",
  "improve_proposal",
  "investigate_dependency",
  "prepare_synthesis"
]);

export const seatWorkReasonSchema = z.enum([
  "initial_assignment",
  "question_received",
  "challenge_received",
  "material_evidence_added",
  "artifact_revision_created",
  "dependency_changed",
  "protocol_transition",
  "user_directive",
  "recovery"
]);

export const seatWorkStatusSchema = z.enum([
  "queued",
  "leased",
  "completed",
  "failed",
  "cancelled",
  "superseded"
]);

export const seatWorkItemSchema = z.object({
  schemaVersion: z.literal(1),
  workItemId: id,
  runId: id,
  scopeId: id,
  seatId: seatIdSchema,
  kind: seatWorkKindSchema,
  reason: seatWorkReasonSchema,
  sourceEventId: id,
  threadId: id.nullable(),
  subjectRefs: z.array(collaborationSubjectRefSchema).max(30),
  readAfterSeq: z.number().int().nonnegative(),
  expectedOutputContractId: text(120),
  priority: z.number().int().min(0).max(100),
  dedupeKey: text(200),
  dependsOnWorkItemIds: z.array(id).max(30),
  attemptCount: z.number().int().nonnegative().max(10),
  maxAttempts: z.number().int().min(1).max(10),
  status: seatWorkStatusSchema,
  queuedAt: z.string().datetime(),
  notBefore: z.string().datetime().nullable(),
  expiresAt: z.string().datetime().nullable()
}).strict().superRefine((item, context) => {
  if (item.attemptCount > item.maxAttempts) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["attemptCount"], message: "Work item attempts exceed the configured maximum." });
  }
  if (item.expiresAt && item.expiresAt < item.queuedAt) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["expiresAt"], message: "Work item expiry cannot precede queue time." });
  }
  if (new Set(item.dependsOnWorkItemIds).size !== item.dependsOnWorkItemIds.length ||
      item.dependsOnWorkItemIds.includes(item.workItemId)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["dependsOnWorkItemIds"], message: "Work dependencies must be unique and cannot reference the item itself." });
  }
});

export const seatWorkLeaseSchema = z.object({
  schemaVersion: z.literal(1),
  leaseId: id,
  workerId: text(120),
  workItem: seatWorkItemSchema,
  attempt: z.number().int().positive().max(10),
  leasedAt: z.string().datetime(),
  leaseExpiresAt: z.string().datetime()
}).strict().superRefine((lease, context) => {
  if (lease.workItem.status !== "leased" || lease.workItem.attemptCount !== lease.attempt) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["workItem"], message: "Lease must reference a leased work item at the same attempt number." });
  }
  if (lease.leaseExpiresAt <= lease.leasedAt) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["leaseExpiresAt"], message: "Lease expiry must follow its start time." });
  }
});

export const collaborationWakeNoticeSchema = z.object({
  schemaVersion: z.literal(1),
  runId: id,
  eventId: id,
  committedSeq: z.number().int().nonnegative(),
  publishedAt: z.string().datetime()
}).strict();

export const collaborationBoardCursorSchema = z.object({
  runId: id,
  seq: z.number().int().nonnegative()
}).strict();

export const collaborationBoardSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  runId: id,
  scopeId: id,
  cursor: collaborationBoardCursorSchema,
  boardVersion: z.number().int().nonnegative(),
  capturedAt: z.string().datetime(),
  negotiationThreads: z.array(negotiationThreadSchema).max(500),
  queuedWorkItems: z.array(seatWorkItemSchema).max(500),
  contributionRefs: z.array(id).max(1000),
  findingRefs: z.array(id).max(1000),
  revisionRefs: z.array(id).max(500)
}).strict().superRefine((snapshot, context) => {
  if (snapshot.cursor.runId !== snapshot.runId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["cursor", "runId"], message: "Snapshot cursor must belong to the same run." });
  }
  if (snapshot.negotiationThreads.some((thread) => thread.runId !== snapshot.runId || thread.scopeId !== snapshot.scopeId)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["negotiationThreads"], message: "Snapshot threads must belong to the snapshot run and scope." });
  }
  if (snapshot.negotiationThreads.some((thread) => thread.lastEventSeq > snapshot.cursor.seq)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["negotiationThreads"], message: "Snapshot cannot include a thread newer than its event cursor." });
  }
  if (snapshot.queuedWorkItems.some((item) => item.runId !== snapshot.runId || item.scopeId !== snapshot.scopeId)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["queuedWorkItems"], message: "Snapshot work items must belong to the snapshot run and scope." });
  }
  if (snapshot.queuedWorkItems.some((item) => item.readAfterSeq > snapshot.cursor.seq)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["queuedWorkItems"], message: "Snapshot cannot include work that requires a future event cursor." });
  }
});

export type NegotiationThread = z.infer<typeof negotiationThreadSchema>;
export type NegotiationActionProposal = z.infer<typeof negotiationActionProposalSchema>;
export type NegotiationActionKind = z.infer<typeof negotiationActionKindSchema>;
export type NegotiationAction = z.infer<typeof negotiationActionSchema>;
export type SeatWorkItem = z.infer<typeof seatWorkItemSchema>;
export type SeatWorkLease = z.infer<typeof seatWorkLeaseSchema>;
export type CollaborationWakeNotice = z.infer<typeof collaborationWakeNoticeSchema>;
export type CollaborationBoardCursor = z.infer<typeof collaborationBoardCursorSchema>;
export type CollaborationBoardSnapshot = z.infer<typeof collaborationBoardSnapshotSchema>;

export type CollaborationEventInput = {
  type: CouncilEvent["type"] & `collaboration.${string}`;
  payload: Record<string, unknown>;
  agentId?: CouncilEvent["agentId"];
};

export type CollaborationAppendRequest = {
  runId: string;
  expectedLastSeq?: number;
  idempotencyKey: string;
  event: CollaborationEventInput;
};

export type CollaborationAppendReceipt = {
  event: CouncilEvent;
  cursor: CollaborationBoardCursor;
  duplicate: boolean;
};

export type CollaborationEventPage = {
  events: CouncilEvent[];
  cursor: CollaborationBoardCursor;
  hasMore: boolean;
  nextSeq: number | null;
};

export interface CollaborationBlackboard {
  readSnapshot(input: { runId: string; afterSeq?: number }): Promise<CollaborationBoardSnapshot>;
  readEvents(input: { runId: string; afterSeq: number; limit: number }): Promise<CollaborationEventPage>;
  append(input: CollaborationAppendRequest): Promise<CollaborationAppendReceipt>;
}

export type ConversationalTurnInput = {
  turnId: string;
  actorId: "gpt" | "claude" | "grok" | "user";
  text: string;
  stance: string;
  confidence: number;
  move: "opening" | "extend" | "branch" | "challenge" | "concede" | "ask_user" | "pass";
  replyTo: string;
  urgency: number | null;
  references: string[];
};

export type ConversationalTurnRecord = ConversationalTurnInput & { eventId: string; seq: number };

export type ConversationalCouncilWorkspace = {
  schemaVersion: 1;
  runId: string;
  cursor: CollaborationBoardCursor;
  objective: string;
  status: string;
  turns: ConversationalTurnRecord[];
  dialogue: ConversationalDialogueRecord[];
};

export type ConversationalDialogueInput = {
  dialogueId: string;
  actorId: "user" | "judge";
  text: string;
  afterTurnId: string;
};

export type ConversationalDialogueRecord = ConversationalDialogueInput & { eventId: string; seq: number };

export type JudgeDecisionRecordInput = {
  decision: import("../councilLoop/judgeDecision.js").JudgeDecision;
  source: "deliberation_observer" | "user_aside";
  recordedAt?: string;
};

export type JudgePrivateNoteInput = {
  noteId: string;
  scopeId: string;
  kind: "observation";
  body: string;
  createdAt: string;
};

export interface ConversationalBlackboard {
  appendTurn(input: { runId: string; turn: ConversationalTurnInput }): Promise<CollaborationAppendReceipt>;
  appendDialogue(input: { runId: string; dialogue: ConversationalDialogueInput }): Promise<CollaborationAppendReceipt>;
  readConversationalWorkspace(input: { runId: string }): Promise<ConversationalCouncilWorkspace>;
  appendJudgeDecision(input: { runId: string; record: JudgeDecisionRecordInput }): Promise<CollaborationAppendReceipt>;
  appendSeatPrivateNote(input: { runId: string; note: import("./collaborationSchemas.js").SeatPrivateNote }): Promise<CollaborationAppendReceipt>;
  appendJudgePrivateNote(input: { runId: string; note: JudgePrivateNoteInput }): Promise<CollaborationAppendReceipt>;
  readSeatPrivateNotes(input: { runId: string; seatId: (typeof councilSeatIds)[number]; requesterSeatId: (typeof councilSeatIds)[number] }): Promise<import("./collaborationSchemas.js").SeatPrivateNote[]>;
  readJudgePrivateNotes(input: { runId: string; access: "judge_audit" }): Promise<JudgePrivateNoteInput[]>;
  readJudgeDecisions(input: { runId: string; access: "judge_audit" }): Promise<JudgeDecisionRecordInput[]>;
}

export interface CollaborationNotificationPort {
  publish(notice: CollaborationWakeNotice): Promise<void>;
  subscribe(listener: (notice: CollaborationWakeNotice) => void): () => void;
}

export interface CollaborationWorkQueue {
  enqueue(items: SeatWorkItem[]): Promise<{
    acceptedWorkItemIds: string[];
    duplicateWorkItemIds: string[];
  }>;
  claimNext(input: {
    workerId: string;
    eligibleSeatIds?: Array<(typeof councilSeatIds)[number]>;
    now: string;
    leaseDurationMs: number;
  }): Promise<SeatWorkLease | null>;
  acknowledge(input: {
    leaseId: string;
    resultEventIds: string[];
    acknowledgedAt: string;
  }): Promise<void>;
  fail(input: {
    leaseId: string;
    reason: string;
    retryable: boolean;
    retryAt?: string | null;
  }): Promise<void>;
}

export type ProtocolCheck = {
  accepted: boolean;
  reason: string;
};

export type NegotiationStateForSeat = {
  thread: NegotiationThread;
  seatId: (typeof councilSeatIds)[number];
  boardCursor: CollaborationBoardCursor;
  priorActions: NegotiationAction[];
};

export type ProtocolTransitionResult = {
  accepted: boolean;
  reason: string;
  nextThread: NegotiationThread | null;
};

export interface NegotiationProtocol {
  readonly protocolId: string;
  readonly version: string;
  canOpen(input: { modeId: z.infer<typeof collaborationModeSchema>; subject: z.infer<typeof collaborationSubjectRefSchema> }): ProtocolCheck;
  eligibleActions(input: NegotiationStateForSeat): readonly z.infer<typeof negotiationActionKindSchema>[];
  applyAction(input: {
    thread: NegotiationThread;
    action: NegotiationAction;
    currentBoardSeq: number;
  }): ProtocolTransitionResult;
}

export type NegotiationSeatTask = {
  protocolId: string;
  protocolVersion: string;
  thread: NegotiationThread;
  workItem: SeatWorkItem;
  boardSnapshot: CollaborationBoardSnapshot;
  allowedActions: readonly z.infer<typeof negotiationActionKindSchema>[];
};

export interface NegotiationProtocolAdapter {
  readonly protocolId: string;
  readonly version: string;
  prepareTask(input: NegotiationSeatTask): { instructions: string; outputContractId: string };
  parseResponse(raw: string, input: NegotiationSeatTask): NegotiationActionProposal;
}

export interface ReactiveCollaborationScheduler {
  planFromEvent(input: {
    runId: string;
    event: CouncilEvent;
    snapshot: CollaborationBoardSnapshot;
  }): Promise<SeatWorkItem[]>;
}
