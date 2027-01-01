import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { RunStore } from "../store/runStore.js";
import { RunStoreBlackboardAdapter } from "./collaborationBlackboard.js";
import { createProjectExecutionRuntime } from "./projectExecutionRuntime.js";
import { projectAutonomyPolicySchema } from "./projectAutonomyPolicy.js";
import { projectExecutionGraphSchema } from "./projectExecutionGraphContracts.js";

test("full controlled project acceptance: proposal, approval, explicit dispatch, human gate, milestone, and dependent phase", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-project-acceptance-"));
  try {
    const baseTime = Date.now();
    const at = (offsetMs: number) => new Date(baseTime + offsetMs).toISOString();
    const store = new RunStore(path.join(directory, "runs"));
    await store.initialize();
    const run = store.createRun({
      question: "Run a complete, bounded project acceptance scenario.",
      context: "",
      research: false,
      lens: "general",
      mode: "mock"
    });
    await store.appendEvent(run.runId, {
      type: "run.started",
      payload: { question: "Run a complete, bounded project acceptance scenario." }
    });
    const board = new RunStoreBlackboardAdapter(store);
    const policy = projectAutonomyPolicySchema.parse({
      schemaVersion: 1,
      policyId: "test_full_project_acceptance",
      version: 1,
      autoApproveCategories: ["research"],
      requireMilestoneReview: true,
      enabled: true
    });
    const providerCalls: string[] = [];
    const providers = (["gpt", "claude", "grok"] as const).map((agentId) => ({
      agentId,
      async respond(prompt: string) {
        providerCalls.push(agentId);
        return prompt.includes("independent acceptance-criterion review")
          ? JSON.stringify({ result: "passed", note: "The declared artifact satisfies the criterion." })
          : JSON.stringify({ deliverable: "A bounded artifact with traceable acceptance evidence." });
      }
    }));
    const runtime = createProjectExecutionRuntime(board, {
      providers,
      artifactRoot: path.join(directory, "artifacts"),
      workerId: "acceptance-council-worker",
      policy
    });
    assert.ok(runtime.dispatcher);

    const graph = projectExecutionGraphSchema.parse({
      schemaVersion: 1,
      projectId: "project_full_acceptance_01",
      runId: run.runId,
      scopeId: "scope_full_acceptance_01",
      objective: "Complete two gated phases using bounded Council worker execution.",
      phases: [
        {
          phaseId: "phase_acceptance_one",
          title: "Evidence production",
          description: "Produce and verify the initial evidence artifact.",
          dependsOnPhaseIds: [],
          taskIds: ["task_acceptance_one"],
          acceptanceCriterionIds: ["criterion_phase_one_review"],
          required: true
        },
        {
          phaseId: "phase_acceptance_two",
          title: "Synthesis",
          description: "Produce the dependent synthesis artifact.",
          dependsOnPhaseIds: ["phase_acceptance_one"],
          taskIds: ["task_acceptance_two"],
          acceptanceCriterionIds: [],
          required: true
        }
      ],
      tasks: [
        {
          taskId: "task_acceptance_one",
          phaseId: "phase_acceptance_one",
          title: "Produce initial evidence",
          description: "Produce a bounded evidence artifact for phase one.",
          category: "research",
          dependsOnTaskIds: [],
          requiredCapabilities: ["reasoning", "structured_output", "independent_verification"],
          resources: [],
          inputArtifactRefs: [],
          outputContracts: [{ contractId: "deliverable", description: "Phase one evidence", required: true }],
          acceptanceCriterionIds: ["criterion_task_one"],
          executionTarget: "council",
          priority: 80,
          required: true,
          budgets: { maxAttempts: 1, timeoutMs: 60000, maxOutputChars: 4000, maxProviderCalls: 2 }
        },
        {
          taskId: "task_acceptance_two",
          phaseId: "phase_acceptance_two",
          title: "Produce synthesis",
          description: "Produce a bounded synthesis after phase one is accepted.",
          category: "research",
          dependsOnTaskIds: ["task_acceptance_one"],
          requiredCapabilities: ["reasoning", "structured_output", "independent_verification"],
          resources: [],
          inputArtifactRefs: [],
          outputContracts: [{ contractId: "deliverable", description: "Phase two synthesis", required: true }],
          acceptanceCriterionIds: ["criterion_task_two"],
          executionTarget: "council",
          priority: 80,
          required: true,
          budgets: { maxAttempts: 1, timeoutMs: 60000, maxOutputChars: 4000, maxProviderCalls: 2 }
        }
      ],
      acceptanceCriteria: [
        {
          criterionId: "criterion_task_one",
          ownerKind: "task",
          ownerId: "task_acceptance_one",
          description: "Phase one artifact passes independent review.",
          verificationMethod: "independent_review",
          required: true
        },
        {
          criterionId: "criterion_phase_one_review",
          ownerKind: "phase",
          ownerId: "phase_acceptance_one",
          description: "A human confirms phase one is ready for synthesis.",
          verificationMethod: "human_review",
          required: true
        },
        {
          criterionId: "criterion_task_two",
          ownerKind: "task",
          ownerId: "task_acceptance_two",
          description: "Phase two artifact passes independent review.",
          verificationMethod: "independent_review",
          required: true
        }
      ],
      resources: [],
      maxParallelTasks: 1,
      constraints: ["No Forge execution, repository mutation, or deployment."],
      assumptions: ["All worker outputs remain textual and bounded."],
      openQuestions: [],
      createdAt: at(0)
    });

    const proposed = await runtime.graphStore.create(graph);
    assert.equal(proposed.status, "proposed");
    await assert.rejects(
      () => runtime.graphStore.startProject({ runId: run.runId, projectId: graph.projectId, startedAt: at(1) }),
      /prior graph approval/
    );
    const approved = await runtime.graphStore.approve({
      runId: run.runId,
      projectId: graph.projectId,
      approvedBy: "acceptance-human",
      approvedAt: at(2),
      actionId: "acceptance-approve-project"
    });
    assert.equal(approved.status, "approved");
    await runtime.graphStore.startProject({
      runId: run.runId,
      projectId: graph.projectId,
      startedAt: at(3),
      actionId: "acceptance-start-project"
    });
    assert.equal(providerCalls.length, 0, "starting a project must not implicitly dispatch work");

    await runtime.graphStore.startPhase({
      runId: run.runId,
      projectId: graph.projectId,
      phaseId: "phase_acceptance_one",
      startedAt: at(4)
    });
    assert.equal(providerCalls.length, 0, "starting a phase must not implicitly dispatch work");

    const firstDispatch = await runtime.dispatcher.dispatch({
      runId: run.runId,
      projectId: graph.projectId,
      workerId: runtime.workerId,
      now: at(5),
      leaseDurationMs: 30000
    });
    assert.deepEqual(firstDispatch.failures, []);
    assert.equal(firstDispatch.results[0]?.status, "completed");
    assert.equal(providerCalls.length, 2, "one worker and one independent reviewer call are expected");

    const firstState = await runtime.graphStore.read(run.runId, graph.projectId);
    assert.ok(firstState);
    assert.equal(firstState.tasks.find((task) => task.taskId === "task_acceptance_one")?.status, "completed");
    await assert.rejects(
      () => runtime.graphStore.completePhase({
        runId: run.runId,
        projectId: graph.projectId,
        phaseId: "phase_acceptance_one",
        evidenceRefs: [],
        completedAt: at(6),
        expectedVersion: firstState.version
      }),
      /no passing evidence/
    );

    const reviewNote = "The evidence package is complete and suitable for the dependent synthesis phase.";
    const reviewDigest = createHash("sha256").update(reviewNote).digest("hex");
    const reviewed = await runtime.graphStore.recordTrustedPhaseReview({
      runId: run.runId,
      projectId: graph.projectId,
      ownerId: "phase_acceptance_one",
      criterionId: "criterion_phase_one_review",
      result: "passed",
      evidenceRef: "acceptance-human-review:phase-one",
      evidenceSha256: reviewDigest,
      note: reviewNote,
      reviewer: "authenticated-acceptance-reviewer",
      reviewedAt: at(7)
    });
    const completedPhaseOne = await runtime.graphStore.completePhase({
      runId: run.runId,
      projectId: graph.projectId,
      phaseId: "phase_acceptance_one",
      evidenceRefs: ["acceptance-human-review:phase-one"],
      completedAt: at(8),
      expectedVersion: reviewed.version
    });
    assert.equal(completedPhaseOne.phases.find((phase) => phase.phaseId === "phase_acceptance_one")?.status, "completed");

    await assert.rejects(
      () => runtime.graphStore.startPhase({
        runId: run.runId,
        projectId: graph.projectId,
        phaseId: "phase_acceptance_two",
        startedAt: at(9)
      }),
      /prerequisite phases/
    );

    const eventHead = await board.readEvents({ runId: run.runId, afterSeq: -1, limit: 500 });
    await board.append({
      runId: run.runId,
      expectedLastSeq: eventHead.cursor.seq,
      idempotencyKey: "acceptance-milestone-review-phase-one",
      event: {
        type: "collaboration.project.milestone.review.recorded",
        payload: {
          schemaVersion: 1,
          reviewId: "acceptance-review-phase-one",
          projectId: graph.projectId,
          scopeId: graph.scopeId,
          phaseId: "phase_acceptance_one",
          expectedGraphVersion: completedPhaseOne.version,
          decision: "accept",
          reviewerUserId: "acceptance-human",
          reviewerSessionId: "123e4567-e89b-42d3-a456-426614174000",
          comment: "Phase one accepted for dependent work.",
          recordedAt: at(10)
        }
      }
    });

    const readyPhase = await runtime.graphStore.read(run.runId, graph.projectId);
    assert.ok(readyPhase);
    assert.equal(readyPhase.phases.find((phase) => phase.phaseId === "phase_acceptance_two")?.status, "pending");
    await runtime.graphStore.startPhase({
      runId: run.runId,
      projectId: graph.projectId,
      phaseId: "phase_acceptance_two",
      startedAt: at(11),
      expectedVersion: readyPhase.version
    });

    const secondDispatch = await runtime.dispatcher.dispatch({
      runId: run.runId,
      projectId: graph.projectId,
      workerId: runtime.workerId,
      now: at(12),
      leaseDurationMs: 30000
    });
    assert.deepEqual(secondDispatch.failures, []);
    assert.equal(secondDispatch.results[0]?.status, "completed");
    assert.equal(providerCalls.length, 4);
    const completedPhaseTwo = await runtime.graphStore.completePhase({
      runId: run.runId,
      projectId: graph.projectId,
      phaseId: "phase_acceptance_two",
      evidenceRefs: [],
      completedAt: at(13)
    });

    const finalHead = await board.readEvents({ runId: run.runId, afterSeq: -1, limit: 500 });
    await board.append({
      runId: run.runId,
      expectedLastSeq: finalHead.cursor.seq,
      idempotencyKey: "acceptance-milestone-review-phase-two",
      event: {
        type: "collaboration.project.milestone.review.recorded",
        payload: {
          schemaVersion: 1,
          reviewId: "acceptance-review-phase-two",
          projectId: graph.projectId,
          scopeId: graph.scopeId,
          phaseId: "phase_acceptance_two",
          expectedGraphVersion: completedPhaseTwo.version,
          decision: "accept",
          reviewerUserId: "acceptance-human",
          reviewerSessionId: "123e4567-e89b-42d3-a456-426614174000",
          comment: "Final phase accepted.",
          recordedAt: at(14)
        }
      }
    });
    const completedProject = await runtime.graphStore.completeProject({
      runId: run.runId,
      projectId: graph.projectId,
      completedAt: at(15)
    });
    assert.equal(completedProject.status, "completed");
    assert.ok(completedProject.tasks.every((task) => task.status === "completed"));
    assert.ok(completedProject.phases.every((phase) => phase.status === "completed"));
    assert.equal(providerCalls.length, 4);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
