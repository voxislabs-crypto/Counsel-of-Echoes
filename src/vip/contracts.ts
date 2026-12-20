import { z } from "zod";

export const vipVersion = "1.0" as const;
export const VIP_MAX_MESSAGE_TTL_MS = 600000;
export const VIP_MAX_CLOCK_SKEW_MS = 30000;
export const VIP_IDEMPOTENCY_RETENTION_MS = 86400000;
export const vipSystems = ["voxis", "coe"] as const;
export const vipOperations = ["system.describe", "system.health", "task.submit", "task.get", "task.cancel", "event.stream"] as const;
export const vipReviewDimensions = ["evidence_completeness", "provenance_integrity", "contradiction_visibility", "identity_consistency", "degradation_accounting", "shadow_boundary"] as const;
export const vipSeatIds = ["gpt", "claude", "grok"] as const;

const identifier = z.string().trim().min(1).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]*$/);
const boundedText = (max: number) => z.string().trim().min(1).max(max);
const timestamp = z.string().datetime({ offset: true });

export const vipScopeSchema = z.object({
  resourceType: z.enum(["cognitive_observation_batch", "cognitive_context_packet"]),
  resourceRef: identifier,
  purpose: z.literal("shadow_review"),
  readOnly: z.literal(true)
}).strict();

export const vipEvidenceDescriptorSchema = z.object({
  packetId: identifier,
  packetType: z.literal("cognitive_context_packet"),
  schemaVersion: boundedText(32),
  scopeRef: identifier,
  reference: identifier
}).strict();

export const vipSeatAssignmentsSchema = z.object({
  gpt: boundedText(1000).optional(),
  claude: boundedText(1000).optional(),
  grok: boundedText(1000).optional()
}).strict();

export const vipTaskGetPayloadSchema = z.object({ taskId: identifier }).strict();
export const vipTaskCancelPayloadSchema = z.object({
  taskId: identifier,
  reason: boundedText(500).optional()
}).strict();

export const vipCapabilitySchema = z.object({
  capability: z.enum(["shadow_review"]),
  version: boundedText(32),
  available: z.boolean()
}).strict();

export const vipSystemDescribePayloadSchema = z.object({
  systemId: z.literal("coe"),
  protocolVersions: z.array(z.literal(vipVersion)).min(1).max(1),
  capabilities: z.array(vipCapabilitySchema).max(10)
}).strict();

export const vipSystemHealthPayloadSchema = z.object({
  systemId: z.literal("coe"),
  status: z.enum(["healthy", "degraded", "unavailable"]),
  checkedAt: timestamp,
  readiness: z.object({
    acceptingTasks: z.boolean(),
    providersAvailable: z.boolean()
  }).strict(),
  degradedComponents: z.array(z.object({
    componentId: identifier,
    reason: boundedText(500)
  }).strict()).max(20)
}).strict();

export const vipErrorCodes = [
  "VIP_INVALID_ENVELOPE", "VIP_UNSUPPORTED_VERSION", "VIP_AUTHENTICATION_FAILED",
  "VIP_AUTHORIZATION_DENIED", "VIP_SCOPE_INVALID", "VIP_PAYLOAD_TOO_LARGE",
  "VIP_IDEMPOTENCY_CONFLICT", "VIP_TASK_NOT_FOUND", "VIP_TASK_EXPIRED",
  "VIP_TASK_CANCELLED", "VIP_CAPABILITY_UNAVAILABLE", "VIP_RATE_LIMITED",
  "VIP_UPSTREAM_UNAVAILABLE", "VIP_INTERNAL_ERROR"
] as const;

export const vipTaskSnapshotSchema = z.object({
  status: z.enum(["queued", "running", "completed", "partial", "failed", "cancelled"]),
  createdAt: timestamp,
  updatedAt: timestamp,
  result: z.unknown().optional(),
  error: z.object({
    code: z.enum(vipErrorCodes),
    message: boundedText(500),
    retryable: z.boolean()
  }).strict().optional()
}).strict().superRefine((snapshot, context) => {
  if (Date.parse(snapshot.updatedAt) < Date.parse(snapshot.createdAt)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Task snapshot updatedAt cannot precede createdAt." });
  }
  if (["completed", "partial"].includes(snapshot.status) && snapshot.result === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Completed task snapshots require a result." });
  }
  if (snapshot.status === "failed" && snapshot.error === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Failed task snapshots require a typed error." });
  }
});

export const vipTaskEventPayloadSchema = z.object({
  eventId: identifier,
  taskId: identifier,
  sequence: z.number().int().min(1),
  eventType: z.enum(["task.accepted", "task.started", "task.progress", "task.snapshot", "task.cancel_requested", "task.completed", "task.partial", "task.failed", "task.cancelled"]),
  occurredAt: timestamp,
  progress: z.number().min(0).max(1).optional(),
  message: z.string().max(500).optional(),
  snapshot: vipTaskSnapshotSchema.optional(),
  result: z.unknown().optional(),
  error: z.object({
    code: z.enum(vipErrorCodes),
    message: boundedText(500),
    retryable: z.boolean()
  }).strict().optional()
}).strict().superRefine((event, context) => {
  if (event.eventType === "task.progress" && event.progress === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "task.progress requires progress." });
  }
  if (["task.completed", "task.partial"].includes(event.eventType) && event.result === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Completed events require a result." });
  }
  if (event.eventType === "task.failed" && event.error === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "task.failed requires a typed error." });
  }
  if (event.eventType === "task.snapshot" && event.snapshot === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "task.snapshot requires a snapshot." });
  }
});

export const vipErrorEnvelopeSchema = z.object({
  protocol: z.literal("vip"),
  version: z.literal(vipVersion),
  messageId: identifier,
  correlationId: identifier,
  createdAt: timestamp,
  sender: z.enum(vipSystems),
  recipient: z.enum(vipSystems),
  error: z.object({
    code: z.enum(vipErrorCodes),
    message: boundedText(500),
    retryable: z.boolean(),
    retryAfterMs: z.number().int().min(1).max(600000).optional()
  }).strict()
}).strict().superRefine((error, context) => {
  if (error.sender === error.recipient) context.addIssue({ code: z.ZodIssueCode.custom, message: "Error sender and recipient must differ." });
});

export const vipShadowReviewTaskSchema = z.object({
  taskId: identifier,
  kind: z.literal("shadow_review"),
  objective: z.string().trim().min(10).max(1000),
  evidence: vipEvidenceDescriptorSchema,
  reviewDimensions: z.array(z.enum(vipReviewDimensions)).min(1).max(6),
  seatAssignments: vipSeatAssignmentsSchema.default({}),
  budgets: z.object({
    maxContextChars: z.number().int().min(256).max(12000),
    maxOutputChars: z.number().int().min(256).max(12000),
    deadlineMs: z.number().int().min(1000).max(600000)
  }).strict(),
  outputContract: z.literal("vip.shadow_review.result/1.0")
}).strict();

export const vipEnvelopeSchema = z.object({
  protocol: z.literal("vip"),
  version: z.literal(vipVersion),
  messageId: identifier,
  correlationId: identifier,
  idempotencyKey: identifier.optional(),
  createdAt: timestamp,
  expiresAt: timestamp,
  sender: z.enum(vipSystems),
  recipient: z.enum(vipSystems),
  operation: z.enum(vipOperations),
  mode: z.enum(["standard", "shadow_review"]),
  scope: vipScopeSchema,
  payload: z.record(z.string(), z.unknown()),
  trace: z.object({ traceId: identifier.optional(), spanId: identifier.optional() }).strict().optional()
}).strict().superRefine((message, context) => {
  if (message.sender === message.recipient) context.addIssue({ code: z.ZodIssueCode.custom, message: "Sender and recipient must differ." });
  const coeToVoxis = ["system.describe", "system.health", "event.stream"].includes(message.operation);
  const expectedSender = coeToVoxis ? "coe" : "voxis";
  const expectedRecipient = coeToVoxis ? "voxis" : "coe";
  if (message.sender !== expectedSender || message.recipient !== expectedRecipient) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Operation is not permitted in this system direction." });
  }
  const created = Date.parse(message.createdAt);
  const expires = Date.parse(message.expiresAt);
  if (expires <= created) context.addIssue({ code: z.ZodIssueCode.custom, message: "expiresAt must be later than createdAt." });
  if (expires - created > VIP_MAX_MESSAGE_TTL_MS) context.addIssue({ code: z.ZodIssueCode.custom, message: "Message TTL cannot exceed ten minutes." });
  if (message.operation === "task.submit") {
    if (!message.idempotencyKey) context.addIssue({ code: z.ZodIssueCode.custom, message: "task.submit requires idempotencyKey." });
    if (message.mode !== "shadow_review") context.addIssue({ code: z.ZodIssueCode.custom, message: "task.submit requires shadow_review mode." });
    const taskPayload = vipShadowReviewTaskSchema.safeParse(message.payload);
    if (!taskPayload.success) context.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid shadow_review task payload.", path: ["payload"] });
    else if (taskPayload.data.evidence.scopeRef !== message.scope.resourceRef) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Evidence scopeRef must match the authorized scope resource reference.", path: ["payload", "evidence", "scopeRef"] });
    }
  } else {
    if (message.idempotencyKey !== undefined) context.addIssue({ code: z.ZodIssueCode.custom, message: "idempotencyKey is only valid for task.submit." });
    const payloadSchemas = {
      "system.describe": vipSystemDescribePayloadSchema,
      "system.health": vipSystemHealthPayloadSchema,
      "task.get": vipTaskGetPayloadSchema,
      "task.cancel": vipTaskCancelPayloadSchema,
      "event.stream": vipTaskEventPayloadSchema
    } as const;
    const payloadSchema = payloadSchemas[message.operation];
    if (payloadSchema && !payloadSchema.safeParse(message.payload).success) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid operation payload.", path: ["payload"] });
    }
    if (message.operation === "event.stream") {
      const parsedEvent = vipTaskEventPayloadSchema.safeParse(message.payload);
      if (parsedEvent.success && ["task.completed", "task.partial"].includes(parsedEvent.data.eventType)) {
        const eventResult = vipShadowReviewResultSchema.safeParse(parsedEvent.data.result);
        if (!eventResult.success) context.addIssue({ code: z.ZodIssueCode.custom, message: "Event result does not satisfy the Shadow Review result contract.", path: ["payload", "result"] });
        else if (eventResult.data.taskId !== parsedEvent.data.taskId || eventResult.data.correlationId !== message.correlationId ||
          eventResult.data.status !== parsedEvent.data.eventType.replace("task.", "")) {
          context.addIssue({ code: z.ZodIssueCode.custom, message: "Event result task/correlation/status does not match the envelope.", path: ["payload", "result"] });
        }
      }
      if (parsedEvent.success && parsedEvent.data.eventType === "task.snapshot" && parsedEvent.data.snapshot?.result !== undefined) {
        const snapshotResult = vipShadowReviewResultSchema.safeParse(parsedEvent.data.snapshot.result);
        if (!snapshotResult.success || snapshotResult.data.taskId !== parsedEvent.data.taskId ||
          snapshotResult.data.correlationId !== message.correlationId || snapshotResult.data.status !== parsedEvent.data.snapshot.status) {
          context.addIssue({ code: z.ZodIssueCode.custom, message: "Snapshot result does not match the task/correlation/status contract.", path: ["payload", "snapshot", "result"] });
        }
      }
    }
    if (["system.describe", "system.health", "event.stream"].includes(message.operation) && message.mode !== "standard") {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "System and event messages require standard mode." });
    }
  }
});

export const vipAuthenticatedMessageSchema = z.object({
  message: vipEnvelopeSchema,
  authenticatedPrincipal: z.enum(vipSystems)
}).strict().superRefine(({ message, authenticatedPrincipal }, context) => {
  if (message.sender !== authenticatedPrincipal) context.addIssue({ code: z.ZodIssueCode.custom, message: "Envelope sender does not match authenticated principal.", path: ["message", "sender"] });
});

export const vipFindingSchema = z.object({
  findingId: identifier,
  dimension: z.enum(vipReviewDimensions),
  statement: boundedText(2000),
  evidenceRefs: z.array(identifier).max(20),
  confidence: z.number().min(0).max(1),
  limitation: z.string().max(1000).optional()
}).strict();

export const vipContradictionSchema = z.object({
  contradictionId: identifier,
  leftEvidenceRef: identifier,
  rightEvidenceRef: identifier,
  description: boundedText(1500),
  adjudication: z.enum(["unadjudicated", "confirmed", "resolved", "not_a_conflict"])
}).strict();

export const vipSeatOutputSchema = z.object({
  seatId: z.enum(vipSeatIds),
  summary: boundedText(3000),
  findingIds: z.array(identifier).max(30),
  limitations: z.array(boundedText(500)).max(10)
}).strict();

export const vipShadowReviewResultSchema = z.object({
  contract: z.literal("vip.shadow_review.result/1.0"),
  taskId: identifier,
  correlationId: identifier,
  status: z.enum(["completed", "partial", "failed", "cancelled"]),
  findings: z.array(vipFindingSchema).max(100),
  contradictions: z.array(vipContradictionSchema).max(50),
  seatOutputs: z.array(vipSeatOutputSchema).max(3),
  disagreements: z.array(boundedText(1500)).max(30),
  recommendations: z.array(boundedText(1500)).max(30),
  degradedComponents: z.array(z.object({ componentId: identifier, reason: boundedText(500) }).strict()).max(20),
  limitations: z.array(boundedText(500)).max(30),
  startedAt: timestamp,
  completedAt: timestamp,
  authority: z.object({
    classification: z.literal("advisory_only"),
    voting: z.literal(false),
    mayMutateVoxis: z.literal(false),
    mayInvokeForge: z.literal(false)
  }).strict()
}).strict().superRefine((result, context) => {
  if (Date.parse(result.completedAt) < Date.parse(result.startedAt)) context.addIssue({ code: z.ZodIssueCode.custom, message: "completedAt cannot precede startedAt." });
  const seats = result.seatOutputs.map((item) => item.seatId);
  if (new Set(seats).size !== seats.length) context.addIssue({ code: z.ZodIssueCode.custom, message: "Duplicate seat output." });
  if (result.status === "completed" && new Set(seats).size !== 3) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "A completed result must contain exactly the three deliberative seat outputs." });
  }
  const findingIds = result.findings.map((item) => item.findingId);
  if (new Set(findingIds).size !== findingIds.length) context.addIssue({ code: z.ZodIssueCode.custom, message: "Duplicate finding ID." });
});

export function validateVipMessage(message: unknown, authenticatedPrincipal: "voxis" | "coe") {
  return vipAuthenticatedMessageSchema.parse({ message, authenticatedPrincipal });
}

export function validateVipMessageAt(message: unknown, authenticatedPrincipal: "voxis" | "coe", nowMs = Date.now()) {
  const parsed = validateVipMessage(message, authenticatedPrincipal);
  const createdAt = Date.parse(parsed.message.createdAt);
  const expiresAt = Date.parse(parsed.message.expiresAt);
  if (createdAt > nowMs + VIP_MAX_CLOCK_SKEW_MS) throw new Error("VIP_INVALID_ENVELOPE: createdAt exceeds the allowed 30-second clock skew.");
  if (expiresAt <= nowMs) throw new Error("VIP_TASK_EXPIRED: message has expired.");
  return parsed;
}

export type VipEnvelope = z.infer<typeof vipEnvelopeSchema>;
export type VipScope = z.infer<typeof vipScopeSchema>;
export type VipShadowReviewTask = z.infer<typeof vipShadowReviewTaskSchema>;
export type VipShadowReviewResult = z.infer<typeof vipShadowReviewResultSchema>;
