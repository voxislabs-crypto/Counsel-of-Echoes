import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { ProjectTaskCompletionService } from "./projectTaskCompletionService.js";

const bytes = Buffer.from("verified deliverable");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const baseState = () => ({
  graph: {
    tasks: [{
      taskId: "task_build_01",
      outputContracts: [
        { contractId: "output_main", required: true },
        { contractId: "output_optional", required: false }
      ]
    }],
    acceptanceCriteria: [
      { criterionId: "criterion_quality", ownerKind: "task", ownerId: "task_build_01", required: true },
      { criterionId: "criterion_traceability", ownerKind: "task", ownerId: "task_build_01", required: true }
    ]
  },
  tasks: [{ taskId: "task_build_01", status: "verifying", attemptCount: 2 }],
  verifications: [
    { ownerKind: "task", ownerId: "task_build_01", criterionId: "criterion_quality", attempt: 2, result: "passed", trusted: true, outputContractId: "output_main", evidenceRef: "ref-main", evidenceSha256: sha256 },
    { ownerKind: "task", ownerId: "task_build_01", criterionId: "criterion_traceability", attempt: 2, result: "passed", trusted: true, outputContractId: "output_main", evidenceRef: "ref-main", evidenceSha256: sha256 }
  ]
});

function makeService(options: { state?: ReturnType<typeof baseState>; artifactBytes?: Buffer } = {}) {
  const state = options.state ?? baseState();
  let completed: unknown;
  const scopes: unknown[] = [];
  const graphs = {
    read: async () => state,
    completeTask: async (input: unknown) => { completed = input; return state; }
  };
  const artifacts = {
    read: async (scope: unknown, ref: string) => {
      scopes.push(scope);
      assert.equal(ref, "ref-main");
      return options.artifactBytes ?? bytes;
    }
  };
  return {
    service: new ProjectTaskCompletionService(graphs as never, artifacts as never),
    get completed() { return completed; },
    scopes
  };
}

const request = {
  runId: "run_project_01",
  projectId: "project_build_01",
  taskId: "task_build_01",
  attempt: 2,
  outputs: [{ contractId: "output_main", artifactRef: "ref-main", sha256 }],
  completedAt: "2026-12-30T20:00:00.000Z",
  actionId: "complete_task_01"
};

test("completion re-reads scoped bytes and accepts multiple trusted criteria bound to one output", async () => {
  const harness = makeService();
  await harness.service.completeTask(request);
  assert.deepEqual(harness.scopes, [{
    runId: request.runId,
    projectId: request.projectId,
    taskId: request.taskId,
    attempt: 2,
    contractId: "output_main"
  }]);
  assert.deepEqual(harness.completed, request);
});

test("completion rejects bytes changed after verification", async () => {
  const harness = makeService({ artifactBytes: Buffer.from("mutated after verification") });
  await assert.rejects(() => harness.service.completeTask(request), /completion-time digest validation/);
  assert.equal(harness.completed, undefined);
});

test("completion rejects stale attempts, duplicate outputs, and missing required outputs", async () => {
  const stale = makeService();
  await assert.rejects(() => stale.service.completeTask({ ...request, attempt: 1 }), /currently running attempt/);

  const duplicate = makeService();
  await assert.rejects(() => duplicate.service.completeTask({
    ...request,
    outputs: [...request.outputs, ...request.outputs]
  }), /duplicate output contracts/);

  const missing = makeService();
  await assert.rejects(() => missing.service.completeTask({ ...request, outputs: [] }), /missing required output contract/);
});

test("completion rejects evidence bound to another artifact or an untrusted attestation", async () => {
  const wrongRefState = baseState();
  wrongRefState.verifications[0]!.evidenceRef = "different-ref";
  const wrongRef = makeService({ state: wrongRefState });
  await assert.rejects(() => wrongRef.service.completeTask(request), /lacks matching trusted evidence/);

  const untrustedState = baseState();
  untrustedState.verifications.forEach((item) => { item.trusted = false; });
  const untrusted = makeService({ state: untrustedState });
  await assert.rejects(() => untrusted.service.completeTask(request), /lacks matching trusted evidence/);
});
