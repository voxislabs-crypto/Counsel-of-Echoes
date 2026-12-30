import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { RunStore } from "../store/runStore.js";
import type { RunRequest } from "../core/schemas.js";
import { RunStoreBlackboardAdapter } from "./collaborationBlackboard.js";
import { ProjectExecutionGraphStore } from "./projectExecutionGraph.js";
import {
  projectExecutionGraphProposalEventSchema,
  projectExecutionGraphSchema,
  type ProjectExecutionGraph
} from "./projectExecutionGraphContracts.js";

const at = "2026-12-30T18:00:00.000Z";
const digest = "a".repeat(64);
const request: RunRequest = {
  question: "Propose a durable project execution graph and require explicit approval.",
  context: "",
  research: false,
  lens: "general",
  mode: "mock"
};

async function withProposalFixture(
  callback: (input: {
    store: RunStore;
    graphStore: ProjectExecutionGraphStore;
    runId: string;
    graph: ProjectExecutionGraph;
  }) => Promise<void>
): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), "coe-project-proposal-"));
  try {
    const store = new RunStore(directory);
    await store.initialize();
    const run = store.createRun(request);
    await store.appendEvent(run.runId, {
      type: "run.started",
      payload: { question: request.question }
    });
    const graph = makeGraph(run.runId);
    const graphStore = new ProjectExecutionGraphStore(new RunStoreBlackboardAdapter(store));
    await callback({ store, graphStore, runId: run.runId, graph });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function makeGraph(runId: string): ProjectExecutionGraph {
  return projectExecutionGraphSchema.parse({
    schemaVersion: 1,
    projectId: "project_proposal_01",
    runId,
    scopeId: "scope_proposal_01",
    objective: "Produce one verified artifact under an explicitly approved project plan.",
    phases: [{
      phaseId: "phase_delivery_01",
      title: "Delivery",
      description: "Produce and verify the requested artifact.",
      dependsOnPhaseIds: [],
      taskIds: ["task_delivery_01"],
      acceptanceCriterionIds: [],
      required: true
    }],
    tasks: [{
      taskId: "task_delivery_01",
      phaseId: "phase_delivery_01",
      title: "Produce artifact",
      description: "Produce a candidate artifact and verify its integrity.",
      dependsOnTaskIds: [],
      requiredCapabilities: ["reasoning", "structured_output"],
      resources: [],
      inputArtifactRefs: [],
      outputContracts: [{
        contractId: "output_delivery_01",
        description: "Verified output artifact",
        required: true
      }],
      acceptanceCriterionIds: ["criterion_delivery_01"],
      category: "research",
      executionTarget: "council",
      priority: 80,
      required: true,
      budgets: {
        maxAttempts: 2,
        timeoutMs: 60000,
        maxOutputChars: 8000,
        maxProviderCalls: 3
      }
    }],
    acceptanceCriteria: [{
      criterionId: "criterion_delivery_01",
      ownerKind: "task",
      ownerId: "task_delivery_01",
      description: "The output artifact matches its declared integrity contract.",
      verificationMethod: "artifact_integrity",
      required: true
    }],
    resources: [],
    maxParallelTasks: 1,
    constraints: ["Do not deploy."],
    assumptions: ["The artifact is produced in a bounded candidate workspace."],
    openQuestions: ["Which downstream environment should receive a future release?"],
    createdAt: at
  });
}

function provenance(runId: string, eventCount = 1) {
  return {
    schemaVersion: 1 as const,
    sourceRunId: runId,
    sourceEventCount: eventCount,
    sourceHeadSeq: eventCount - 1,
    draftHash: digest,
    planner: {
      seatId: "claude" as const,
      providerId: "anthropic",
      modelId: "claude-planning-model"
    },
    proposedAt: at
  };
}

test("proposal provenance event binds the graph to the source run and planner identity", () => {
  const graph = makeGraph("run_proposal_01");
  const valid = projectExecutionGraphProposalEventSchema.parse({
    graph,
    provenance: provenance(graph.runId)
  });
  assert.equal(valid.provenance.planner.seatId, "claude");
  assert.throws(() => projectExecutionGraphProposalEventSchema.parse({
    graph,
    provenance: { ...provenance(graph.runId), sourceRunId: "run_other_01" }
  }));
  assert.throws(() => projectExecutionGraphProposalEventSchema.parse({
    graph,
    provenance: { ...provenance(graph.runId), sourceHeadSeq: 4 }
  }));
});

test("persisted proposal is durable, replayable, idempotent, and cannot start before approval", async () => {
  await withProposalFixture(async ({ store, graphStore, runId, graph }) => {
    const source = provenance(runId);
    const proposed = await graphStore.persistProposal({ graph, provenance: source });
    assert.equal(proposed.status, "proposed");
    assert.deepEqual(proposed.proposalProvenance, source);
    assert.equal(proposed.approvedBy, null);
    assert.equal((await graphStore.readyTasks(runId, graph.projectId)).length, 0);

    const persistedRun = store.getRun(runId);
    assert.ok(persistedRun);
    assert.equal(persistedRun.events.filter((event) => event.type === "collaboration.project.graph.proposed").length, 1);
    assert.equal(persistedRun.events.some((event) => event.type === "collaboration.project.graph.created"), false);

    await assert.rejects(
      () => graphStore.startProject({ runId, projectId: graph.projectId, startedAt: at }),
      /prior graph approval/
    );

    const replayed = await graphStore.read(runId, graph.projectId);
    assert.deepEqual(replayed, proposed);

    const duplicate = await graphStore.persistProposal({ graph, provenance: source });
    assert.deepEqual(duplicate, proposed);
    assert.equal(duplicate.cursor.seq, proposed.cursor.seq);

    const throughCreate = await graphStore.create(graph);
    assert.deepEqual(throughCreate, proposed);
    assert.equal(store.getRun(runId)?.events.filter((event) => event.type === "collaboration.project.graph.proposed").length, 1);
  });
});

test("approval requires the current proposal hash and persists an exact-hash approval", async () => {
  await withProposalFixture(async ({ graphStore, runId, graph }) => {
    const source = provenance(runId);
    await graphStore.persistProposal({ graph, provenance: source });

    await assert.rejects(
      () => graphStore.approveProposal({
        runId,
        projectId: graph.projectId,
        expectedDraftHash: "b".repeat(64),
        approvedBy: "user",
        approvedAt: at
      }),
      /does not match the currently persisted proposal/
    );

    const approved = await graphStore.approveProposal({
      runId,
      projectId: graph.projectId,
      expectedDraftHash: source.draftHash,
      approvedBy: "user",
      approvedAt: at,
      actionId: "proposal_approval_01"
    });
    assert.equal(approved.status, "approved");
    assert.equal(approved.approvedBy, "user");
    assert.equal(approved.approvedAt, at);
    assert.equal(approved.proposalProvenance?.draftHash, source.draftHash);

    const replayed = await graphStore.read(runId, graph.projectId);
    assert.deepEqual(replayed, approved);
  });
});

test("proposal persistence rejects a source run that changed after planning", async () => {
  await withProposalFixture(async ({ store, graphStore, runId, graph }) => {
    const stale = provenance(runId);
    await store.appendEvent(runId, {
      type: "run.completed",
      payload: { confidenceBand: "medium" }
    });
    await assert.rejects(
      () => graphStore.persistProposal({ graph, provenance: stale }),
      /Source Council run changed/
    );
    assert.equal(await graphStore.read(runId, graph.projectId), null);
  });
});

test("proposal identity cannot be silently replaced by another graph or draft hash", async () => {
  await withProposalFixture(async ({ graphStore, runId, graph }) => {
    const source = provenance(runId);
    await graphStore.persistProposal({ graph, provenance: source });

    await assert.rejects(
      () => graphStore.persistProposal({
        graph,
        provenance: { ...source, draftHash: "c".repeat(64) }
      }),
      /different immutable proposal or provenance/
    );

    const changedGraph = projectExecutionGraphSchema.parse({
      ...graph,
      objective: "A different objective must not reuse the persisted project identity."
    });
    await assert.rejects(
      () => graphStore.persistProposal({ graph: changedGraph, provenance: source }),
      /different immutable proposal or provenance/
    );
  });
});