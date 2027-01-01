import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { RunRequest } from "../core/schemas.js";
import { RunStore } from "../store/runStore.js";
import { RunStoreBlackboardAdapter } from "./collaborationBlackboard.js";
import { getProjectScheduleSnapshot, ProjectExecutionGraphStore } from "./projectExecutionGraph.js";
import { ProjectExecutionScheduler } from "./projectExecutionScheduler.js";
import { ProjectAutonomyLedger } from "./projectAutonomyLedger.js";
import { projectAutonomyPolicySchema } from "./projectAutonomyPolicy.js";
import { ProjectArtifactStore, type StoredProjectArtifact } from "./projectArtifactStore.js";
import {
  projectExecutionGraphSchema,
  topologicalOrder,
  type ProjectExecutionGraph
} from "./projectExecutionGraphContracts.js";

const request: RunRequest = {
  question: "Build and verify a durable project execution graph.",
  context: "",
  research: false,
  lens: "general",
  mode: "mock"
};
const at = "2026-12-30T12:00:00.000Z";
const sha = "a".repeat(64);

const schedulerPolicy = projectAutonomyPolicySchema.parse({
  schemaVersion: 1,
  policyId: "autonomy_policy_scheduler_v1",
  version: 1,
  autoApproveCategories: ["investigation", "research", "testing", "verification", "documentation", "bounded_implementation", "refactoring"],
  requireMilestoneReview: true,
  enabled: true
});

async function withGraph(callback: (
  graphStore: ProjectExecutionGraphStore,
  runId: string,
  graph: ProjectExecutionGraph,
  artifacts: ProjectArtifactStore,
  ledger: ProjectAutonomyLedger,
  policy: typeof schedulerPolicy,
  board: RunStoreBlackboardAdapter
) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), "coe-project-graph-"));
  try {
    const store = new RunStore(directory);
    await store.initialize();
    const run = store.createRun(request);
    await store.appendEvent(run.runId, {
      type: "run.started",
      payload: { question: request.question }
    });
    const graph = makeGraph(run.runId);
    const board = new RunStoreBlackboardAdapter(store);
    const artifacts = new ProjectArtifactStore(path.join(directory, "artifacts"));
    const ledger = new ProjectAutonomyLedger(board);
    await callback(new ProjectExecutionGraphStore(board, artifacts), run.runId, graph, artifacts, ledger, schedulerPolicy, board);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function appendMilestoneReview(input: {
  board: RunStoreBlackboardAdapter;
  runId: string;
  projectId: string;
  scopeId: string;
  phaseId: string;
  expectedGraphVersion: number;
  reviewId: string;
  decision: "accept" | "reject" | "request_changes";
  comment?: string;
}): Promise<void> {
  const head = await input.board.readEvents({ runId: input.runId, afterSeq: -1, limit: 500 });
  await input.board.append({
    runId: input.runId,
    expectedLastSeq: head.cursor.seq,
    idempotencyKey: `project-milestone-review:${input.reviewId}`,
    event: {
      type: "collaboration.project.milestone.review.recorded",
      payload: {
        schemaVersion: 1,
        reviewId: input.reviewId,
        projectId: input.projectId,
        scopeId: input.scopeId,
        phaseId: input.phaseId,
        expectedGraphVersion: input.expectedGraphVersion,
        decision: input.decision,
        reviewerUserId: "local-user",
        reviewerSessionId: "123e4567-e89b-42d3-a456-426614174000",
        comment: input.comment ?? "",
        recordedAt: at
      }
    }
  });
}

function makeGraph(runId: string): ProjectExecutionGraph {
  return projectExecutionGraphSchema.parse({
    schemaVersion: 1,
    projectId: "project_ferrari_01",
    runId,
    scopeId: "scope_execution_01",
    objective: "Deliver the requested outcome through verified, dependency-aware phases.",
    phases: [
      {
        phaseId: "phase_research_01",
        title: "Independent research",
        description: "Gather and compare the common evidence needed for the design.",
        dependsOnPhaseIds: [],
        taskIds: ["task_research_a", "task_research_b"],
        acceptanceCriterionIds: ["criterion_research_gate"],
        required: true
      },
      {
        phaseId: "phase_synthesis_01",
        title: "Synthesis",
        description: "Combine the verified research into a decision-ready artifact.",
        dependsOnPhaseIds: ["phase_research_01"],
        taskIds: ["task_synthesis_a"],
        acceptanceCriterionIds: [],
        required: true
      }
    ],
    tasks: [
      {
        taskId: "task_research_a",
        phaseId: "phase_research_01",
        title: "Research path A",
        description: "Investigate one independent line of evidence.",
        dependsOnTaskIds: [],
        requiredCapabilities: ["reasoning", "web_research"],
        resources: [{ resourceId: "research_slots", units: 1, mode: "shared" }],
        inputArtifactRefs: [],
        outputContracts: [{ contractId: "research_a", description: "Cited evidence packet", required: true }],
        acceptanceCriterionIds: ["criterion_research_a"],
        category: "research",
        executionTarget: "council",
        priority: 80,
        required: true,
        budgets: { maxAttempts: 2, timeoutMs: 60000, maxOutputChars: 8000, maxProviderCalls: 3 }
      },
      {
        taskId: "task_research_b",
        phaseId: "phase_research_01",
        title: "Research path B",
        description: "Investigate a second independent line of evidence.",
        dependsOnTaskIds: [],
        requiredCapabilities: ["reasoning", "web_research"],
        resources: [{ resourceId: "research_slots", units: 1, mode: "shared" }],
        inputArtifactRefs: [],
        outputContracts: [{ contractId: "research_b", description: "Independent evidence packet", required: true }],
        acceptanceCriterionIds: ["criterion_research_b"],
        category: "research",
        executionTarget: "council",
        priority: 60,
        required: true,
        budgets: { maxAttempts: 2, timeoutMs: 60000, maxOutputChars: 8000, maxProviderCalls: 3 }
      },
      {
        taskId: "task_synthesis_a",
        phaseId: "phase_synthesis_01",
        title: "Synthesize evidence",
        description: "Produce a final synthesis after both research tasks are accepted.",
        dependsOnTaskIds: ["task_research_a", "task_research_b"],
        requiredCapabilities: ["reasoning", "structured_output"],
        resources: [],
        inputArtifactRefs: ["artifact:research_a", "artifact:research_b"],
        outputContracts: [{ contractId: "final_synthesis", description: "Decision-ready synthesis", required: true }],
        acceptanceCriterionIds: ["criterion_synthesis"],
        category: "research",
        executionTarget: "council",
        priority: 90,
        required: true,
        budgets: { maxAttempts: 2, timeoutMs: 60000, maxOutputChars: 10000, maxProviderCalls: 3 }
      }
    ],
    acceptanceCriteria: [
      {
        criterionId: "criterion_research_a",
        ownerKind: "task",
        ownerId: "task_research_a",
        description: "Research path A has traceable source support.",
        verificationMethod: "independent_review",
        required: true
      },
      {
        criterionId: "criterion_research_b",
        ownerKind: "task",
        ownerId: "task_research_b",
        description: "Research path B has traceable source support.",
        verificationMethod: "independent_review",
        required: true
      },
      {
        criterionId: "criterion_research_gate",
        ownerKind: "phase",
        ownerId: "phase_research_01",
        description: "The research package is sufficiently complete for synthesis.",
        verificationMethod: "human_review",
        required: true
      },
      {
        criterionId: "criterion_synthesis",
        ownerKind: "task",
        ownerId: "task_synthesis_a",
        description: "The synthesis accounts for both evidence packets and dissent.",
        verificationMethod: "independent_review",
        required: true
      }
    ],
    resources: [{
      resourceId: "research_slots",
      description: "Concurrent research capacity",
      capacity: 2
    }],
    maxParallelTasks: 2,
    constraints: ["No Forge mutation or deployment authority is granted by this graph."],
    assumptions: ["The graph is approved before any work is scheduled."],
    createdAt: at
  });
}

async function approveAndStartProject(
  graphStore: ProjectExecutionGraphStore,
  runId: string,
  projectId: string
): Promise<void> {
  await graphStore.approve({ runId, projectId, approvedBy: "user", approvedAt: at, actionId: "action_approve_01" });
  await graphStore.startProject({ runId, projectId, startedAt: at, actionId: "action_start_project_01" });
}

async function verifyTask(
  graphStore: ProjectExecutionGraphStore,
  runId: string,
  taskId: string,
  criterionId: string,
  attempt: number,
  artifacts: ProjectArtifactStore
): Promise<StoredProjectArtifact> {
  const outputContractId = taskId === "task_research_a" ? "research_a" :
    taskId === "task_research_b" ? "research_b" : "final_synthesis";
  const content = Buffer.from("verified output for " + taskId + " attempt " + attempt);
  const artifact = await artifacts.put({
    runId, projectId: "project_ferrari_01", taskId, attempt, contractId: outputContractId
  }, content);
  const digest = createHash("sha256").update(content).digest("hex");
  await graphStore.recordTrustedVerification({
    runId,
    projectId: "project_ferrari_01",
    ownerKind: "task",
    ownerId: taskId,
    criterionId,
    attempt,
    result: "passed",
    evidenceRef: artifact.artifactRef,
    evidenceSha256: digest,
    note: "Independent verification passed.",
    verifier: "independent-verifier",
    verifiedAt: at,
    outputContractId
  });
  return artifact;
}

test("topological ordering is deterministic and rejects unknown dependencies or cycles", () => {
  assert.deepEqual(
    topologicalOrder(["research", "design", "build", "verify"], {
      research: [],
      design: ["research"],
      build: ["design"],
      verify: ["build"]
    }),
    ["research", "design", "build", "verify"]
  );
  assert.equal(topologicalOrder(["a", "b"], { a: ["b"], b: ["a"] }), null);
  assert.equal(topologicalOrder(["a"], { a: ["missing"] }), null);
});

test("graph validation rejects cyclic phase dependencies and missing task references", () => {
  const base = makeGraph("run_12345678");
  const cyclic = {
    ...base,
    phases: [
      { ...base.phases[0]!, dependsOnPhaseIds: ["phase_synthesis_01"] },
      { ...base.phases[1]!, dependsOnPhaseIds: ["phase_research_01"] }
    ]
  };
  assert.throws(() => projectExecutionGraphSchema.parse(cyclic), /Phase dependencies contain a cycle/);

  const missing = {
    ...base,
    phases: [{ ...base.phases[0]!, taskIds: ["task_missing_01"] }, base.phases[1]!]
  };
  assert.throws(() => projectExecutionGraphSchema.parse(missing), /Unknown task reference/);
});

test("a multi-phase project persists, gates dependencies, requires verification, and replays", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts, _ledger, _policy, board) => {
    const created = await graphStore.create(graph);
    assert.equal(created.status, "proposed");
    assert.equal(created.version, 1);

    await assert.rejects(
      () => graphStore.startProject({ runId, projectId: graph.projectId, startedAt: at }),
      /prior graph approval/
    );
    await approveAndStartProject(graphStore, runId, graph.projectId);

    await assert.rejects(
      () => graphStore.startPhase({ runId, projectId: graph.projectId, phaseId: "phase_synthesis_01", startedAt: at }),
      /prerequisite phases/
    );
    await graphStore.startPhase({ runId, projectId: graph.projectId, phaseId: "phase_research_01", startedAt: at });

    const ready = await graphStore.readyTasks(runId, graph.projectId);
    assert.deepEqual(ready.map((item) => item.taskId), ["task_research_a", "task_research_b"]);

    await graphStore.startTask({
      runId, projectId: graph.projectId, taskId: "task_research_a", workerId: "worker-a",
      startedAt: at, leaseDurationMs: 30000
    });
    await graphStore.startTask({
      runId, projectId: graph.projectId, taskId: "task_research_b", workerId: "worker-b",
      startedAt: at, leaseDurationMs: 30000
    });
    assert.deepEqual(await graphStore.readyTasks(runId, graph.projectId), []);

    const unverifiedArtifact = await artifacts.put({ runId, projectId: graph.projectId, taskId: "task_research_a", attempt: 1, contractId: "research_a" }, Buffer.from("verified output for task_research_a attempt 1"));
    await assert.rejects(
      () => graphStore.completeTask({
        runId, projectId: graph.projectId, taskId: "task_research_a", attempt: 1,
        outputs: [{ contractId: "research_a", artifactRef: unverifiedArtifact.artifactRef, sha256: unverifiedArtifact.sha256 }],
        completedAt: at
      }),
      /no passing evidence/
    );

    const researchA = await verifyTask(graphStore, runId, "task_research_a", "criterion_research_a", 1, artifacts);
    await graphStore.completeTask({
      runId, projectId: graph.projectId, taskId: "task_research_a", attempt: 1,
      outputs: [{ contractId: "research_a", artifactRef: researchA.artifactRef, sha256: researchA.sha256 }],
      completedAt: at
    });
    const researchB = await verifyTask(graphStore, runId, "task_research_b", "criterion_research_b", 1, artifacts);
    await graphStore.completeTask({
      runId, projectId: graph.projectId, taskId: "task_research_b", attempt: 1,
      outputs: [{ contractId: "research_b", artifactRef: researchB.artifactRef, sha256: researchB.sha256 }],
      completedAt: at
    });

    await graphStore.recordTrustedPhaseReview({
      runId, projectId: graph.projectId, ownerId: "phase_research_01",
      criterionId: "criterion_research_gate", result: "passed",
      evidenceRef: "artifact:research-gate", evidenceSha256: sha,
      note: "Research package accepted.", reviewer: "local-human-review", reviewedAt: at
    });
    await graphStore.completePhase({
      runId, projectId: graph.projectId, phaseId: "phase_research_01",
      evidenceRefs: [researchA.artifactRef, researchB.artifactRef, "artifact:research-gate"], completedAt: at
    });
    const researchComplete = await graphStore.read(runId, graph.projectId);
    assert.ok(researchComplete);
    assert.deepEqual(getProjectScheduleSnapshot(researchComplete, at).startablePhases, []);
    await assert.rejects(
      () => graphStore.startPhase({ runId, projectId: graph.projectId, phaseId: "phase_synthesis_01", startedAt: at }),
      /prerequisite phases/
    );
    await appendMilestoneReview({ board, runId, projectId: graph.projectId, scopeId: graph.scopeId,
      phaseId: "phase_research_01", expectedGraphVersion: researchComplete.version,
      reviewId: "review_research_accept_01", decision: "accept" });

    await graphStore.startPhase({ runId, projectId: graph.projectId, phaseId: "phase_synthesis_01", startedAt: at });
    assert.deepEqual((await graphStore.readyTasks(runId, graph.projectId)).map((item) => item.taskId), ["task_synthesis_a"]);
    await graphStore.startTask({
      runId, projectId: graph.projectId, taskId: "task_synthesis_a", workerId: "synthesis-worker",
      startedAt: at, leaseDurationMs: 30000
    });
    const synthesis = await verifyTask(graphStore, runId, "task_synthesis_a", "criterion_synthesis", 1, artifacts);
    await graphStore.completeTask({
      runId, projectId: graph.projectId, taskId: "task_synthesis_a", attempt: 1,
      outputs: [{ contractId: "final_synthesis", artifactRef: synthesis.artifactRef, sha256: synthesis.sha256 }],
      completedAt: at
    });
    await graphStore.completePhase({
      runId, projectId: graph.projectId, phaseId: "phase_synthesis_01",
      evidenceRefs: [synthesis.artifactRef], completedAt: at
    });
    const synthesisComplete = await graphStore.read(runId, graph.projectId);
    assert.ok(synthesisComplete);
    await appendMilestoneReview({ board, runId, projectId: graph.projectId, scopeId: graph.scopeId,
      phaseId: "phase_synthesis_01", expectedGraphVersion: synthesisComplete.version,
      reviewId: "review_synthesis_changes_01", decision: "request_changes", comment: "Add the missing validation comparison." });
    const reviewPending = await graphStore.read(runId, graph.projectId);
    assert.ok(reviewPending);
    assert.deepEqual(getProjectScheduleSnapshot(reviewPending, at).startablePhases, []);
    const reopened = await graphStore.reopenPhase({ runId, projectId: graph.projectId, phaseId: "phase_synthesis_01",
      reviewId: "review_synthesis_changes_01", reopenedAt: at, actionId: "reopen-synthesis-test" });
    assert.equal(reopened.phases.find((phase) => phase.phaseId === "phase_synthesis_01")?.status, "active");
    assert.equal(reopened.tasks.find((task) => task.taskId === "task_synthesis_a")?.attemptCount, 1);
    assert.equal(reopened.tasks.find((task) => task.taskId === "task_synthesis_a")?.status, "pending");
    await graphStore.startTask({ runId, projectId: graph.projectId, taskId: "task_synthesis_a", workerId: "synthesis-rework-worker",
      startedAt: at, leaseDurationMs: 30000 });
    const revisedSynthesis = await verifyTask(graphStore, runId, "task_synthesis_a", "criterion_synthesis", 2, artifacts);
    await graphStore.completeTask({ runId, projectId: graph.projectId, taskId: "task_synthesis_a", attempt: 2,
      outputs: [{ contractId: "final_synthesis", artifactRef: revisedSynthesis.artifactRef, sha256: revisedSynthesis.sha256 }], completedAt: at });
    await graphStore.completePhase({ runId, projectId: graph.projectId, phaseId: "phase_synthesis_01",
      evidenceRefs: [revisedSynthesis.artifactRef], completedAt: at });
    const resubmitted = await graphStore.read(runId, graph.projectId);
    assert.ok(resubmitted);
    await appendMilestoneReview({ board, runId, projectId: graph.projectId, scopeId: graph.scopeId,
      phaseId: "phase_synthesis_01", expectedGraphVersion: resubmitted.version,
      reviewId: "review_synthesis_accept_02", decision: "accept" });
    const completed = await graphStore.completeProject({ runId, projectId: graph.projectId, completedAt: at });
    assert.equal(completed.status, "completed");
    assert.equal(completed.phases.every((phase) => phase.status === "completed"), true);
    assert.equal(completed.tasks.every((task) => task.status === "completed"), true);

    const replayed = await graphStore.read(runId, graph.projectId);
    assert.deepEqual(replayed, completed);
    assert.equal(replayed?.verifications.length, 4);
  });
});

test("legacy caller-authored verification cannot satisfy trusted task completion", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts) => {
    await graphStore.create(graph);
    await approveAndStartProject(graphStore, runId, graph.projectId);
    await graphStore.startPhase({ runId, projectId: graph.projectId, phaseId: "phase_research_01", startedAt: at });
    await graphStore.startTask({
      runId, projectId: graph.projectId, taskId: "task_research_a", workerId: "worker-a",
      startedAt: at, leaseDurationMs: 30000
    });
    const legacyArtifact = await artifacts.put({
      runId, projectId: graph.projectId, taskId: "task_research_a", attempt: 1, contractId: "research_a"
    }, Buffer.from("legacy caller-authored output"));
    await graphStore.recordVerification({
      runId, projectId: graph.projectId, ownerKind: "task", ownerId: "task_research_a",
      criterionId: "criterion_research_a", attempt: 1, result: "passed",
      evidenceRef: legacyArtifact.artifactRef, evidenceSha256: legacyArtifact.sha256,
      note: "Caller-authored legacy verification.", verifier: "forged-independent-verifier", verifiedAt: at
    });
    const state = await graphStore.read(runId, graph.projectId);
    assert.equal(state?.verifications[0]?.trusted, false);
    await assert.rejects(() => graphStore.completeTask({
      runId, projectId: graph.projectId, taskId: "task_research_a", attempt: 1,
      outputs: [{ contractId: "research_a", artifactRef: legacyArtifact.artifactRef, sha256: legacyArtifact.sha256 }],
      completedAt: at
    }), /no passing evidence/);
  });
});

test("legacy caller-authored phase review cannot satisfy required phase closure", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts) => {
    await graphStore.create(graph);
    await approveAndStartProject(graphStore, runId, graph.projectId);
    await graphStore.startPhase({ runId, projectId: graph.projectId, phaseId: "phase_research_01", startedAt: at });

    await graphStore.startTask({
      runId, projectId: graph.projectId, taskId: "task_research_a", workerId: "worker-a",
      startedAt: at, leaseDurationMs: 30000
    });
    const outputA = await verifyTask(graphStore, runId, "task_research_a", "criterion_research_a", 1, artifacts);
    await graphStore.completeTask({
      runId, projectId: graph.projectId, taskId: "task_research_a", attempt: 1,
      outputs: [{ contractId: "research_a", artifactRef: outputA.artifactRef, sha256: outputA.sha256 }],
      completedAt: at
    });

    await graphStore.startTask({
      runId, projectId: graph.projectId, taskId: "task_research_b", workerId: "worker-b",
      startedAt: at, leaseDurationMs: 30000
    });
    const outputB = await verifyTask(graphStore, runId, "task_research_b", "criterion_research_b", 1, artifacts);
    await graphStore.completeTask({
      runId, projectId: graph.projectId, taskId: "task_research_b", attempt: 1,
      outputs: [{ contractId: "research_b", artifactRef: outputB.artifactRef, sha256: outputB.sha256 }],
      completedAt: at
    });

    await graphStore.recordVerification({
      runId, projectId: graph.projectId, ownerKind: "phase", ownerId: "phase_research_01",
      criterionId: "criterion_research_gate", attempt: 0, result: "passed",
      evidenceRef: "review:caller-authored", evidenceSha256: sha,
      note: "Forged human review.", verifier: "human-review", verifiedAt: at
    });
    await assert.rejects(() => graphStore.completePhase({
      runId, projectId: graph.projectId, phaseId: "phase_research_01",
      evidenceRefs: [outputA.artifactRef, outputB.artifactRef, "review:caller-authored"],
      completedAt: at
    }), /no passing evidence/);
  });
});

test("milestone review events replay into the project projection with actor and decision history", async () => {
  await withGraph(async (graphStore, runId, graph, _artifacts, _ledger, _policy, board) => {
    const created = await graphStore.create(graph);
    const head = await board.readEvents({ runId, afterSeq: -1, limit: 500 });
    const review = {
      schemaVersion: 1 as const,
      reviewId: "review_milestone_0001",
      projectId: graph.projectId,
      scopeId: graph.scopeId,
      phaseId: "phase_research_01",
      expectedGraphVersion: created.version,
      decision: "request_changes" as const,
      reviewerUserId: "local-user",
      reviewerSessionId: "123e4567-e89b-42d3-a456-426614174000",
      comment: "Include the missing evidence comparison.",
      recordedAt: at
    };
    await board.append({
      runId,
      expectedLastSeq: head.cursor.seq,
      idempotencyKey: "project-milestone-review:review_milestone_0001",
      event: { type: "collaboration.project.milestone.review.recorded", payload: review }
    });
    const replayed = await graphStore.read(runId, graph.projectId);
    assert.ok(replayed);
    assert.deepEqual(replayed.milestoneReviews, [review]);
    assert.equal(replayed.version, created.version);
  });
});

test("scheduler snapshot is deterministic, read-only, and reports expired leases without reclaiming them", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts) => {
    await graphStore.create(graph);
    await graphStore.approve({ runId, projectId: graph.projectId, approvedBy: "user", approvedAt: at });
    const approved = await graphStore.read(runId, graph.projectId);
    assert.ok(approved);
    const blocked = getProjectScheduleSnapshot(approved, at);
    assert.equal(blocked.executionEnabled, false);
    assert.deepEqual(blocked.startablePhases, []);
    assert.deepEqual(blocked.readyTasks, []);
    assert.deepEqual(blocked.expiredLeases, []);

    await graphStore.startProject({ runId, projectId: graph.projectId, startedAt: at });
    const running = await graphStore.read(runId, graph.projectId);
    assert.ok(running);
    const projectStarted = getProjectScheduleSnapshot(running, at);
    assert.equal(projectStarted.executionEnabled, true);
    assert.deepEqual(projectStarted.startablePhases.map((phase) => phase.phaseId), ["phase_research_01"]);

    await graphStore.startPhase({ runId, projectId: graph.projectId, phaseId: "phase_research_01", startedAt: at });
    await graphStore.startTask({
      runId, projectId: graph.projectId, taskId: "task_research_a", workerId: "worker-a",
      startedAt: at, leaseDurationMs: 1000
    });
    const expiredAt = "2026-12-30T12:00:02.000Z";
    const stateBefore = await graphStore.read(runId, graph.projectId);
    assert.ok(stateBefore);
    const snapshot = getProjectScheduleSnapshot(stateBefore, expiredAt);
    assert.equal(snapshot.expiredLeases.length, 1);
    assert.deepEqual(snapshot.expiredLeases[0], {
      taskId: "task_research_a",
      attempt: 1,
      workerId: "worker-a",
      leaseExpiresAt: "2026-12-30T12:00:01.000Z",
      retryBudgetAvailable: true
    });
    assert.equal((await graphStore.read(runId, graph.projectId))?.tasks.find((task) => task.taskId === "task_research_a")?.status, "running");
  });
});

test("shared resource capacity bounds concurrent task admission", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts) => {
    await graphStore.create(graph);
    await approveAndStartProject(graphStore, runId, graph.projectId);
    await graphStore.startPhase({ runId, projectId: graph.projectId, phaseId: "phase_research_01", startedAt: at });
    await graphStore.startTask({
      runId, projectId: graph.projectId, taskId: "task_research_a", workerId: "worker-a",
      startedAt: at, leaseDurationMs: 30000
    });
    assert.deepEqual((await graphStore.readyTasks(runId, graph.projectId)).map((item) => item.taskId), ["task_research_b"]);
  });
});

test("verification failure can be retried, but attempt and output budgets remain enforced", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts) => {
    await graphStore.create(graph);
    await approveAndStartProject(graphStore, runId, graph.projectId);
    await graphStore.startPhase({ runId, projectId: graph.projectId, phaseId: "phase_research_01", startedAt: at });
    await graphStore.startTask({
      runId, projectId: graph.projectId, taskId: "task_research_a", workerId: "worker-a",
      startedAt: at, leaseDurationMs: 30000
    });
    await graphStore.recordVerification({
      runId, projectId: graph.projectId, ownerKind: "task", ownerId: "task_research_a",
      criterionId: "criterion_research_a", attempt: 1, result: "failed",
      evidenceRef: "artifact:failed-check", evidenceSha256: sha,
      note: "Evidence coverage incomplete.", verifier: "independent-verifier", verifiedAt: at
    });
    await graphStore.retryTask({
      runId, projectId: graph.projectId, taskId: "task_research_a",
      reason: "Address missing evidence.", queuedAt: at
    });
    await graphStore.startTask({
      runId, projectId: graph.projectId, taskId: "task_research_a", workerId: "worker-a-retry",
      startedAt: at, leaseDurationMs: 30000
    });
    const retryOutput = await verifyTask(graphStore, runId, "task_research_a", "criterion_research_a", 2, artifacts);
    await graphStore.completeTask({
      runId, projectId: graph.projectId, taskId: "task_research_a", attempt: 2,
      outputs: [{ contractId: "research_a", artifactRef: retryOutput.artifactRef, sha256: retryOutput.sha256 }],
      completedAt: at
    });
    const state = await graphStore.read(runId, graph.projectId);
    assert.equal(state?.tasks.find((item) => item.taskId === "task_research_a")?.attemptCount, 2);
    assert.equal(state?.verifications.length, 2);
    await assert.rejects(
      () => graphStore.retryTask({
        runId, projectId: graph.projectId, taskId: "task_research_a",
        reason: "Should exceed budget.", queuedAt: at
      }),
      /Only a failed/
    );
  });
});

test("project action IDs are idempotent and cannot be reused for different content", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts) => {
    await graphStore.create(graph);
    const first = await graphStore.approve({
      runId, projectId: graph.projectId, approvedBy: "user", approvedAt: at,
      actionId: "action_stable_01"
    });
    const duplicate = await graphStore.approve({
      runId, projectId: graph.projectId, approvedBy: "user", approvedAt: at,
      actionId: "action_stable_01"
    });
    assert.equal(first.version, 2);
    assert.equal(duplicate.version, 2);
    await assert.rejects(
      () => graphStore.startProject({
        runId, projectId: graph.projectId, startedAt: at, actionId: "action_stable_01"
      }),
      /reused with different/
    );
  });
});


test("exclusive resource requirements prevent concurrent admission", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts) => {
    const exclusiveGraph = projectExecutionGraphSchema.parse({
      ...graph,
      tasks: graph.tasks.map((task) => task.taskId === "task_research_a"
        ? { ...task, resources: [{ resourceId: "research_slots", units: 1, mode: "exclusive" }] }
        : task)
    });
    await graphStore.create(exclusiveGraph);
    await approveAndStartProject(graphStore, runId, exclusiveGraph.projectId);
    await graphStore.startPhase({
      runId, projectId: exclusiveGraph.projectId, phaseId: "phase_research_01", startedAt: at
    });
    await graphStore.startTask({
      runId, projectId: exclusiveGraph.projectId, taskId: "task_research_a", workerId: "exclusive-worker",
      startedAt: at, leaseDurationMs: 30000
    });
    assert.deepEqual(await graphStore.readyTasks(runId, exclusiveGraph.projectId), []);
  });
});

test("expired worker leases requeue with fencing attempts and never exceed the attempt budget", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts) => {
    await graphStore.create(graph);
    await approveAndStartProject(graphStore, runId, graph.projectId);
    await graphStore.startPhase({ runId, projectId: graph.projectId, phaseId: "phase_research_01", startedAt: at });

    await graphStore.startTask({
      runId, projectId: graph.projectId, taskId: "task_research_a", workerId: "worker-attempt-1",
      startedAt: at, leaseDurationMs: 1000
    });
    const reclaimed = await graphStore.reclaimExpiredTask({
      runId, projectId: graph.projectId, taskId: "task_research_a",
      now: "2026-12-30T12:00:02.000Z"
    });
    assert.equal(reclaimed.tasks.find((item) => item.taskId === "task_research_a")?.status, "pending");
    assert.equal(reclaimed.tasks.find((item) => item.taskId === "task_research_a")?.attemptCount, 1);

    await graphStore.startTask({
      runId, projectId: graph.projectId, taskId: "task_research_a", workerId: "worker-attempt-2",
      startedAt: "2026-12-30T12:00:02.000Z", leaseDurationMs: 1000
    });
    await assert.rejects(
      () => graphStore.reclaimExpiredTask({
        runId, projectId: graph.projectId, taskId: "task_research_a",
        now: "2026-12-30T12:00:04.000Z"
      }),
      /attempt budget is exhausted/
    );
    const state = await graphStore.read(runId, graph.projectId);
    assert.equal(state?.tasks.find((item) => item.taskId === "task_research_a")?.status, "running");
    assert.equal(state?.tasks.find((item) => item.taskId === "task_research_a")?.attemptCount, 2);
  });
});


test("graph validation rejects undeclared cross-phase dependencies and required tasks without required acceptance", () => {
  const base = makeGraph("run_12345678");
  const missingPhaseDependency = {
    ...base,
    phases: [base.phases[0]!, { ...base.phases[1]!, dependsOnPhaseIds: [] }]
  };
  assert.throws(
    () => projectExecutionGraphSchema.parse(missingPhaseDependency),
    /cross-phase task dependency must also be declared/
  );

  const missingTaskCriterion = {
    ...base,
    tasks: base.tasks.map((task) => task.taskId === "task_research_a"
      ? { ...task, acceptanceCriterionIds: [] }
      : task),
    acceptanceCriteria: base.acceptanceCriteria.filter((criterion) => criterion.criterionId !== "criterion_research_a")
  };
  assert.throws(
    () => projectExecutionGraphSchema.parse(missingTaskCriterion),
    /Every required task must have at least one required acceptance criterion/
  );
});

test("phase closure waits for pending optional work instead of silently skipping it", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts) => {
    const optionalGraph = projectExecutionGraphSchema.parse({
      ...graph,
      tasks: graph.tasks.map((task) => task.taskId === "task_research_b"
        ? { ...task, required: false }
        : task.taskId === "task_synthesis_a"
          ? { ...task, dependsOnTaskIds: ["task_research_a"] }
          : task)
    });
    await graphStore.create(optionalGraph);
    await approveAndStartProject(graphStore, runId, optionalGraph.projectId);
    await graphStore.startPhase({
      runId, projectId: optionalGraph.projectId, phaseId: "phase_research_01", startedAt: at
    });
    await graphStore.startTask({
      runId, projectId: optionalGraph.projectId, taskId: "task_research_a", workerId: "worker-a",
      startedAt: at, leaseDurationMs: 30000
    });
    const researchA = await verifyTask(graphStore, runId, "task_research_a", "criterion_research_a", 1, artifacts);
    await graphStore.completeTask({
      runId, projectId: optionalGraph.projectId, taskId: "task_research_a", attempt: 1,
      outputs: [{ contractId: "research_a", artifactRef: researchA.artifactRef, sha256: researchA.sha256 }],
      completedAt: at
    });
    await graphStore.recordVerification({
      runId, projectId: optionalGraph.projectId, ownerKind: "phase", ownerId: "phase_research_01",
      criterionId: "criterion_research_gate", attempt: 0, result: "passed",
      evidenceRef: "artifact:research-gate", evidenceSha256: sha,
      note: "Phase gate passed.", verifier: "human-review", verifiedAt: at
    });
    await assert.rejects(
      () => graphStore.completePhase({
        runId, projectId: optionalGraph.projectId, phaseId: "phase_research_01",
        evidenceRefs: ["artifact:research-a"], completedAt: at
      }),
      /while any task is pending/
    );
  });
});

test("task leases cannot exceed the task's declared execution timeout", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts) => {
    await graphStore.create(graph);
    await approveAndStartProject(graphStore, runId, graph.projectId);
    await graphStore.startPhase({ runId, projectId: graph.projectId, phaseId: "phase_research_01", startedAt: at });
    await assert.rejects(
      () => graphStore.startTask({
        runId, projectId: graph.projectId, taskId: "task_research_a", workerId: "worker-a",
        startedAt: at, leaseDurationMs: 60001
      }),
      /cannot exceed the approved task timeout budget/
    );
  });
});

test("a task cannot be requeued from a verifying state without failed evidence or an expired lease", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts) => {
    await graphStore.create(graph);
    await approveAndStartProject(graphStore, runId, graph.projectId);
    await graphStore.startPhase({ runId, projectId: graph.projectId, phaseId: "phase_research_01", startedAt: at });
    await graphStore.startTask({
      runId, projectId: graph.projectId, taskId: "task_research_a", workerId: "worker-a",
      startedAt: at, leaseDurationMs: 30000
    });
    const researchA = await verifyTask(graphStore, runId, "task_research_a", "criterion_research_a", 1, artifacts);
    await assert.rejects(
      () => graphStore.retryTask({
        runId, projectId: graph.projectId, taskId: "task_research_a",
        reason: "No failed evidence exists.", queuedAt: at
      }),
      /Only a failed task/
    );
  });
});

test("scheduler recovery replays stable dispatch identities and handles expired lease budgets", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts, ledger, policy) => {
    await graphStore.create(graph);
    await approveAndStartProject(graphStore, runId, graph.projectId);
    await graphStore.startPhase({ runId, projectId: graph.projectId, phaseId: "phase_research_01", startedAt: at });
    const scheduler = new ProjectExecutionScheduler(graphStore, ledger, policy);
    const first = await scheduler.recoverAndClaim({
      runId, projectId: graph.projectId, workerId: "scheduler-worker-a", now: at, leaseDurationMs: 1000
    });
    assert.equal(first.dispatchCandidates.length, 2);
    const restarted = new ProjectExecutionScheduler(graphStore, ledger, policy);
    const replayed = await restarted.recoverAndClaim({
      runId, projectId: graph.projectId, workerId: "scheduler-worker-b", now: at, leaseDurationMs: 1000
    });
    assert.deepEqual(replayed.dispatchCandidates.map((item) => item.dispatchId), first.dispatchCandidates.map((item) => item.dispatchId));
    assert.ok(replayed.dispatchCandidates.every((item) => item.workerId === "scheduler-worker-a" && item.attempt === 1));

    const reclaimed = await restarted.recoverAndClaim({
      runId, projectId: graph.projectId, workerId: "scheduler-worker-b",
      now: "2026-12-30T12:00:02.000Z", leaseDurationMs: 1000
    });
    assert.deepEqual(reclaimed.recoveredExpiredTaskIds.sort(), ["task_research_a", "task_research_b"]);
    assert.ok(reclaimed.dispatchCandidates.every((item) => item.attempt === 2));
    const exhausted = await restarted.recoverAndClaim({
      runId, projectId: graph.projectId, workerId: "scheduler-worker-c",
      now: "2026-12-30T12:00:04.000Z", leaseDurationMs: 1000
    });
    assert.deepEqual(exhausted.exhaustedExpiredTaskIds.sort(), ["task_research_a", "task_research_b"]);
    assert.deepEqual(exhausted.dispatchCandidates, []);
    assert.deepEqual((await graphStore.read(runId, graph.projectId))?.tasks.map((task) => task.status).sort(), ["failed", "failed", "pending"]);
  });
});

test("scheduler fails closed when policy is disabled and records the authorization decision", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts, ledger, policy) => {
    await graphStore.create(graph);
    await approveAndStartProject(graphStore, runId, graph.projectId);
    await graphStore.startPhase({ runId, projectId: graph.projectId, phaseId: "phase_research_01", startedAt: at });
    const disabledPolicy = { ...policy, enabled: false };
    const result = await new ProjectExecutionScheduler(graphStore, ledger, disabledPolicy).recoverAndClaim({
      runId, projectId: graph.projectId, workerId: "scheduler-worker", now: at, leaseDurationMs: 1000
    });
    assert.deepEqual(result.dispatchCandidates, []);
    assert.deepEqual(result.authorizationRequiredTaskIds, ["task_research_a", "task_research_b"]);
    assert.deepEqual((await graphStore.read(runId, graph.projectId))?.tasks.filter((task) => task.status === "running"), []);
    const actionId = "scheduler_action_" + createHash("sha256").update(["task-authorization", graph.projectId, "task_research_a", "1"].join("\\0")).digest("hex");
    const recorded = await ledger.findRecordedDecision({
      runId, projectId: graph.projectId, scopeId: graph.scopeId, actionId,
      policyId: disabledPolicy.policyId, policyVersion: disabledPolicy.version
    });
    assert.equal(recorded?.outcome, "human_authorization_required");
    assert.equal(recorded?.category, "research");
    assert.ok(recorded?.reasonCodes.includes("policy_disabled"));
  });
});

test("scheduler reports task-level human review requirements separately", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts, ledger, policy) => {
    const guardedGraph = projectExecutionGraphSchema.parse({
      ...graph,
      acceptanceCriteria: graph.acceptanceCriteria.map((criterion) => criterion.criterionId === "criterion_research_a"
        ? { ...criterion, verificationMethod: "human_review" }
        : criterion)
    });
    await graphStore.create(guardedGraph);
    await approveAndStartProject(graphStore, runId, guardedGraph.projectId);
    await graphStore.startPhase({ runId, projectId: guardedGraph.projectId, phaseId: "phase_research_01", startedAt: at });
    const result = await new ProjectExecutionScheduler(graphStore, ledger, policy).recoverAndClaim({
      runId, projectId: guardedGraph.projectId, workerId: "scheduler-worker", now: at, leaseDurationMs: 1000
    });
    assert.deepEqual(result.reviewRequiredTaskIds, ["task_research_a"]);
    assert.deepEqual(result.dispatchCandidates.map((item) => item.taskId), ["task_research_b"]);
    assert.deepEqual(result.authorizationRequiredTaskIds, []);
  });
});

test("replayed running tasks are not dispatched under a different policy version", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts, ledger, policy) => {
    await graphStore.create(graph);
    await approveAndStartProject(graphStore, runId, graph.projectId);
    await graphStore.startPhase({ runId, projectId: graph.projectId, phaseId: "phase_research_01", startedAt: at });
    const initial = await new ProjectExecutionScheduler(graphStore, ledger, policy).recoverAndClaim({
      runId, projectId: graph.projectId, workerId: "scheduler-worker", now: at, leaseDurationMs: 1000
    });
    assert.equal(initial.dispatchCandidates.length, 2);
    const revisedPolicy = { ...policy, version: policy.version + 1 };
    const replayed = await new ProjectExecutionScheduler(graphStore, ledger, revisedPolicy).recoverAndClaim({
      runId, projectId: graph.projectId, workerId: "scheduler-worker-2", now: at, leaseDurationMs: 1000
    });
    assert.deepEqual(replayed.dispatchCandidates, []);
    assert.deepEqual(replayed.authorizationRequiredTaskIds, ["task_research_a", "task_research_b"]);
  });
});
test("scheduler never implicitly claims Forge tasks", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts, ledger, policy) => {
    const guardedGraph = projectExecutionGraphSchema.parse({
      ...graph,
      tasks: graph.tasks.map((task) => task.taskId === "task_research_a"
        ? { ...task, executionTarget: "forge" }
        : task)
    });
    await graphStore.create(guardedGraph);
    await approveAndStartProject(graphStore, runId, guardedGraph.projectId);
    await graphStore.startPhase({ runId, projectId: guardedGraph.projectId, phaseId: "phase_research_01", startedAt: at });
    const result = await new ProjectExecutionScheduler(graphStore, ledger, policy).recoverAndClaim({
      runId, projectId: guardedGraph.projectId, workerId: "scheduler-worker", now: at, leaseDurationMs: 1000
    });
    assert.deepEqual(result.dispatchCandidates.map((item) => item.taskId), ["task_research_b"]);
    assert.deepEqual(result.authorizationRequiredTaskIds, ["task_research_a"]);
    assert.equal((await graphStore.read(runId, guardedGraph.projectId))?.tasks.find((task) => task.taskId === "task_research_a")?.status, "pending");
  });
});

test("concurrent scheduler instances converge on the same durable claims and dispatch IDs", async () => {
  await withGraph(async (graphStore, runId, graph, artifacts, ledger, policy) => {
    await graphStore.create(graph);
    await approveAndStartProject(graphStore, runId, graph.projectId);
    await graphStore.startPhase({ runId, projectId: graph.projectId, phaseId: "phase_research_01", startedAt: at });
    const left = new ProjectExecutionScheduler(graphStore, ledger, policy);
    const right = new ProjectExecutionScheduler(graphStore, ledger, policy);
    const input = { runId, projectId: graph.projectId, now: at, leaseDurationMs: 1000 };
    const results = await Promise.all([
      left.recoverAndClaim({ ...input, workerId: "scheduler-left" }),
      right.recoverAndClaim({ ...input, workerId: "scheduler-right" })
    ]);
    assert.deepEqual(
      results[0]!.dispatchCandidates.map((item) => item.dispatchId).sort(),
      results[1]!.dispatchCandidates.map((item) => item.dispatchId).sort()
    );
    const state = await graphStore.read(runId, graph.projectId);
    assert.equal(state?.tasks.filter((task) => task.status === "running").length, 2);
    assert.ok(state?.tasks.filter((task) => task.status === "running").every((task) =>
      task.attemptCount === 1 && (task.workerId === "scheduler-left" || task.workerId === "scheduler-right")
    ));
  });
});


test("legacy graph tasks without a category normalize to unclassified and unknown categories fail closed", () => {
  const graph = makeGraph("run_category_contract");
  const legacy = projectExecutionGraphSchema.parse({
    ...graph,
    tasks: graph.tasks.map(({ category: _category, ...task }) => task)
  });
  assert.ok(legacy.tasks.every((task) => task.category === "unclassified"));
  assert.throws(() => projectExecutionGraphSchema.parse({
    ...graph,
    tasks: graph.tasks.map((task, index) => index === 0 ? { ...task, category: "not-a-category" } : task)
  }));
});
