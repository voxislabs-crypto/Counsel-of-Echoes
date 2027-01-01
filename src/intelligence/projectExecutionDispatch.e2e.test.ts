import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { RunStore } from "../store/runStore.js";
import { RunStoreBlackboardAdapter } from "./collaborationBlackboard.js";
import { createProjectExecutionRuntime } from "./projectExecutionRuntime.js";
import { projectAutonomyPolicySchema } from "./projectAutonomyPolicy.js";
import { projectExecutionGraphSchema } from "./projectExecutionGraphContracts.js";

test("controlled enabled runtime dispatches, independently verifies, completes, and reconciles receipts", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-project-dispatch-e2e-"));
  try {
    const baseTime = Date.now();
    const at = (offsetMs: number) => new Date(baseTime + offsetMs).toISOString();
    const store = new RunStore(path.join(directory, "runs"));
    await store.initialize();
    const run = store.createRun({
      question: "Exercise a bounded Council worker lifecycle.",
      context: "",
      research: false,
      lens: "general",
      mode: "mock"
    });
    await store.appendEvent(run.runId, {
      type: "run.started",
      payload: { question: "Exercise a bounded Council worker lifecycle." }
    });
    const board = new RunStoreBlackboardAdapter(store);
    const policy = projectAutonomyPolicySchema.parse({
      schemaVersion: 1,
      policyId: "test_project_autonomy_enabled",
      version: 1,
      autoApproveCategories: ["research"],
      requireMilestoneReview: true,
      enabled: true
    });
    const providerCalls: Array<{ seat: string; prompt: string }> = [];
    const providers = (["gpt", "claude", "grok"] as const).map((agentId) => ({
      agentId,
      async respond(prompt: string) {
        providerCalls.push({ seat: agentId, prompt });
        return prompt.includes("independent acceptance-criterion review")
          ? JSON.stringify({ result: "passed", note: "The artifact contains the declared evidence." })
          : JSON.stringify({ deliverable: "A bounded, verifiable evidence artifact." });
      }
    }));
    const runtime = createProjectExecutionRuntime(board, {
      providers,
      artifactRoot: path.join(directory, "artifacts"),
      workerId: "e2e-council-worker",
      policy
    });
    assert.ok(runtime.dispatcher);
    const completeTask = runtime.completion!.completeTask.bind(runtime.completion);
    let failCompletionOnce = true;
    runtime.completion!.completeTask = async (input) => {
      if (failCompletionOnce) {
        failCompletionOnce = false;
        throw new Error("simulated process interruption after durable verification");
      }
      return completeTask(input);
    };

    const graph = projectExecutionGraphSchema.parse({
      schemaVersion: 1,
      projectId: "project_dispatch_e2e_01",
      runId: run.runId,
      scopeId: "scope_dispatch_e2e_01",
      objective: "Produce and independently review a bounded evidence artifact.",
      phases: [{
        phaseId: "phase_dispatch_e2e_01",
        title: "Evidence production",
        description: "Produce one declared artifact and review it independently.",
        dependsOnPhaseIds: [],
        taskIds: ["task_dispatch_e2e_01"],
        acceptanceCriterionIds: [],
        required: true
      }],
      tasks: [{
        taskId: "task_dispatch_e2e_01",
        phaseId: "phase_dispatch_e2e_01",
        title: "Produce evidence artifact",
        description: "Return a concise evidence artifact matching the output contract.",
        category: "research",
        dependsOnTaskIds: [],
        requiredCapabilities: ["reasoning", "structured_output", "independent_verification"],
        resources: [],
        inputArtifactRefs: [],
        outputContracts: [{ contractId: "deliverable", description: "Evidence artifact", required: true }],
        acceptanceCriterionIds: ["criterion_dispatch_e2e_01"],
        executionTarget: "council",
        priority: 80,
        required: true,
        budgets: { maxAttempts: 1, timeoutMs: 60_000, maxOutputChars: 4000, maxProviderCalls: 2 }
      }],
      acceptanceCriteria: [{
        criterionId: "criterion_dispatch_e2e_01",
        ownerKind: "task",
        ownerId: "task_dispatch_e2e_01",
        description: "The artifact contains relevant evidence for its stated purpose.",
        verificationMethod: "independent_review",
        required: true
      }],
      resources: [],
      maxParallelTasks: 1,
      constraints: ["No Forge execution or deployment."],
      assumptions: ["The task is limited to one textual artifact."],
      openQuestions: [],
      createdAt: at(0)
    });

    await runtime.graphStore.create(graph);
    await runtime.graphStore.approve({
      runId: run.runId,
      projectId: graph.projectId,
      approvedBy: "e2e-human-approver",
      approvedAt: at(1),
      actionId: "action_dispatch_e2e_approve"
    });
    await runtime.graphStore.startProject({
      runId: run.runId,
      projectId: graph.projectId,
      startedAt: at(2),
      actionId: "action_dispatch_e2e_start"
    });
    await runtime.graphStore.startPhase({
      runId: run.runId,
      projectId: graph.projectId,
      phaseId: "phase_dispatch_e2e_01",
      startedAt: at(3)
    });

    const dispatched = await runtime.dispatcher.dispatch({
      runId: run.runId,
      projectId: graph.projectId,
      workerId: runtime.workerId,
      now: at(4),
      leaseDurationMs: 30_000
    });
    assert.equal(dispatched.failures.length, 1);
    assert.match(dispatched.failures[0]?.reason ?? "", /simulated process interruption/);
    assert.equal(dispatched.results.length, 0);
    assert.equal(dispatched.recovery.dispatchCandidates.length, 1);
    assert.equal(providerCalls.length, 2);
    assert.notEqual(providerCalls[0]?.seat, providerCalls[1]?.seat);
    assert.ok(providerCalls.some((call) => call.prompt.includes("independent acceptance-criterion review")));

    const dispatchId = dispatched.recovery.dispatchCandidates[0]!.dispatchId;
    const checkpoint = await runtime.workerReceipts.readDispatch(run.runId, dispatchId);
    assert.deepEqual(checkpoint.map((receipt) => receipt.state), [
      "provider_started", "artifacts_persisted", "verification_passed"
    ]);
    (runtime.policy as { enabled: boolean }).enabled = false;
    await assert.rejects(
      () => runtime.worker!.execute(dispatched.recovery.dispatchCandidates[0]!),
      /not authorized by the current host worker policy/
    );
    (runtime.policy as { enabled: boolean }).enabled = true;

    const recovered = await runtime.dispatcher!.dispatch({
      runId: run.runId,
      projectId: graph.projectId,
      workerId: runtime.workerId,
      now: at(5),
      leaseDurationMs: 30_000
    });
    assert.deepEqual(recovered.failures, []);
    assert.equal(recovered.results[0]?.status, "completed");
    assert.equal(providerCalls.length, 2, "completion recovery must not repeat provider or review calls");

    const state = await runtime.graphStore.read(run.runId, graph.projectId);
    assert.equal(state?.tasks[0]?.status, "completed");
    assert.equal(state?.tasks[0]?.outputs.length, 1);
    const receipts = await runtime.workerReceipts.readDispatch(run.runId, dispatchId);
    assert.deepEqual(receipts.map((receipt) => receipt.state), [
      "provider_started", "artifacts_persisted", "verification_passed", "completed"
    ]);

    const replay = await runtime.worker!.execute(recovered.recovery.dispatchCandidates[0]!);
    assert.equal(replay.status, "completed");
    assert.equal(providerCalls.length, 2, "receipt reconciliation must not call a provider again");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
