import assert from "node:assert/strict";
import test from "node:test";
import { ProjectCouncilDispatcher } from "./projectCouncilDispatcher.js";

test("Council dispatcher claims once and executes returned leases sequentially", async () => {
  const order: string[] = [];
  const recovery = {
    projectId: "project_test_01",
    runId: "run_test_01",
    evaluatedAt: "2026-12-30T12:00:00.000Z",
    recoveredExpiredTaskIds: [],
    exhaustedExpiredTaskIds: [],
    dispatchCandidates: [
      { projectId: "project_test_01", runId: "run_test_01", taskId: "task_alpha_01", phaseId: "phase_01", workerId: "worker-1", attempt: 1, leaseExpiresAt: "2026-12-30T12:01:00.000Z", dispatchId: "dispatch-alpha" },
      { projectId: "project_test_01", runId: "run_test_01", taskId: "task_beta_01", phaseId: "phase_01", workerId: "worker-1", attempt: 1, leaseExpiresAt: "2026-12-30T12:01:00.000Z", dispatchId: "dispatch-beta" }
    ],
    authorizationRequiredTaskIds: [],
    reviewRequiredTaskIds: []
  };
  const scheduler = {
    recoverAndClaim: async () => {
      order.push("claim");
      return recovery;
    }
  };
  const worker = {
    execute: async (candidate: { taskId: string }) => {
      order.push("start:" + candidate.taskId);
      await Promise.resolve();
      order.push("finish:" + candidate.taskId);
      return { dispatchId: candidate.taskId, taskId: candidate.taskId, attempt: 1, status: "completed" as const, artifactRefs: [] };
    }
  };
  const dispatcher = new ProjectCouncilDispatcher(scheduler as never, worker as never);
  const result = await dispatcher.dispatch({
    runId: recovery.runId,
    projectId: recovery.projectId,
    workerId: "worker-1",
    now: recovery.evaluatedAt,
    leaseDurationMs: 30_000
  });

  assert.deepEqual(order, [
    "claim",
    "start:task_alpha_01",
    "finish:task_alpha_01",
    "start:task_beta_01",
    "finish:task_beta_01"
  ]);
  assert.equal(result.results.length, 2);
  assert.deepEqual(result.failures, []);
});
