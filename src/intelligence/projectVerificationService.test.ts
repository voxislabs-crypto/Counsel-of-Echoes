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
