import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { ProjectVerificationService } from "./projectVerificationService.js";

test("verification service reads scoped artifact bytes and records verifier-computed digest", async () => {
  const bytes = Buffer.from("reviewable evidence");
  const digest = createHash("sha256").update(bytes).digest("hex");
  let recorded: unknown;
  let readScope: unknown;
  const state = {
    graph: {
      tasks: [{
        taskId: "task_research_a",
        acceptanceCriterionIds: ["criterion_research_a"],
        outputContracts: [{ contractId: "research_a", required: true }]
      }],
      acceptanceCriteria: [{
        criterionId: "criterion_research_a",
        ownerKind: "task",
        ownerId: "task_research_a",
        description: "Evidence is traceable.",
        verificationMethod: "independent_review",
        required: true
      }]
    },
    tasks: [{ taskId: "task_research_a", status: "running", attemptCount: 2, workerId: "worker-a" }]
  };
  const graphs = {
    read: async () => state,
    recordTrustedVerification: async (input: unknown) => { recorded = input; return state; }
  };
  const artifacts = {
    read: async (scope: unknown, ref: string) => {
      readScope = scope;
      assert.equal(ref, "coe-artifact:scope:digest");
      return bytes;
    }
  };
  let verifierInput: unknown;
  const service = new ProjectVerificationService(
    graphs as never,
    artifacts as never,
    {
      principalId: "verifier-service",
      implementationId: "rules-engine",
      version: "1.0.0",
      verify: async (input) => {
        verifierInput = input;
        return { result: "passed", note: "Evidence review passed." };
      }
    },
    () => "2026-12-30T12:00:00.000Z"
  );

  await service.verifyTaskCriterion({
    runId: "run_project_01",
    projectId: "project_ferrari_01",
    taskId: "task_research_a",
    criterionId: "criterion_research_a",
    contractId: "research_a",
    artifactRef: "coe-artifact:scope:digest",
    workerProviderId: "gpt",
    actionId: "verify_action_01"
  });

  assert.deepEqual(readScope, {
    runId: "run_project_01",
    projectId: "project_ferrari_01",
    taskId: "task_research_a",
    attempt: 2,
    contractId: "research_a"
  });
  assert.equal((verifierInput as { artifactSha256: string }).artifactSha256, digest);
  assert.equal((verifierInput as { workerProviderId: string }).workerProviderId, "gpt");
  assert.equal((recorded as { evidenceSha256: string }).evidenceSha256, digest);
  assert.equal((recorded as { verifier: string }).verifier, "verifier-service@rules-engine:1.0.0");
});

test("verification service refuses to auto-verify human review criteria", async () => {
  const baseState = {
    graph: {
      tasks: [{ taskId: "task_research_a", acceptanceCriterionIds: ["criterion_research_a"], outputContracts: [{ contractId: "research_a", required: true }] }],
      acceptanceCriteria: [{ criterionId: "criterion_research_a", ownerKind: "task", ownerId: "task_research_a", description: "Review.", verificationMethod: "human_review", required: true }]
    },
    tasks: [{ taskId: "task_research_a", status: "running", attemptCount: 1, workerId: "worker-a" }]
  };
  const graphs = { read: async () => baseState, recordVerification: async () => baseState };
  const artifacts = { read: async () => Buffer.from("x") };
  const service = new ProjectVerificationService(
    graphs as never,
    artifacts as never,
    { principalId: "verifier-service", implementationId: "rules-engine", version: "1", verify: async () => ({ result: "passed", note: "ok" }) }
  );
  await assert.rejects(() => service.verifyTaskCriterion({
    runId: "run_project_01", projectId: "project_ferrari_01", taskId: "task_research_a",
    criterionId: "criterion_research_a", contractId: "research_a", artifactRef: "ref"
  }), /Human\/manual criteria require/);
});

test("phase automated verification requires completed phase tasks and persists trusted executor evidence", async () => {
  const source = Buffer.from('const answer: number = 42;\\n');
  const report = Buffer.from("strict typecheck passed");
  const reportDigest = createHash("sha256").update(report).digest("hex");
  let recorded: unknown;
  let putScope: unknown;
  const state = {
    graph: {
      phases: [{ phaseId: "phase_build_01", taskIds: ["task_build_01"], acceptanceCriterionIds: ["criterion_build_01"] }],
      tasks: [{
        taskId: "task_build_01",
        phaseId: "phase_build_01",
        outputContracts: [{ contractId: "source_code", required: true }]
      }],
      acceptanceCriteria: [{
        criterionId: "criterion_build_01",
        ownerKind: "phase",
        ownerId: "phase_build_01",
        description: "The source passes strict type checking.",
        verificationMethod: "automated_test",
        required: true
      }]
    },
    phases: [{ phaseId: "phase_build_01", status: "active" }],
    tasks: [{
      taskId: "task_build_01",
      status: "completed",
      attemptCount: 1,
      outputs: [{ contractId: "source_code", artifactRef: "source-ref" }]
    }]
  };
  const graphs = {
    read: async () => state,
    recordTrustedPhaseVerification: async (input: unknown) => { recorded = input; return state; }
  };
  const artifacts = {
    read: async () => source,
    put: async (scope: unknown, bytes: Uint8Array) => {
      putScope = scope;
      assert.deepEqual(Buffer.from(bytes), report);
      return { artifactRef: "verification-ref", sha256: reportDigest, byteLength: report.length };
    }
  };
  const service = new ProjectVerificationService(
    graphs as never,
    artifacts as never,
    {
      principalId: "host-test-executor",
      implementationId: "strict-typecheck",
      version: "1.0.0",
      verify: async () => ({ result: "passed", note: "Strict typecheck passed.", evidence: report })
    }
  );
  await service.verifyPhaseCriterion({
    runId: "run_project_01",
    projectId: "project_ferrari_01",
    phaseId: "phase_build_01",
    criterionId: "criterion_build_01",
    taskId: "task_build_01",
    contractId: "source_code",
    artifactRef: "source-ref"
  });
  assert.equal((putScope as { contractId: string }).contractId.startsWith("verification-"), true);
  assert.equal((recorded as { result: string }).result, "passed");
  assert.equal((recorded as { evidenceRef: string }).evidenceRef, "verification-ref");
  assert.equal((recorded as { evidenceSha256: string }).evidenceSha256, reportDigest);
  assert.equal((recorded as { ownerId: string }).ownerId, "phase_build_01");
});

test("phase automated verification rejects incomplete phases and artifacts not owned by a completed phase task", async () => {
  const state = {
    graph: {
      phases: [{ phaseId: "phase_build_01", taskIds: ["task_build_01"], acceptanceCriterionIds: ["criterion_build_01"] }],
      tasks: [{ taskId: "task_build_01", phaseId: "phase_build_01", outputContracts: [{ contractId: "source_code", required: true }] }],
      acceptanceCriteria: [{ criterionId: "criterion_build_01", ownerKind: "phase", ownerId: "phase_build_01", description: "Check.", verificationMethod: "automated_test", required: true }]
    },
    phases: [{ phaseId: "phase_build_01", status: "active" }],
    tasks: [{ taskId: "task_build_01", status: "running", attemptCount: 1, outputs: [] }]
  };
  const service = new ProjectVerificationService(
    { read: async () => state } as never,
    { read: async () => Buffer.from("source") } as never,
    { principalId: "verifier", implementationId: "test", version: "1", verify: async () => ({ result: "passed", note: "must not run" }) }
  );
  await assert.rejects(() => service.verifyPhaseCriterion({
    runId: "run_project_01", projectId: "project_ferrari_01", phaseId: "phase_build_01",
    criterionId: "criterion_build_01", taskId: "task_build_01", contractId: "source_code", artifactRef: "source-ref"
  }), /all phase tasks to be completed/);
});

test("task execution evidence is retained without breaking output-contract completion binding", async () => {
  const source = Buffer.from("candidate source bytes");
  const sourceDigest = createHash("sha256").update(source).digest("hex");
  const report = Buffer.from("automated profile passed");
  let recorded: unknown;
  let storedReport = false;
  const state = {
    graph: {
      tasks: [{
        taskId: "task_build_01",
        acceptanceCriterionIds: ["criterion_build_01"],
        outputContracts: [{ contractId: "source_code", required: true }]
      }],
      acceptanceCriteria: [{
        criterionId: "criterion_build_01",
        ownerKind: "task",
        ownerId: "task_build_01",
        description: "Strict typecheck passes.",
        verificationMethod: "automated_test",
        required: true
      }]
    },
    tasks: [{ taskId: "task_build_01", status: "running", attemptCount: 1, workerId: "worker-a" }]
  };
  const service = new ProjectVerificationService(
    { read: async () => state, recordTrustedVerification: async (input: unknown) => { recorded = input; return state; } } as never,
    {
      read: async () => source,
      put: async () => {
        storedReport = true;
        return { artifactRef: "verification-report-ref", sha256: createHash("sha256").update(report).digest("hex"), byteLength: report.length };
      }
    } as never,
    {
      principalId: "host-executor",
      implementationId: "typescript-check",
      version: "1",
      verify: async () => ({ result: "passed", note: "Strict typecheck passed.", evidence: report })
    }
  );
  await service.verifyTaskCriterion({
    runId: "run_project_01", projectId: "project_ferrari_01", taskId: "task_build_01",
    criterionId: "criterion_build_01", contractId: "source_code", artifactRef: "source-artifact-ref"
  });
  assert.equal(storedReport, true);
  assert.equal((recorded as { evidenceRef: string }).evidenceRef, "source-artifact-ref");
  assert.equal((recorded as { evidenceSha256: string }).evidenceSha256, sourceDigest);
  assert.match((recorded as { note: string }).note, /verification-report-ref/);
});
