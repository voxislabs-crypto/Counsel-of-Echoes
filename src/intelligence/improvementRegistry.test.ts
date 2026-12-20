import assert from "node:assert/strict";
import testCase from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ArtifactManifest } from "./collaborationSchemas.js";
import {
  ImprovementRegistry,
  ImprovementRegistryError,
  improvementRecordSchema,
  type ImprovementCreateInput
} from "./improvementRegistry.js";

const hashA = "a".repeat(64);
const hashB = "b".repeat(64);

function input(overrides: Partial<ImprovementCreateInput> = {}): ImprovementCreateInput {
  return {
    projectId: "project_voxis",
    sessionId: "session_12345678",
    sourceRunId: "run_12345678",
    investigationRunIds: [],
    contributingSeats: ["gpt", "claude", "grok"],
    parentFindingId: null,
    relatedFindingIds: [],
    proposalRefs: [],
    revisionRefs: [],
    objective: "Improve persona continuity in the Voxis platform.",
    relationship: "adjacent",
    category: "performance",
    severity: "medium",
    priority: "normal",
    summary: "Memory retrieval may repeat equivalent lookups.",
    rationale: "The inspected call path appears to request overlapping memory context.",
    suggestedNextStep: "Profile the retrieval path before proposing a code change.",
    confidence: 0.62,
    hypothesisOnly: true,
    locations: [{ path: "src/memory/retrieval.ts", startLine: 20, endLine: 35, symbol: "retrieveContext" }],
    evidence: [{
      evidenceId: "evidence_12345678",
      kind: "artifact_location",
      description: "Potential overlapping retrieval calls observed in the inspected function.",
      sourceRef: null,
      confidence: 0.62
    }],
    sourceSnapshotId: "snapshot_12345678",
    sourceRevision: "abc123",
    sourceArtifacts: [{ path: "src/memory/retrieval.ts", sha256: hashA }],
    ...overrides
  };
}

function snapshot(hash: string): ArtifactManifest {
  return {
    schemaVersion: 1,
    snapshotId: "snapshot_87654321",
    repositoryId: "voxis",
    baseCommit: "def456",
    capturedAt: "2026-12-19T12:00:00.000Z",
    files: [{ path: "src/memory/retrieval.ts", sha256: hash, byteLength: 500, language: "typescript", lineCount: 35 }],
    manifestHash: hashA,
    capturePolicy: { maxFiles: 20, maxBytes: 100000, redacted: true },
    captureStatus: "complete",
    omissions: []
  };
}

async function withRegistry(run: (registry: ImprovementRegistry, directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-improvements-"));
  try {
    const registry = new ImprovementRegistry({ baseDir: directory });
    await registry.initialize();
    await run(registry, directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

testCase("registry persists findings across instances and filters by project/session", async () => {
  await withRegistry(async (registry, directory) => {
    const created = await registry.create(input());
    assert.equal(created.status, "observed");
    assert.equal(created.staleness.state, "unverified");
    assert.equal(registry.list({ projectId: "project_voxis", sessionId: "session_12345678" }).length, 1);

    const reopened = new ImprovementRegistry({ baseDir: directory });
    await reopened.initialize();
    assert.equal(reopened.get(created.findingId)?.summary, created.summary);
    assert.equal(reopened.list({ projectId: "another_project" }).length, 0);
  });
});

testCase("lifecycle transitions retain actor, rationale, and prevent validating hypotheses", async () => {
  await withRegistry(async (registry) => {
    const created = await registry.create(input());
    await assert.rejects(
      registry.transition(created.findingId, "validated", "user", "Looks plausible."),
      (error: unknown) => error instanceof ImprovementRegistryError && error.code === "INVALID_TRANSITION"
    );
    const triaged = await registry.transition(created.findingId, "triaged", "council", "Initial triage completed.");
    assert.equal(triaged.history.at(-1)?.actor, "council");
    const investigating = await registry.transition(created.findingId, "investigating", "user", "Investigate this finding.");
    assert.equal(investigating.status, "investigating");
    const dismissed = await registry.transition(created.findingId, "dismissed", "user", "Not relevant now.");
    assert.equal(dismissed.status, "dismissed");
    const reopened = await registry.transition(created.findingId, "investigating", "user", "Reopen after new evidence.");
    assert.equal(reopened.status, "investigating");
  });
});

testCase("validated findings require non-hypothesis evidence", async () => {
  await withRegistry(async (registry) => {
    const unsupported = await registry.create(input({ hypothesisOnly: false, evidence: [] }));
    await registry.transition(unsupported.findingId, "triaged", "council", "Initial triage.");
    await registry.transition(unsupported.findingId, "investigating", "user", "Investigate.");
    await assert.rejects(registry.transition(unsupported.findingId, "validated", "council", "No evidence supplied."));

    const created = await registry.create(input({ hypothesisOnly: false }));
    await registry.transition(created.findingId, "triaged", "council", "Triage.");
    await registry.transition(created.findingId, "investigating", "user", "Investigate.");
    const validated = await registry.transition(created.findingId, "validated", "council", "Evidence supports the finding.");
    assert.equal(validated.status, "validated");
  });
});

testCase("revalidation marks unchanged source current and changed or missing source stale", async () => {
  await withRegistry(async (registry) => {
    const created = await registry.create(input());
    const current = await registry.revalidateAgainstSnapshot(created.findingId, snapshot(hashA));
    assert.equal(current.staleness.state, "current");
    const stale = await registry.revalidateAgainstSnapshot(created.findingId, snapshot(hashB));
    assert.equal(stale.staleness.state, "stale");
    assert.deepEqual(stale.staleness.changedPaths, ["src/memory/retrieval.ts"]);
  });
});

testCase("registry links related findings without duplicates", async () => {
  await withRegistry(async (registry) => {
    const first = await registry.create(input());
    const second = await registry.create(input({ summary: "Add missing retrieval regression coverage.", category: "testing" }));
    const linked = await registry.link(first.findingId, second.findingId);
    assert.deepEqual(linked.relatedFindingIds, [second.findingId]);
    const unchanged = await registry.link(first.findingId, second.findingId);
    assert.deepEqual(unchanged.relatedFindingIds, [second.findingId]);
    const foreign = await registry.create(input({ projectId: "project_other", summary: "Foreign project finding." }));
    await assert.rejects(registry.link(first.findingId, foreign.findingId));
    await assert.rejects(registry.link(first.findingId, first.findingId));
  });
});

testCase("registry schema rejects unsafe paths and invalid status-history records", () => {
  const record = {
    schemaVersion: 1,
    findingId: "finding_12345678",
    projectId: "project_voxis",
    sessionId: null,
    sourceRunId: "run_12345678",
    investigationRunIds: [],
    contributingSeats: ["gpt"],
    parentFindingId: null,
    relatedFindingIds: [],
    proposalRefs: [],
    revisionRefs: [],
    objective: "Improve the application.",
    relationship: "independent",
    category: "security",
    severity: "high",
    priority: "high",
    summary: "Potential unsafe file path.",
    rationale: "A path may escape its intended root.",
    suggestedNextStep: "Investigate path normalization.",
    confidence: 0.8,
    hypothesisOnly: true,
    status: "observed",
    locations: [{ path: "../outside.txt", startLine: null, endLine: null, symbol: null }],
    evidence: [],
    sourceSnapshotId: null,
    sourceRevision: null,
    sourceArtifacts: [],
    staleness: { state: "unverified", checkedAt: null, changedPaths: [] },
    history: [{
      eventId: "event_12345678", fromStatus: null, toStatus: "observed",
      actor: "council", reason: "Observed.", occurredAt: "2026-12-19T12:00:00.000Z"
    }],
    createdAt: "2026-12-19T12:00:00.000Z",
    updatedAt: "2026-12-19T12:00:00.000Z"
  };
  assert.throws(() => improvementRecordSchema.parse(record));
});

testCase("capacity and unknown-record errors are explicit", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-improvements-capacity-"));
  try {
    const registry = new ImprovementRegistry({ baseDir: directory, maxRecords: 1 });
    await registry.initialize();
    const created = await registry.create(input());
    await assert.rejects(registry.create(input()), (error: unknown) =>
      error instanceof ImprovementRegistryError && error.code === "CAPACITY");
    await assert.rejects(registry.transition("missing_finding", "triaged", "user", "No record."),
      (error: unknown) => error instanceof ImprovementRegistryError && error.code === "NOT_FOUND");
    assert.ok(created.findingId);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
