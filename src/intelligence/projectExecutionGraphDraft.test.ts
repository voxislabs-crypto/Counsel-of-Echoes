import assert from "node:assert/strict";
import test from "node:test";
import {
  compileProjectExecutionGraphDraft,
  projectExecutionGraphDraftSchema,
  type ProjectExecutionGraphDraft,
  type ProjectGraphCompilePolicy
} from "./projectExecutionGraphDraft.js";

const draft: ProjectExecutionGraphDraft = projectExecutionGraphDraftSchema.parse({
  objective: "Produce a tested implementation plan with verified research and deliverables.",
  phases: [
    {
      key: "research",
      title: "Research and discovery",
      description: "Establish source-backed findings and identify project constraints.",
      dependsOnPhaseKeys: [],
      acceptanceCriteria: [{
        key: "research-gate",
        description: "Research findings are sourced and relevant to the objective.",
        verificationMethod: "independent_review",
        required: true
      }],
      required: true
    },
    {
      key: "implementation",
      title: "Implementation",
      description: "Create the requested deliverable after research is accepted.",
      dependsOnPhaseKeys: ["research"],
      acceptanceCriteria: [],
      required: true
    }
  ],
  tasks: [
    {
      key: "research-a",
      phaseKey: "research",
      title: "Research line A",
      description: "Inspect the primary source material.",
      dependsOnTaskKeys: [],
      requiredCapabilities: ["reasoning", "web_research"],
      resources: [{ resourceId: "research-slots", units: 1, mode: "shared" }],
      inputArtifactRefs: [],
      outputContracts: [{ key: "research-a-output", description: "Cited source packet A", required: true }],
      acceptanceCriteria: [{
        key: "evidence",
        description: "The packet contains traceable source references.",
        verificationMethod: "independent_review",
        required: true
      }],
      category: "research",
      recommendedTarget: "council",
      priority: 90,
      required: true
    },
    {
      key: "research-b",
      phaseKey: "research",
      title: "Research line B",
      description: "Inspect a separate line of evidence.",
      dependsOnTaskKeys: [],
      requiredCapabilities: ["reasoning"],
      resources: [{ resourceId: "research-slots", units: 1, mode: "shared" }],
      inputArtifactRefs: [],
      outputContracts: [{ key: "research-b-output", description: "Cited source packet B", required: true }],
      acceptanceCriteria: [{
        key: "evidence",
        description: "The second packet contains traceable source references.",
        verificationMethod: "independent_review",
        required: true
      }],
      category: "research",
      recommendedTarget: "council",
      priority: 70,
      required: true
    },
    {
      key: "implement",
      phaseKey: "implementation",
      title: "Implement approved design",
      description: "Prepare the approved implementation artifact.",
      dependsOnTaskKeys: ["research-a", "research-b"],
      requiredCapabilities: ["reasoning", "structured_output"],
      resources: [],
      inputArtifactRefs: ["artifact:research-a", "artifact:research-b"],
      outputContracts: [{ key: "final-output", description: "Implementation artifact", required: true }],
      acceptanceCriteria: [{
        key: "artifact-check",
        description: "The deliverable matches the approved output contract.",
        verificationMethod: "artifact_integrity",
        required: true
      }],
      category: "research",
      recommendedTarget: "council",
      priority: 100,
      required: true
    }
  ],
  resources: [{
    resourceId: "research-slots",
    description: "Concurrent research capacity",
    capacity: 2
  }],
  constraints: ["Do not mutate production resources."],
  assumptions: ["The requested deliverable can be built in the approved workspace."],
  openQuestions: ["Which preview environment should receive the candidate build?"],
  blockingClarifications: []
});

const policy: ProjectGraphCompilePolicy = {
  projectId: "project_graph_compiler_01",
  runId: "run_graph_compiler_01",
  scopeId: "scope_graph_compiler_01",
  createdAt: "2026-12-30T16:00:00.000Z",
  allowedCapabilities: ["reasoning", "structured_output", "web_research", "independent_verification"],
  allowedTargets: ["council", "human"],
  maxParallelTasks: 2,
  maxPhases: 10,
  maxTasks: 50,
  maxResourceCapacity: 10,
  taskBudgets: {
    maxAttempts: 3,
    timeoutMs: 120000,
    maxOutputChars: 16000,
    maxProviderCalls: 6
  }
};

test("compiler emits a deterministic, fully referenced multi-phase project graph", () => {
  const first = compileProjectExecutionGraphDraft(draft, policy);
  const second = compileProjectExecutionGraphDraft(draft, policy);
  assert.equal(first.status, "ready");
  assert.equal(second.status, "ready");
  if (first.status !== "ready" || second.status !== "ready") return;

  assert.deepEqual(first.graph, second.graph);
  assert.equal(first.graph.phases.length, 2);
  assert.equal(first.graph.tasks.length, 3);
  assert.equal(first.graph.openQuestions[0], draft.openQuestions[0]);
  assert.equal(first.graph.tasks[0]?.budgets.maxAttempts, 3);
  assert.equal(first.graph.tasks[0]?.executionTarget, "council");

  const research = first.graph.phases.find((phase) => phase.title === "Research and discovery");
  const implementation = first.graph.phases.find((phase) => phase.title === "Implementation");
  assert.ok(research && implementation);
  assert.deepEqual(implementation.dependsOnPhaseIds, [research.phaseId]);

  const implementationTask = first.graph.tasks.find((task) => task.title === "Implement approved design");
  assert.ok(implementationTask);
  assert.equal(implementationTask.dependsOnTaskIds.length, 2);
  assert.equal(implementationTask.outputContracts[0]?.required, true);
  assert.equal(first.graph.acceptanceCriteria.length, 4);
  assert.equal(first.graph.resources[0]?.capacity, 2);
});

test("compiler stops for blocking clarification without producing an executable graph", () => {
  const result = compileProjectExecutionGraphDraft({
    ...draft,
    blockingClarifications: ["Which repository is the implementation target?"]
  }, policy);
  assert.deepEqual(result, {
    status: "needs_clarification",
    blockingClarifications: ["Which repository is the implementation target?"],
    openQuestions: draft.openQuestions
  });
});

test("capability and execution-target ceilings reject unauthorized planner recommendations", () => {
  const unapprovedCapability = {
    ...draft,
    tasks: draft.tasks.map((task) => task.key === "research-a"
      ? { ...task, requiredCapabilities: [...task.requiredCapabilities, "api_access" as const] }
      : task)
  };
  assert.throws(
    () => compileProjectExecutionGraphDraft(unapprovedCapability, policy),
    /outside the authorized capability ceiling/
  );

  const unapprovedTarget = {
    ...draft,
    tasks: draft.tasks.map((task) => task.key === "implement"
      ? { ...task, recommendedTarget: "forge" as const }
      : task)
  };
  assert.throws(
    () => compileProjectExecutionGraphDraft(unapprovedTarget, policy),
    /outside the authorized target ceiling/
  );
});

test("compiler enforces approved graph size and resource ceilings", () => {
  assert.throws(
    () => compileProjectExecutionGraphDraft(draft, { ...policy, maxTasks: 2 }),
    /exceeds the approved task-count policy/
  );
  assert.throws(
    () => compileProjectExecutionGraphDraft(draft, { ...policy, maxResourceCapacity: 1 }),
    /exceeds the approved capacity ceiling/
  );
});

test("draft validation rejects cycles, missing dependencies, and duplicate logical keys", () => {
  const phaseCycle = {
    ...draft,
    phases: draft.phases.map((phase) => phase.key === "research"
      ? { ...phase, dependsOnPhaseKeys: ["implementation"] }
      : phase)
  };
  assert.throws(() => projectExecutionGraphDraftSchema.parse(phaseCycle), /Phase dependencies contain a cycle/);

  const missingDependency = {
    ...draft,
    tasks: draft.tasks.map((task) => task.key === "implement"
      ? { ...task, dependsOnTaskKeys: ["missing-task"] }
      : task)
  };
  assert.throws(() => projectExecutionGraphDraftSchema.parse(missingDependency), /Unknown task dependency key/);

  const duplicateTask = {
    ...draft,
    tasks: [...draft.tasks, { ...draft.tasks[0]!, title: "Duplicate logical task" }]
  };
  assert.throws(() => projectExecutionGraphDraftSchema.parse(duplicateTask), /Task keys must be unique/);
});

test("required work cannot depend on optional work or belong to an optional phase", () => {
  const requiredOnOptional = {
    ...draft,
    tasks: draft.tasks.map((task) => task.key === "research-a"
      ? { ...task, required: false }
      : task.key === "implement"
        ? { ...task, dependsOnTaskKeys: ["research-a"] }
        : task)
  };
  assert.throws(
    () => projectExecutionGraphDraftSchema.parse(requiredOnOptional),
    /A required task cannot depend on an optional task/
  );

  const optionalPhase = {
    ...draft,
    phases: draft.phases.map((phase) => phase.key === "research"
      ? { ...phase, required: false }
      : phase)
  };
  assert.throws(
    () => projectExecutionGraphDraftSchema.parse(optionalPhase),
    /Tasks inside an optional phase cannot be required/
  );
});

test("optional open questions survive compilation and are not mistaken for blocking clarifications", () => {
  const result = compileProjectExecutionGraphDraft({
    ...draft,
    openQuestions: ["Can an additional browser smoke check improve confidence?"],
    blockingClarifications: []
  }, policy);
  assert.equal(result.status, "ready");
  if (result.status === "ready") {
    assert.deepEqual(result.graph.openQuestions, ["Can an additional browser smoke check improve confidence?"]);
  }
});

test("new project graph drafts require an explicit valid autonomy category", () => {
  const { category: _category, ...unclassified } = draft.tasks[0]!;
  assert.throws(() => projectExecutionGraphDraftSchema.parse({
    ...draft, tasks: [unclassified, ...draft.tasks.slice(1)]
  }));
  assert.throws(() => projectExecutionGraphDraftSchema.parse({
    ...draft, tasks: [{ ...draft.tasks[0]!, category: "unknown" }, ...draft.tasks.slice(1)]
  }));
});
