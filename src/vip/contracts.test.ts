import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import testCase from "node:test";
import {
  validateVipMessage,
  validateVipMessageAt,
  VIP_MAX_MESSAGE_TTL_MS,
  VIP_MAX_CLOCK_SKEW_MS,
  VIP_IDEMPOTENCY_RETENTION_MS,
  vipEnvelopeSchema,
  vipErrorEnvelopeSchema,
  vipShadowReviewResultSchema,
  vipShadowReviewTaskSchema
} from "./contracts.js";

const task = {
  taskId: "shadow-task-0001",
  kind: "shadow_review",
  objective: "Review cognitive evidence provenance and identity consistency.",
  evidence: {
    packetId: "packet-0001",
    packetType: "cognitive_context_packet",
    schemaVersion: "0.1.0",
    scopeRef: "observation-batch-0001",
    reference: "voxis:shadow:batch:0001"
  },
  reviewDimensions: ["provenance_integrity", "identity_consistency", "shadow_boundary"],
  seatAssignments: {
    gpt: "Assess evidence coverage and operational implications.",
    claude: "Inspect provenance and identity authority.",
    grok: "Challenge assumptions and identify failure paths."
  },
  budgets: { maxContextChars: 8000, maxOutputChars: 4000, deadlineMs: 120000 },
  outputContract: "vip.shadow_review.result/1.0"
};

const envelope = {
  protocol: "vip",
  version: "1.0",
  messageId: "message-0001",
  correlationId: "correlation-0001",
  idempotencyKey: "idempotency-0001",
  createdAt: "2026-12-17T07:00:00.000Z",
  expiresAt: "2026-12-17T07:05:00.000Z",
  sender: "voxis",
  recipient: "coe",
  operation: "task.submit",
  mode: "shadow_review",
  scope: {
    resourceType: "cognitive_observation_batch",
    resourceRef: "observation-batch-0001",
    purpose: "shadow_review",
    readOnly: true
  },
  payload: task
};

const result = {
  contract: "vip.shadow_review.result/1.0",
  taskId: "shadow-task-0001",
  correlationId: "correlation-0001",
  status: "completed",
  findings: [{
    findingId: "finding-0001",
    dimension: "provenance_integrity",
    statement: "The evidence retains its declared source identity.",
    evidenceRefs: ["memory:item:001"],
    confidence: 0.91
  }],
  contradictions: [{
    contradictionId: "conflict-0001",
    leftEvidenceRef: "memory:item:001",
    rightEvidenceRef: "memory:item:002",
    description: "The two supplied claims conflict.",
    adjudication: "unadjudicated"
  }],
  seatOutputs: [
    { seatId: "gpt", summary: "Coverage is bounded.", findingIds: ["finding-0001"], limitations: [] },
    { seatId: "claude", summary: "Provenance is intact.", findingIds: ["finding-0001"], limitations: [] },
    { seatId: "grok", summary: "No mutation path was invoked.", findingIds: [], limitations: ["No adversarial live execution was performed."] }
  ],
  disagreements: ["The seats differ on whether the conflict is material."],
  recommendations: ["Retain the conflict as unadjudicated until owner review."],
  degradedComponents: [],
  limitations: ["This is a shadow-only review."],
  startedAt: "2026-12-17T07:01:00.000Z",
  completedAt: "2026-12-17T07:02:00.000Z",
  authority: {
    classification: "advisory_only",
    voting: false,
    mayMutateVoxis: false,
    mayInvokeForge: false
  }
};

testCase("accepts a valid task submission and authenticated sender", () => {
  const parsed = validateVipMessage(envelope, "voxis");
  assert.equal(parsed.message.operation, "task.submit");
  assert.equal(parsed.message.payload.kind, "shadow_review");
});

testCase("rejects sender spoofing against authenticated principal", () => {
  assert.throws(() => validateVipMessage(envelope, "coe"));
});

testCase("rejects unknown envelope and task fields", () => {
  assert.equal(vipEnvelopeSchema.safeParse({ ...envelope, admin: true }).success, false);
  assert.equal(vipShadowReviewTaskSchema.safeParse({ ...task, permanentGuidelineUpdate: "rewrite seat prompt" }).success, false);
});

testCase("requires idempotency key for task submission", () => {
  const invalid = { ...envelope };
  delete (invalid as Partial<typeof envelope>).idempotencyKey;
  assert.equal(vipEnvelopeSchema.safeParse(invalid).success, false);
});

testCase("rejects expired or inverted message time windows", () => {
  assert.equal(vipEnvelopeSchema.safeParse({ ...envelope, expiresAt: envelope.createdAt }).success, false);
});

testCase("rejects a fourth seat assignment", () => {
  assert.equal(vipShadowReviewTaskSchema.safeParse({
    ...task,
    seatAssignments: { ...task.seatAssignments, voxis: "fourth seat" }
  }).success, false);
});

testCase("VIP v1 accepts opaque evidence references and rejects inline packets until the canonical packet contract is finalized", () => {
  assert.equal(vipShadowReviewTaskSchema.safeParse(task).success, true);
  assert.equal(vipShadowReviewTaskSchema.safeParse({
    ...task,
    evidence: { ...task.evidence, inline: { packetType: "cognitive_context_packet" } }
  }).success, false);
});

testCase("accepts advisory-only result with three distinct seat outputs", () => {
  assert.equal(vipShadowReviewResultSchema.parse(result).authority.mayMutateVoxis, false);
  assert.equal(vipShadowReviewResultSchema.safeParse({
    ...result,
    seatOutputs: result.seatOutputs.slice(0, 2)
  }).success, false);
});

testCase("rejects any result that grants mutation or Forge authority", () => {
  assert.equal(vipShadowReviewResultSchema.safeParse({
    ...result,
    authority: { ...result.authority, mayMutateVoxis: true }
  }).success, false);
  assert.equal(vipShadowReviewResultSchema.safeParse({
    ...result,
    authority: { ...result.authority, mayInvokeForge: true }
  }).success, false);
});

testCase("rejects duplicate seats and invalid result chronology", () => {
  assert.equal(vipShadowReviewResultSchema.safeParse({
    ...result,
    seatOutputs: [result.seatOutputs[0], result.seatOutputs[0]]
  }).success, false);
  assert.equal(vipShadowReviewResultSchema.safeParse({
    ...result,
    findings: [result.findings[0], result.findings[0]]
  }).success, false);
  assert.equal(vipShadowReviewResultSchema.safeParse({
    ...result,
    completedAt: "2026-12-17T07:00:00.000Z"
  }).success, false);
});

testCase("operation-specific envelopes and the standard error envelope validate", () => {
  const fixtures = JSON.parse(readFileSync("src/vip/fixtures/operations-v1.json", "utf8"));
  for (const message of fixtures.validOperationEnvelopes) {
    assert.equal(vipEnvelopeSchema.safeParse(message).success, true, message.operation);
  }
  assert.equal(vipErrorEnvelopeSchema.safeParse(fixtures.validErrorEnvelope).success, true);
  const failedEvent = structuredClone(fixtures.validOperationEnvelopes[4]);
  failedEvent.payload.eventType = "task.failed";
  delete failedEvent.payload.result;
  assert.equal(vipEnvelopeSchema.safeParse(failedEvent).success, false);
  const mismatchedResult = structuredClone(fixtures.validOperationEnvelopes[4]);
  mismatchedResult.payload.result.correlationId = "wrong-correlation";
  assert.equal(vipEnvelopeSchema.safeParse(mismatchedResult).success, false);
  const mismatchedStatus = structuredClone(fixtures.validOperationEnvelopes[4]);
  mismatchedStatus.payload.result.status = "partial";
  assert.equal(vipEnvelopeSchema.safeParse(mismatchedStatus).success, false);
  assert.equal(vipErrorEnvelopeSchema.safeParse({
    ...fixtures.validErrorEnvelope,
    error: { ...fixtures.validErrorEnvelope.error, code: "RUN_ARBITRARY_COMMAND" }
  }).success, false);
});

testCase("binds evidence to scope and caps message TTL", () => {
  assert.equal(vipEnvelopeSchema.safeParse({
    ...envelope,
    payload: { ...task, evidence: { ...task.evidence, scopeRef: "other-batch" } }
  }).success, false);
  assert.equal(vipEnvelopeSchema.safeParse({
    ...envelope,
    expiresAt: "2026-12-17T07:11:00.000Z"
  }).success, false);
});

testCase("publishes stable TTL, clock-skew, and idempotency retention limits", () => {
  assert.equal(VIP_MAX_MESSAGE_TTL_MS, 10 * 60 * 1000);
  assert.equal(VIP_MAX_CLOCK_SKEW_MS, 30 * 1000);
  assert.equal(VIP_IDEMPOTENCY_RETENTION_MS, 24 * 60 * 60 * 1000);
});

testCase("enforces current expiry and bounded clock skew", () => {
  const now = Date.parse("2026-12-17T07:01:00.000Z");
  assert.doesNotThrow(() => validateVipMessageAt(envelope, "voxis", now));
  assert.throws(() => validateVipMessageAt({ ...envelope, createdAt: "2026-12-17T07:02:00.000Z" }, "voxis", now));
  assert.throws(() => validateVipMessageAt({ ...envelope, expiresAt: "2026-12-17T07:00:30.000Z" }, "voxis", now));
});

testCase("shared v1 conformance fixtures are accepted and rejected consistently", () => {
  const fixture = JSON.parse(readFileSync("src/vip/fixtures/conformance-v1.json", "utf8"));
  assert.equal(validateVipMessage(fixture.validTaskEnvelope, "voxis").message.operation, "task.submit");
  assert.equal(vipShadowReviewResultSchema.safeParse(fixture.validShadowReviewResult).success, true);
  for (const vector of fixture.invalidVectors) {
    let candidate: any;
    let authenticatedPrincipal: "voxis" | "coe" = "voxis";
    if (vector.kind === "envelope") {
      candidate = structuredClone(fixture.validTaskEnvelope);
      if (vector.mutate === "sender") {
        candidate.sender = vector.value;
      } else if (vector.mutate === "direction") {
        candidate.sender = vector.value.sender;
        candidate.recipient = vector.value.recipient;
        authenticatedPrincipal = "coe";
      } else if (vector.mutate === "extra") {
        candidate.unrecognizedField = vector.value;
      } else if (vector.mutate === "idempotencyKey") {
        delete candidate.idempotencyKey;
      }
      if (vector.name === "sender-spoofing") {
        assert.throws(() => validateVipMessage(candidate, authenticatedPrincipal));
      } else {
        assert.equal(vipEnvelopeSchema.safeParse(candidate).success, false, vector.name);
      }
    } else if (vector.kind === "task") {
      candidate = structuredClone(fixture.validTaskEnvelope.payload);
      candidate.seatAssignments.voxis = "not a seat";
      assert.equal(vipShadowReviewTaskSchema.safeParse(candidate).success, false, vector.name);
    } else {
      candidate = structuredClone(fixture.validShadowReviewResult);
      candidate.authority[vector.mutate] = vector.value;
      assert.equal(vipShadowReviewResultSchema.safeParse(candidate).success, false, vector.name);
    }
  }
});
