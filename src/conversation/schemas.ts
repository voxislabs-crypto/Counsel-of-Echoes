import { z } from "zod";

export const conversationRecommendationSchema = z.object({
  objective: z.string().min(1).max(500),
  rationale: z.string().min(1).max(2000),
  scope: z.string().min(1).max(1000),
  risks: z.array(z.string().min(1).max(300)).max(6).default([])
});

export const engineeringTaskTypeSchema = z.enum([
  "assessment",
  "audit",
  "plan",
  "implement",
  "prototype",
  "debug",
  "test"
]);

export const messageKindSchema = z.enum([
  "chat",
  "offer",
  "deliberation",
  "interpretation",
  "engineering",
  "orchestration",
  "error"
]);

export const conversationMessageSchema = z.object({
  messageId: z.string().min(1),
  seq: z.number().int().nonnegative(),
  role: z.enum(["user", "assistant"]),
  kind: messageKindSchema,
  content: z.string().min(1).max(8000),
  createdAt: z.string().min(1),
  recommendation: conversationRecommendationSchema.optional(),
  deliberation: z.object({
    runId: z.string().min(1),
    status: z.enum(["running", "completed", "failed"]),
    question: z.string().min(1).max(4000)
  }).optional(),
  route: z.object({
    action: z.enum(["converse", "offer", "deliberate", "needs_question", "research", "engineering", "orchestrate"]),
    reason: z.string().min(1).max(300)
  }).optional(),
  engineering: z.object({
    taskId: z.string().min(1),
    taskType: engineeringTaskTypeSchema,
    status: z.enum(["running", "completed", "failed", "timed_out", "cancelled", "refused"]),
    reason: z.string().min(1).max(300)
  }).optional()
});

export const engineeringRefSchema = z.object({
  taskId: z.string().min(1),
  forgeTaskId: z.string().min(1).optional(),
  taskType: engineeringTaskTypeSchema,
  objective: z.string().min(1).max(4000),
  reason: z.string().min(1).max(300),
  status: z.enum(["running", "completed", "failed", "timed_out", "cancelled", "refused"]),
  startedAt: z.string().min(1),
  completedAt: z.string().min(1).optional(),
  error: z.string().max(500).optional()
});

export const deliberationRefSchema = z.object({
  runId: z.string().min(1),
  question: z.string().min(1).max(4000),
  status: z.enum(["running", "completed", "failed"]),
  startedAt: z.string().min(1),
  completedAt: z.string().min(1).optional(),
  error: z.string().max(500).optional(),
  incorporatedAt: z.string().min(1).optional()
});

export const conversationEventTypeSchema = z.enum([
  "conversation.created",
  "message.accepted",
  "provider.started",
  "provider.completed",
  "provider.failed",
  "route.decided",
  "intelligence.planned",
  "deliberation.offered",
  "deliberation.started",
  "deliberation.completed",
  "deliberation.failed",
  "deliberation.unavailable",
  "engineering.handoff.prepared",
  "engineering.requested",
  "engineering.refused",
  "engineering.completed",
  "engineering.failed",
  "context.assembled",
  "context.folded",
  "context.trimmed",
  "research.gathered",
  "research.unavailable",
  "blackboard.offered",
  "blackboard.started",
  "blackboard.completed",
  "blackboard.failed"
]);

export const conversationEventSchema = z.object({
  eventId: z.string().min(1),
  seq: z.number().int().nonnegative(),
  ts: z.string().min(1),
  type: conversationEventTypeSchema,
  payload: z.record(z.string(), z.unknown())
});

export const pendingDeliberationSchema = z.object({
  question: z.string().min(10).max(4000),
  reason: z.string().min(1).max(300),
  offeredAt: z.string().min(1),
  research: z.boolean().optional(),
  /** Absent on older records. Those confirmations still convene the chamber. */
  kind: z.enum(["chamber", "blackboard"]).default("chamber")
});

export const orchestrationRefSchema = z.object({
  runId: z.string().min(1),
  objective: z.string().min(1).max(4000),
  status: z.enum(["running", "completed", "failed"]),
  startedAt: z.string().min(1),
  completedAt: z.string().min(1).optional(),
  error: z.string().max(500).optional(),
  summary: z.string().max(4000).optional()
});

export const conversationRecordSchema = z.object({
  schemaVersion: z.literal(1),
  conversationId: z.string().uuid(),
  title: z.string().min(1).max(80),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  metadata: z.record(z.string().max(40), z.string().max(200)),
  summary: z.string().max(2000),
  summaryThroughSeq: z.number().int().nonnegative().nullable(),
  pendingDeliberation: pendingDeliberationSchema.nullable(),
  messages: z.array(conversationMessageSchema).superRefine((messages, context) => {
    messages.forEach((message, index) => {
      if (message.seq !== index) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "message seq must follow storage order",
          path: [index, "seq"]
        });
      }
    });
  }),
  deliberations: z.array(deliberationRefSchema),
  engineering: z.array(engineeringRefSchema).default([]),
  orchestrations: z.array(orchestrationRefSchema).default([]),
  events: z.array(conversationEventSchema)
});

export const conversationSummarySchema = z.object({
  conversationId: z.string().uuid(),
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  messageCount: z.number().int().nonnegative(),
  running: z.number().int().nonnegative()
});

export type ConversationRecommendation = z.infer<typeof conversationRecommendationSchema>;
export type ConversationMessage = z.infer<typeof conversationMessageSchema>;
export type DeliberationRef = z.infer<typeof deliberationRefSchema>;
export type ConversationEvent = z.infer<typeof conversationEventSchema>;
export type ConversationEventType = z.infer<typeof conversationEventTypeSchema>;
export type ConversationRecord = z.infer<typeof conversationRecordSchema>;
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;
export type PendingDeliberation = z.infer<typeof pendingDeliberationSchema>;
export type EngineeringRef = z.infer<typeof engineeringRefSchema>;
export type OrchestrationRef = z.infer<typeof orchestrationRefSchema>;
