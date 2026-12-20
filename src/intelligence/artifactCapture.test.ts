import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  artifactSnapshotForSeat,
  ArtifactCaptureError,
  captureArtifactSnapshot
} from "./artifactCapture.js";
import type { EngineeringScopeContract } from "./collaborationSchemas.js";

const exec = promisify(execFile);

async function git(repository: string, args: string[]): Promise<string> {
  const result = await exec("git", ["-C", repository, ...args], { windowsHide: true });
  return result.stdout.trim();
}

async function fixture(): Promise<{ repository: string; head: string }> {
  const repository = await mkdtemp(path.join(os.tmpdir(), "coe-snapshot-"));
  await mkdir(path.join(repository, "src"), { recursive: true });
  await writeFile(path.join(repository, "src", "shared.ts"), "export const answer = 42;\n", "utf8");
  await writeFile(path.join(repository, "src", "config.ts"), "export const apiKey = 'sensitive-value';\n", "utf8");
  await writeFile(path.join(repository, ".env"), "TOKEN=should-not-be-read\n", "utf8");
  await git(repository, ["init", "-q", "-b", "main"]);
  await git(repository, ["config", "user.email", "council-tests@example.com"]);
  await git(repository, ["config", "user.name", "Council Tests"]);
  await git(repository, ["config", "commit.gpgsign", "false"]);
  await git(repository, ["add", "-A"]);
  await git(repository, ["commit", "-q", "-m", "base"]);
  return { repository, head: await git(repository, ["rev-parse", "HEAD"]) };
}

function scope(head: string, overrides: Partial<EngineeringScopeContract> = {}): EngineeringScopeContract {
  const base: EngineeringScopeContract = {
    schemaVersion: 1,
    scopeId: "scope_snapshot_001",
    objective: "Review shared source artifacts.",
    taskClass: "review",
    repository: { repositoryId: "coe-fixture", rootAlias: "fixture", branch: "main", baseCommit: head },
    deliverables: [{ kind: "analysis", description: "Review findings", required: true }],
    artifactScope: { includePaths: ["src"], excludePaths: ["src/generated"], maxFiles: 10, maxBytes: 100000, allowPartial: false },
    loops: [{ loopId: "independent_review", rationale: "All seats see identical source.", required: true }],
    seatDispositions: [
      { seatId: "gpt", focus: "Architecture", questions: ["Does this fit?"], expectedContribution: "Architecture review" },
      { seatId: "claude", focus: "Correctness", questions: ["What can fail?"], expectedContribution: "Correctness review" },
      { seatId: "grok", focus: "Adversarial review", questions: ["What is missing?"], expectedContribution: "Challenge assumptions" }
    ],
    capabilityRequirements: ["repository_read", "candidate_patch_generation"],
    constraints: ["Read-only capture."],
    authorization: { readRepository: true, externalResearch: false, createCandidatePatch: true, applyPatchToWorkspace: false, runTests: false, promoteOrDeploy: false },
    budgets: { maxRounds: 3, maxCallsPerSeat: 6, maxProviderCalls: 18, maxOutputCharsPerCall: 8000, maxTotalOutputChars: 80000, maxDurationMs: 120000, maxArtifactBytes: 100000, maxResearchRequests: 0 },
    acceptanceCriteria: [{ criterionId: "criterion_snapshot_001", description: "All seats see identical hashes.", verificationMethod: "Compare snapshot references.", required: true }],
    stoppingPolicy: { stopAfterNoProgressRounds: 2, maxCandidateRevisions: 2, maxCrossReviewCycles: 2 },
    assumptions: [],
    scopeStatus: "approved",
    createdAt: "2026-12-19T12:00:00.000Z",
    approvedAt: "2026-12-19T12:01:00.000Z",
    approvedBy: "user"
  };
  return { ...base, ...overrides };
}

test("captures one shared immutable artifact set for all three seats", async () => {
  const { repository, head } = await fixture();
  const snapshot = await captureArtifactSnapshot({
    repository,
    scope: scope(head),
    capturedAt: "2026-12-19T12:02:00.000Z"
  });
  const gpt = artifactSnapshotForSeat(snapshot);
  const claude = artifactSnapshotForSeat(snapshot);
  const grok = artifactSnapshotForSeat(snapshot);

  assert.equal(gpt, claude);
  assert.equal(claude, grok);
  assert.deepEqual(gpt.map((file) => file.path), ["src/config.ts", "src/shared.ts"]);
  assert.equal(gpt[0].content.includes("sensitive-value"), false);
  assert.equal(gpt[0].content.includes("[REDACTED]"), true);
  assert.equal(snapshot.manifest.captureStatus, "complete");
  assert.equal(snapshot.manifest.files.length, 2);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.manifest.files), true);
  assert.equal(Object.isFrozen(snapshot.manifest.files[0]), true);
  assert.equal(Object.isFrozen(snapshot.artifacts), true);
  assert.equal(Object.isFrozen(snapshot.artifacts[0]), true);

  const status = await git(repository, ["status", "--porcelain"]);
  assert.equal(status, "");
});

test("rejects a scope that has not been approved", async () => {
  const { repository, head } = await fixture();
  await assert.rejects(
    () => captureArtifactSnapshot({ repository, scope: scope(head, { scopeStatus: "proposed", approvedAt: null, approvedBy: null }) }),
    (error: unknown) => error instanceof ArtifactCaptureError && error.code === "scope_not_approved"
  );
});

test("rejects repository reads not authorized by scope", async () => {
  const { repository, head } = await fixture();
  await assert.rejects(
    () => captureArtifactSnapshot({
      repository,
      scope: scope(head, { authorization: { readRepository: false, externalResearch: false, createCandidatePatch: true, applyPatchToWorkspace: false, runTests: false, promoteOrDeploy: false } })
    }),
    (error: unknown) => error instanceof ArtifactCaptureError && error.code === "repository_read_not_authorized"
  );
});

test("rejects stale repository base commit", async () => {
  const { repository, head } = await fixture();
  await assert.rejects(
    () => captureArtifactSnapshot({ repository, scope: scope(head, { repository: { repositoryId: "coe-fixture", rootAlias: "fixture", branch: "main", baseCommit: "deadbeef" } }) }),
    (error: unknown) => error instanceof ArtifactCaptureError && error.code === "base_commit_mismatch"
  );
});

test("rejects incomplete capture when partial snapshots are not authorized", async () => {
  const { repository, head } = await fixture();
  await assert.rejects(
    () => captureArtifactSnapshot({
      repository,
      scope: scope(head, {
        artifactScope: { includePaths: ["src", ".env"], excludePaths: [], maxFiles: 10, maxBytes: 100000, allowPartial: false }
      })
    }),
    (error: unknown) => error instanceof ArtifactCaptureError && error.code === "capture_rejected"
  );
});

test("requires explicit include paths and applies exclusion paths", async () => {
  const { repository, head } = await fixture();
  await assert.rejects(
    () => captureArtifactSnapshot({ repository, scope: scope(head, { artifactScope: { includePaths: [], excludePaths: [], maxFiles: 10, maxBytes: 100000, allowPartial: false } }) }),
    (error: unknown) => error instanceof ArtifactCaptureError && error.code === "empty_artifact_scope"
  );
  const snapshot = await captureArtifactSnapshot({
    repository,
    scope: scope(head, { artifactScope: { includePaths: ["src"], excludePaths: ["src/config.ts"], maxFiles: 10, maxBytes: 100000, allowPartial: false } })
  });
  assert.deepEqual(snapshot.artifacts.map((file) => file.path), ["src/shared.ts"]);
});
