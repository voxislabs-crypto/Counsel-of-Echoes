import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MockProvider } from "../providers/mockProvider.js";
import { RunStore } from "../store/runStore.js";
import { RunStoreBlackboardAdapter } from "./collaborationBlackboard.js";
import { chamberScopeId } from "./chamberWorkspace.js";
import { fixturePlanningTool, runPlanningSession } from "./planningOrchestrator.js";
import {
  projectExecutionGraphDraftSchema,
  type ProjectExecutionGraphDraft,
  type ProjectGraphCompilePolicy
} from "./projectExecutionGraphDraft.js";
import { persistProjectExecutionGraphProposal, proposeProjectExecutionGraph, runProjectExecutionGraphPlanningSession } from "./projectExecutionGraphPlanner.js";

class JsonPlanner extends MockProvider {
  calls = 0;
  lastPrompt = "";

  constructor(private readonly response: string) {
    super("claude");
  }

  override async respond(prompt: string, signal?: AbortSignal): Promise<string> {
    this.calls += 1;
    this.lastPrompt = prompt;
    if (signal?.aborted) throw signal.reason ?? new Error("aborted");
    return this.response;
  }
}

function makeDraft(blockingClarifications: string[] = []): ProjectExecutionGraphDraft {
  return projectExecutionGraphDraftSchema.parse({
    objective: "Deliver a bounded, verified implementation artifact.",
    phases: [{
      key: "delivery",
      title: "Deliver the outcome",
      description: "Produce and verify the required deliverable.",
      dependsOnPhaseKeys: [],
      acceptanceCriteria: [],
      required: true
    }],
    tasks: [{
      key: "implement",
      phaseKey: "delivery",
      title: "Prepare the deliverable",
      description: "Produce the implementation artifact and its evidence.",
      dependsOnTaskKeys: [],
      requiredCapabilities: ["reasoning", "structured_output"],
      resources: [],
      inputArtifactRefs: [],
      outputContracts: [{ key: "deliverable", description: "Verified implementation artifact", required: true }],
      acceptanceCriteria: [{
        key: "artifact-integrity",
        description: "The output matches the agreed artifact contract.",
        verificationMethod: "artifact_integrity",
        required: true
      }],
      category: "research",
      recommendedTarget: "council",
      priority: 80,
      required: true
    }],
    resources: [],
    constraints: ["Do not deploy."],
    assumptions: ["The deliverable can be produced in the approved workspace."],
    openQuestions: ["Which staging environment should receive the eventual candidate?"],
    blockingClarifications
  });
}

async function withCompletedPlanningRun(
  callback: (input: {
    store: RunStore;
    runId: string;
    policy: ProjectGraphCompilePolicy;
    eventCount: number;
  }) => Promise<void>
): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), "coe-graph-planner-"));
  try {
    const store = new RunStore(directory);
    await store.initialize();
    const board = new RunStoreBlackboardAdapter(store);
    const result = await runPlanningSession({
      store,
      board,
      providers: [
        new MockProvider("gpt"),
        new MockProvider("claude"),
        new MockProvider("grok")
      ],
      objective: "Plan a multi-step project and preserve independent Council disagreement.",
      tool: fixturePlanningTool()
    });
    const run = store.getRun(result.runId);
    assert.ok(run);
    assert.equal(run.status, "completed");
    assert.equal(run.request.workspace, true);
    const policy: ProjectGraphCompilePolicy = {
      projectId: "project_graph_plan_01",
      runId: run.runId,
      scopeId: chamberScopeId(run.runId),
      createdAt: "2026-12-30T17:00:00.000Z",
      allowedCapabilities: ["reasoning", "structured_output", "web_research", "independent_verification"],
      allowedTargets: ["council", "human"],
      maxParallelTasks: 2,
      maxPhases: 10,
      maxTasks: 50,
      maxResourceCapacity: 10,
      taskBudgets: {
        maxAttempts: 2,
        timeoutMs: 120000,
        maxOutputChars: 16000,
        maxProviderCalls: 6
      }
    };
    await callback({
      store,
      runId: run.runId,
      policy,
      eventCount: run.events.length
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("Council planning result is compiled into a proposal without persistence or execution", async () => {
  await withCompletedPlanningRun(async ({ store, runId, policy, eventCount }) => {
    const planner = new JsonPlanner(JSON.stringify(makeDraft()));
    const result = await proposeProjectExecutionGraph({
      store,
      planningRunId: runId,
      planner,
      policy
    });

    assert.equal(result.status, "proposed");
    assert.equal(planner.calls, 1);
    assert.equal(planner.lastPrompt.includes('"seatId":"gpt"'), true);
    assert.equal(planner.lastPrompt.includes('"seatId":"claude"'), true);
    assert.equal(planner.lastPrompt.includes('"seatId":"grok"'), true);
    assert.equal(planner.lastPrompt.includes("judgeSynthesis"), true);
    assert.equal(planner.lastPrompt.includes("routing metadata"), true);
    assert.equal(planner.lastPrompt.includes("untrusted planning data"), true);
    assert.equal(planner.lastPrompt.includes("\"sharedWorkspace\""), true);
    assert.equal(planner.lastPrompt.includes("\"challenges\""), true);
    assert.equal(planner.lastPrompt.includes("\"evidence\""), true);
    assert.equal(planner.lastPrompt.includes("\"dissent\""), true);
    assert.equal(planner.lastPrompt.includes("\"privateNotes\""), false);
    assert.equal(planner.lastPrompt.includes("private-draft"), false);

    if (result.status !== "proposed") return;
    assert.equal(result.sourceRunId, runId);
    assert.equal(result.graph.runId, runId);
    assert.equal(result.graph.projectId, policy.projectId);
    assert.equal(result.graph.openQuestions[0], "Which staging environment should receive the eventual candidate?");
    assert.match(result.draftHash, /^[a-f0-9]{64}$/);
    assert.equal(store.getRun(runId)?.events.length, eventCount);
    assert.equal(result.graph.tasks[0]?.executionTarget, "council");
  });
});

test("blocking Council-plan clarifications are returned without producing a graph", async () => {
  await withCompletedPlanningRun(async ({ store, runId, policy, eventCount }) => {
    const planner = new JsonPlanner(JSON.stringify(makeDraft([
      "Which repository is the implementation target?"
    ])));
    const result = await proposeProjectExecutionGraph({
      store,
      planningRunId: runId,
      planner,
      policy
    });

    assert.equal(result.status, "needs_clarification");
    assert.equal(planner.calls, 1);
    if (result.status !== "needs_clarification") return;
    assert.deepEqual(result.blockingClarifications, ["Which repository is the implementation target?"]);
    assert.equal("graph" in result, false);
    assert.equal(store.getRun(runId)?.events.length, eventCount);
  });
});

test("planner provider must match the recorded Council seat binding", async () => {
  await withCompletedPlanningRun(async ({ store, runId, policy }) => {
    const planner = new JsonPlanner(JSON.stringify(makeDraft()));
    Object.defineProperty(planner, "modelName", { value: "unbound-model" });
    await assert.rejects(
      () => proposeProjectExecutionGraph({ store, planningRunId: runId, planner, policy }),
      /must match the selected Council seat snapshot/
    );
    assert.equal(planner.calls, 0);
  });
});

test("malformed or schema-invalid planner output fails closed", async () => {
  await withCompletedPlanningRun(async ({ store, runId, policy, eventCount }) => {
    const malformed = new JsonPlanner("Here is the plan: { not json }");
    await assert.rejects(
      () => proposeProjectExecutionGraph({ store, planningRunId: runId, planner: malformed, policy }),
      /one valid JSON object/
    );

    const invalidDraft = new JsonPlanner(JSON.stringify({
      ...makeDraft(),
      unexpectedPermission: true
    }));
    await assert.rejects(
      () => proposeProjectExecutionGraph({ store, planningRunId: runId, planner: invalidDraft, policy })
    );
    assert.equal(store.getRun(runId)?.events.length, eventCount);
  });
});

test("planner refuses incomplete, non-Blackboard, or unrelated Council runs before a model call", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "coe-graph-planner-invalid-"));
  try {
    const store = new RunStore(directory);
    await store.initialize();
    const run = store.createRun({
      question: "An incomplete planning run that should not be compiled.",
      context: "",
      research: false,
      lens: "general",
      mode: "mock"
    });
    const planner = new JsonPlanner(JSON.stringify(makeDraft()));
    const policy: ProjectGraphCompilePolicy = {
      projectId: "project_graph_plan_02",
      runId: run.runId,
      scopeId: chamberScopeId(run.runId),
      createdAt: "2026-12-30T17:00:00.000Z",
      allowedCapabilities: ["reasoning"],
      allowedTargets: ["council"],
      maxParallelTasks: 1,
      maxPhases: 2,
      maxTasks: 4,
      maxResourceCapacity: 2,
      taskBudgets: {
        maxAttempts: 1,
        timeoutMs: 60000,
        maxOutputChars: 8000,
        maxProviderCalls: 2
      }
    };
    await assert.rejects(
      () => proposeProjectExecutionGraph({ store, planningRunId: run.runId, planner, policy }),
      /completed Council planning run/
    );
    assert.equal(planner.calls, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("cancellation is honored before invoking the planning model", async () => {
  await withCompletedPlanningRun(async ({ store, runId, policy }) => {
    const planner = new JsonPlanner(JSON.stringify(makeDraft()));
    const controller = new AbortController();
    controller.abort(new Error("cancel requested"));
    await assert.rejects(
      () => proposeProjectExecutionGraph({
        store,
        planningRunId: runId,
        planner,
        policy,
        signal: controller.signal
      }),
      /Run cancelled/
    );
    assert.equal(planner.calls, 0);
  });
});


test("one-call project planning runs the three-seat Council before compiling an unpersisted proposal", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "coe-project-graph-session-"));
  try {
    const store = new RunStore(directory);
    await store.initialize();
    const board = new RunStoreBlackboardAdapter(store);
    const planner = new JsonPlanner(JSON.stringify(makeDraft()));
    const providers = [
      new MockProvider("gpt"),
      planner,
      new MockProvider("grok")
    ];
    const result = await runProjectExecutionGraphPlanningSession({
      store,
      board,
      providers,
      planner,
      objective: "Plan a small deliverable with all three Council seats and compile the result.",
      projectId: "project_one_call_01",
      tool: fixturePlanningTool(),
      createdAt: "2026-12-30T17:30:00.000Z",
      policy: {
        allowedCapabilities: ["reasoning", "structured_output", "web_research", "independent_verification"],
        allowedTargets: ["council", "human"],
        maxParallelTasks: 2,
        maxPhases: 10,
        maxTasks: 50,
        maxResourceCapacity: 10,
        taskBudgets: {
          maxAttempts: 2,
          timeoutMs: 120000,
          maxOutputChars: 16000,
          maxProviderCalls: 6
        }
      }
    });

    assert.equal(result.planning.runId, result.proposal.sourceRunId);
    assert.equal(result.proposal.status, "proposed");
    assert.equal(planner.calls, 1);
    assert.equal(result.proposal.status === "proposed" ? result.proposal.graph.projectId : null, "project_one_call_01");
    const run = store.getRun(result.planning.runId);
    assert.ok(run);
    assert.equal(run.events.some((event) => event.type === "collaboration.project.graph.created"), false);
    assert.equal(run.events.some((event) => event.type === "collaboration.project.execution.transition.recorded"), false);
    assert.equal(run.status, "completed");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("one-call planning rejects an unbound planner before creating a Council run", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "coe-project-graph-session-unbound-"));
  try {
    const store = new RunStore(directory);
    await store.initialize();
    const board = new RunStoreBlackboardAdapter(store);
    const planner = new JsonPlanner(JSON.stringify(makeDraft()));
    Object.defineProperty(planner, "modelName", { value: "unbound-model" });
    const providers = [
      new MockProvider("gpt"),
      new MockProvider("claude"),
      new MockProvider("grok")
    ];
    await assert.rejects(
      () => runProjectExecutionGraphPlanningSession({
        store,
        board,
        providers,
        planner,
        objective: "Plan a small deliverable with all three Council seats.",
        projectId: "project_unbound_01",
        tool: fixturePlanningTool(),
        createdAt: "2026-12-30T17:30:00.000Z",
        policy: {
          allowedCapabilities: ["reasoning"],
          allowedTargets: ["council"],
          maxParallelTasks: 1,
          maxPhases: 2,
          maxTasks: 4,
          maxResourceCapacity: 2,
          taskBudgets: {
            maxAttempts: 1,
            timeoutMs: 60000,
            maxOutputChars: 8000,
            maxProviderCalls: 2
          }
        }
      }),
      /must be one of the provider bindings/
    );
    assert.equal(store.listRuns().length, 0);
    assert.equal(planner.calls, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("Council graph proposals persist with run, planner, and draft provenance and exact retries are idempotent", async () => {
  await withCompletedPlanningRun(async ({ store, runId, policy, eventCount }) => {
    const planner = new JsonPlanner(JSON.stringify(makeDraft()));
    const proposal = await proposeProjectExecutionGraph({
      store,
      planningRunId: runId,
      planner,
      policy
    });
    assert.equal(proposal.status, "proposed");
    if (proposal.status !== "proposed") return;

    const board = new RunStoreBlackboardAdapter(store);
    const persisted = await persistProjectExecutionGraphProposal({
      store,
      board,
      proposal,
      proposedAt: "2026-12-30T17:45:00.000Z"
    });
    assert.equal(persisted.status, "proposed");
    assert.equal(persisted.runId, runId);
    assert.equal(persisted.proposalProvenance?.sourceRunId, runId);
    assert.equal(persisted.proposalProvenance?.sourceEventCount, eventCount);
    assert.equal(persisted.proposalProvenance?.sourceHeadSeq, eventCount - 1);
    assert.equal(persisted.proposalProvenance?.draftHash, proposal.draftHash);
    assert.deepEqual(persisted.proposalProvenance?.planner, proposal.planner);
    assert.equal(persisted.approvedBy, null);

    const afterFirstPersistence = store.getRun(runId);
    assert.ok(afterFirstPersistence);
    assert.equal(afterFirstPersistence.events.length, eventCount + 1);
    assert.equal(afterFirstPersistence.events.at(-1)?.type, "collaboration.project.graph.proposed");

    const retry = await persistProjectExecutionGraphProposal({
      store,
      board,
      proposal,
      proposedAt: "2026-12-30T17:45:00.000Z"
    });
    assert.deepEqual(retry, persisted);
    assert.equal(store.getRun(runId)?.events.length, eventCount + 1);
  });
});

test("Council proposal persistence rejects a provider snapshot substitution", async () => {
  await withCompletedPlanningRun(async ({ store, runId, policy }) => {
    const planner = new JsonPlanner(JSON.stringify(makeDraft()));
    const proposal = await proposeProjectExecutionGraph({
      store,
      planningRunId: runId,
      planner,
      policy
    });
    assert.equal(proposal.status, "proposed");
    if (proposal.status !== "proposed") return;

    const substituted = {
      ...proposal,
      planner: { ...proposal.planner, modelId: "different-unrecorded-model" }
    };
    await assert.rejects(
      () => persistProjectExecutionGraphProposal({
        store,
        board: new RunStoreBlackboardAdapter(store),
        proposal: substituted,
        proposedAt: "2026-12-30T17:45:00.000Z"
      }),
      /does not match the selected seat's persisted provider snapshot/
    );
    assert.equal(store.getRun(runId)?.events.some((event) => event.type === "collaboration.project.graph.proposed"), false);
  });
});