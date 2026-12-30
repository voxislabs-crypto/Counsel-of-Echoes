import assert from "node:assert/strict";
import testCase from "node:test";
import { councilEventSchema } from "../core/schemas.js";
import {
  artifactManifestSchema,
  artifactRevisionSchema,
  collaborationEventPayloadSchemas,
  engineeringScopeContractSchema
} from "./collaborationSchemas.js";

const digest = "a".repeat(64);
const baseScope = {
  schemaVersion: 1,
  scopeId: "scope_12345678",
  objective: "Review the shared TypeScript artifact and prepare a candidate patch.",
  taskClass: "review",
  repository: { repositoryId: "coe", rootAlias: "repo", branch: "main", baseCommit: "abc123" },
  deliverables: [{ kind: "analysis", description: "Findings and candidate improvements", required: true }],
  artifactScope: { includePaths: ["src/core/council.ts"], excludePaths: ["node_modules"], maxFiles: 20, maxBytes: 100000, allowPartial: false },
  loops: [{ loopId: "independent_review", rationale: "All seats inspect the same artifact first.", required: true }],
  seatDispositions: [
    { seatId: "gpt", focus: "Architecture", questions: ["Does the design cohere?"], expectedContribution: "Architecture findings" },
    { seatId: "claude", focus: "Correctness", questions: ["What can fail?"], expectedContribution: "Correctness findings" },
    { seatId: "grok", focus: "Adversarial review", questions: ["What is overlooked?"], expectedContribution: "Challenge assumptions" }
  ],
  capabilityRequirements: ["repository_read", "candidate_patch_generation"],
  constraints: ["No repository writes from Counsel."],
  authorization: { readRepository: true, externalResearch: false, createCandidatePatch: true, applyPatchToWorkspace: false, runTests: false, promoteOrDeploy: false },
  budgets: { maxRounds: 3, maxCallsPerSeat: 6, maxProviderCalls: 18, maxOutputCharsPerCall: 8000, maxTotalOutputChars: 80000, maxDurationMs: 120000, maxArtifactBytes: 100000, maxResearchRequests: 0 },
  acceptanceCriteria: [{ criterionId: "criterion_12345678", description: "All seats see identical artifact hashes.", verificationMethod: "Compare manifests.", required: true }],
  stoppingPolicy: { stopAfterNoProgressRounds: 2, maxCandidateRevisions: 2, maxCrossReviewCycles: 2 },
  assumptions: [],
  scopeStatus: "proposed",
  createdAt: "2026-12-19T12:00:00.000Z",
  approvedAt: null,
  approvedBy: null
};

testCase("engineering scope validates the three permanent seats and candidate-only authority", () => {
  assert.equal(engineeringScopeContractSchema.parse(baseScope).seatDispositions.length, 3);
  assert.throws(() => engineeringScopeContractSchema.parse({
    ...baseScope,
    authorization: { ...baseScope.authorization, applyPatchToWorkspace: true }
  }));
  assert.throws(() => engineeringScopeContractSchema.parse({
    ...baseScope,
    seatDispositions: baseScope.seatDispositions.slice(1)
  }));
});

testCase("approved scope requires host approval metadata", () => {
  assert.throws(() => engineeringScopeContractSchema.parse({ ...baseScope, scopeStatus: "approved" }));
  const approved = engineeringScopeContractSchema.parse({
    ...baseScope, scopeStatus: "approved", approvedAt: "2026-12-19T12:01:00.000Z", approvedBy: "user"
  });
  assert.equal(approved.scopeStatus, "approved");
});

testCase("artifact manifest rejects traversal paths and malformed hashes", () => {
  const manifest = {
    schemaVersion: 1, snapshotId: "snapshot_12345678", repositoryId: "coe",
    baseCommit: "abc123", capturedAt: "2026-12-19T12:00:00.000Z",
    files: [{ path: "src/core/council.ts", sha256: digest, byteLength: 100, language: "typescript", lineCount: 10 }],
    manifestHash: digest, capturePolicy: { maxFiles: 20, maxBytes: 100000, redacted: true },
    captureStatus: "complete", omissions: []
  };
  assert.equal(artifactManifestSchema.parse(manifest).files.length, 1);
  assert.throws(() => artifactManifestSchema.parse({ ...manifest, files: [{ ...manifest.files[0], path: "../secret" }] }));
});

testCase("revision must have exactly one immutable parent identity", () => {
  const revision = {
    revisionId: "revision_12345678", scopeId: "scope_12345678", parentRevisionId: null,
    sourceSnapshotId: "snapshot_12345678", revisionNumber: 1, createdBy: "collaboration_synthesizer",
    changedPaths: ["src/core/council.ts"],
    fileHashes: [{ path: "src/core/council.ts", beforeSha256: digest, afterSha256: "b".repeat(64) }],
    patchRef: "patch_12345678", patchHash: digest, rationale: "Combine accepted improvements.",
    lineageRefs: [], createdAt: "2026-12-19T12:00:00.000Z", validationState: "unvalidated"
  };
  assert.equal(artifactRevisionSchema.parse(revision).revisionNumber, 1);
  assert.throws(() => artifactRevisionSchema.parse({ ...revision, parentRevisionId: "revision_87654321" }));
});

testCase("RunStore event schema validates collaboration payloads and rejects malformed payloads", () => {
  const envelope = {
    eventId: "event_12345678", runId: "run_12345678", seq: 0,
    ts: "2026-12-19T12:00:00.000Z", type: "collaboration.loop.started",
    payload: { scopeId: "scope_12345678", loopId: "independent_review", round: 0 }
  };
  assert.equal(councilEventSchema.parse(envelope).type, "collaboration.loop.started");
  assert.throws(() => councilEventSchema.parse({ ...envelope, payload: { scopeId: "x" } }));
});

testCase("milestone review event requires session attribution and comments for non-acceptance decisions", () => {
  const review = {
    schemaVersion: 1,
    reviewId: "review_12345678",
    projectId: "project_12345678",
    scopeId: "scope_12345678",
    phaseId: "phase_12345678",
    expectedGraphVersion: 4,
    decision: "accept",
    reviewerUserId: "local-user",
    reviewerSessionId: "123e4567-e89b-42d3-a456-426614174000",
    comment: "",
    recordedAt: "2026-12-30T12:00:00.000Z"
  };
  const schema = collaborationEventPayloadSchemas["collaboration.project.milestone.review.recorded"];
  assert.equal(schema.parse(review).decision, "accept");
  assert.equal(schema.parse({ ...review, decision: "request_changes", comment: "Add missing evidence." }).decision, "request_changes");
  assert.throws(() => schema.parse({ ...review, decision: "reject" }));
  assert.throws(() => schema.parse({ ...review, reviewerSessionId: "not-a-session" }));
});

testCase("candidate patch event requires immutable lineage, hashes, and unapplied execution state", () => {
  const candidate = {
    patchId: "patch_12345678", scopeId: "scope_12345678", snapshotId: "snapshot_12345678",
    manifestHash: digest, patchHash: "b".repeat(64),
    files: [{ path: "src/core/council.ts", beforeSha256: digest, afterSha256: "b".repeat(64), content: "export const ready = true;" }],
    sourceFindingIds: ["finding_12345678"], acceptedChallengeIds: [], unresolvedChallengeIds: [],
    authorSeat: "gpt", rationale: "Address the evidence-backed finding.",
    executionStatus: "not_applied", verificationStatus: "not_run", createdAt: "2026-12-19T12:00:00.000Z"
  };
  assert.equal(collaborationEventPayloadSchemas["collaboration.patch.candidate.created"].parse({ candidate }).candidate.patchId, candidate.patchId);
  assert.throws(() => collaborationEventPayloadSchemas["collaboration.patch.candidate.created"].parse({
    candidate: { ...candidate, files: [{ ...candidate.files[0], path: "../outside.ts" }] }
  }));
  assert.throws(() => collaborationEventPayloadSchemas["collaboration.patch.candidate.created"].parse({
    candidate: { ...candidate, executionStatus: "applied" }
  }));
});
