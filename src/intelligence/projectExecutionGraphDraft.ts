import { createHash } from "node:crypto";
import { z } from "zod";
import {
  projectExecutionGraphSchema,
  type ProjectAcceptanceCriterion,
  type ProjectExecutionGraph,
  type ProjectTask
} from "./projectExecutionGraphContracts.js";
import { projectAutonomyActionCategorySchema } from "./projectAutonomyPolicy.js";

const logicalKey = z.string().trim().min(1).max(80).regex(
  /^[a-zA-Z][a-zA-Z0-9_-]*$/,
  "Logical keys must start with a letter and contain only letters, digits, underscores, or hyphens."
);
const text = (max: number) => z.string().trim().min(1).max(max);
const uniqueStrings = <T extends z.ZodTypeAny>(schema: T, max: number) =>
  z.array(schema).max(max).superRefine((items, context) => {
    if (new Set(items).size !== items.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Values must be unique." });
    }
  });

export const projectGraphAcceptanceCriterionDraftSchema = z.object({
  key: logicalKey,
  description: text(1000),
  verificationMethod: z.enum([
    "automated_test",
    "artifact_integrity",
    "independent_review",
    "human_review",
    "runtime_smoke",
    "manual_check"
  ]),
  required: z.boolean()
}).strict();

export const projectGraphOutputDraftSchema = z.object({
  key: logicalKey,
  description: text(500),
  required: z.boolean()
}).strict();

export const projectGraphResourceRequirementDraftSchema = z.object({
  resourceId: logicalKey,
  units: z.number().int().positive().max(1000),
  mode: z.enum(["shared", "exclusive"])
}).strict();

export const projectGraphPhaseDraftSchema = z.object({
  key: logicalKey,
  title: text(160),
  description: text(2000),
  dependsOnPhaseKeys: uniqueStrings(logicalKey, 40),
  acceptanceCriteria: z.array(projectGraphAcceptanceCriterionDraftSchema).max(30),
  required: z.boolean()
}).strict().superRefine((phase, context) => {
  if (new Set(phase.acceptanceCriteria.map((item) => item.key)).size !== phase.acceptanceCriteria.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["acceptanceCriteria"], message: "Acceptance criterion keys must be unique within a phase." });
  }
  if (phase.dependsOnPhaseKeys.includes(phase.key)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["dependsOnPhaseKeys"], message: "A phase cannot depend on itself." });
  }
});

export const projectGraphTaskDraftSchema = z.object({
  key: logicalKey,
  phaseKey: logicalKey,
  title: text(160),
  description: text(4000),
  category: projectAutonomyActionCategorySchema,
  dependsOnTaskKeys: uniqueStrings(logicalKey, 100),
  requiredCapabilities: uniqueStrings(z.enum([
    "reasoning",
    "structured_output",
    "web_research",
    "repository_read",
    "candidate_patch_generation",
    "code_execution",
    "browser",
    "api_access",
    "independent_verification",
    "human_approval"
  ]), 12),
  resources: z.array(projectGraphResourceRequirementDraftSchema).max(20),
  inputArtifactRefs: z.array(text(500)).max(100),
  outputContracts: z.array(projectGraphOutputDraftSchema).max(30),
  acceptanceCriteria: z.array(projectGraphAcceptanceCriterionDraftSchema).max(30),
  recommendedTarget: z.enum(["council", "forge", "tool", "human"]),
  priority: z.number().int().min(0).max(100),
  required: z.boolean()
}).strict().superRefine((task, context) => {
  if (new Set(task.acceptanceCriteria.map((item) => item.key)).size !== task.acceptanceCriteria.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["acceptanceCriteria"], message: "Acceptance criterion keys must be unique within a task." });
  }
  if (task.dependsOnTaskKeys.includes(task.key)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["dependsOnTaskKeys"], message: "A task cannot depend on itself." });
  }
  if (new Set(task.resources.map((item) => item.resourceId)).size !== task.resources.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["resources"], message: "A task may require each resource pool only once." });
  }
  if (new Set(task.outputContracts.map((item) => item.key)).size !== task.outputContracts.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["outputContracts"], message: "Output keys must be unique within a task." });
  }
});

export const projectExecutionGraphDraftSchema = z.object({
  objective: text(4000),
  phases: z.array(projectGraphPhaseDraftSchema).min(1).max(40),
  tasks: z.array(projectGraphTaskDraftSchema).min(1).max(500),
  resources: z.array(z.object({
    resourceId: logicalKey,
    description: text(300),
    capacity: z.number().int().positive().max(1000)
  }).strict()).max(80),
  constraints: z.array(text(1000)).max(80),
  assumptions: z.array(text(1000)).max(80),
  openQuestions: z.array(text(1000)).max(40),
  blockingClarifications: z.array(text(1000)).max(20)
}).strict().superRefine((draft, context) => {
  const phaseByKey = new Map(draft.phases.map((phase) => [phase.key, phase]));
  const taskByKey = new Map(draft.tasks.map((task) => [task.key, task]));
  const resourceById = new Map(draft.resources.map((resource) => [resource.resourceId, resource]));
  if (phaseByKey.size !== draft.phases.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["phases"], message: "Phase keys must be unique." });
  }
  if (taskByKey.size !== draft.tasks.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks"], message: "Task keys must be unique." });
  }
  if (resourceById.size !== draft.resources.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["resources"], message: "Resource IDs must be unique." });
  }
  for (const [phaseIndex, phase] of draft.phases.entries()) {
    for (const dependency of phase.dependsOnPhaseKeys) {
      if (!phaseByKey.has(dependency)) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["phases", phaseIndex, "dependsOnPhaseKeys"], message: `Unknown phase dependency key: ${dependency}.` });
      }
    }
  }
  for (const [taskIndex, task] of draft.tasks.entries()) {
    if (!phaseByKey.has(task.phaseKey)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "phaseKey"], message: `Unknown phase key: ${task.phaseKey}.` });
    }
    if (phaseByKey.has(task.phaseKey) && !phaseByKey.get(task.phaseKey)!.required && task.required) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "required"], message: "Tasks inside an optional phase cannot be required." });
    }
    for (const dependency of task.dependsOnTaskKeys) {
      const parent = taskByKey.get(dependency);
      if (!parent) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "dependsOnTaskKeys"], message: `Unknown task dependency key: ${dependency}.` });
      } else if (task.required && !parent.required) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "dependsOnTaskKeys"], message: "A required task cannot depend on an optional task." });
      } else if (parent.phaseKey !== task.phaseKey &&
        !phaseByKey.get(task.phaseKey)?.dependsOnPhaseKeys.includes(parent.phaseKey)) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "dependsOnTaskKeys"], message: "Cross-phase task dependencies must also be declared as phase dependencies." });
      } else if (task.required && !parent.required) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "dependsOnTaskKeys"], message: "A required task cannot depend on an optional task." });
      } else if (parent.phaseKey !== task.phaseKey && !parent.required) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "dependsOnTaskKeys"], message: "A cross-phase dependency must target a required task." });
      }
    }
    for (const requirement of task.resources) {
      const resource = resourceById.get(requirement.resourceId);
      if (!resource) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "resources"], message: `Unknown resource pool: ${requirement.resourceId}.` });
      } else if (requirement.units > resource.capacity) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "resources"], message: `Resource requirement exceeds capacity for ${requirement.resourceId}.` });
      }
    }
    if (task.required && !task.acceptanceCriteria.some((criterion) => criterion.required)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "acceptanceCriteria"], message: "Every required task must declare a required acceptance criterion." });
    }
  }
  const phaseOrder = topologicalOrder(draft.phases.map((phase) => phase.key),
    Object.fromEntries(draft.phases.map((phase) => [phase.key, phase.dependsOnPhaseKeys])));
  if (!phaseOrder) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["phases"], message: "Phase dependencies contain a cycle." });
  }
  const taskOrder = topologicalOrder(draft.tasks.map((task) => task.key),
    Object.fromEntries(draft.tasks.map((task) => [task.key, task.dependsOnTaskKeys])));
  if (!taskOrder) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks"], message: "Task dependencies contain a cycle." });
  }
});

const budgetSchema = z.object({
  maxAttempts: z.number().int().min(1).max(10),
  timeoutMs: z.number().int().min(1000).max(86_400_000),
  maxOutputChars: z.number().int().min(256).max(200_000),
  maxProviderCalls: z.number().int().min(0).max(100)
}).strict();

export const projectGraphCompilePolicySchema = z.object({
  projectId: z.string().trim().min(8).max(160),
  runId: z.string().trim().min(8).max(160),
  scopeId: z.string().trim().min(8).max(160),
  createdAt: z.string().datetime(),
  allowedCapabilities: uniqueStrings(z.enum([
    "reasoning",
    "structured_output",
    "web_research",
    "repository_read",
    "candidate_patch_generation",
    "code_execution",
    "browser",
    "api_access",
    "independent_verification",
    "human_approval"
  ]), 12),
  allowedTargets: uniqueStrings(z.enum(["council", "forge", "tool", "human"]), 4),
  maxParallelTasks: z.number().int().min(1).max(40),
  maxPhases: z.number().int().min(1).max(40),
  maxTasks: z.number().int().min(1).max(500),
  maxResourceCapacity: z.number().int().min(1).max(1000),
  taskBudgets: budgetSchema
}).strict();

export type ProjectExecutionGraphDraft = z.infer<typeof projectExecutionGraphDraftSchema>;
export type ProjectGraphCompilePolicy = z.infer<typeof projectGraphCompilePolicySchema>;
export type ProjectGraphCompileResult =
  | { status: "needs_clarification"; blockingClarifications: string[]; openQuestions: string[] }
  | { status: "ready"; graph: ProjectExecutionGraph };

export function compileProjectExecutionGraphDraft(
  draftInput: ProjectExecutionGraphDraft,
  policyInput: ProjectGraphCompilePolicy
): ProjectGraphCompileResult {
  const draft = projectExecutionGraphDraftSchema.parse(draftInput);
  const policy = projectGraphCompilePolicySchema.parse(policyInput);
  if (draft.blockingClarifications.length > 0) {
    return {
      status: "needs_clarification",
      blockingClarifications: [...draft.blockingClarifications],
      openQuestions: [...draft.openQuestions]
    };
  }
  if (draft.phases.length > policy.maxPhases) throw new Error("Draft exceeds the approved phase-count policy.");
  if (draft.tasks.length > policy.maxTasks) throw new Error("Draft exceeds the approved task-count policy.");

  const allowedCapabilities = new Set(policy.allowedCapabilities);
  const allowedTargets = new Set(policy.allowedTargets);
  const resources = new Map(draft.resources.map((resource) => [resource.resourceId, resource]));
  for (const resource of draft.resources) {
    if (resource.capacity > policy.maxResourceCapacity) {
      throw new Error(`Resource pool ${resource.resourceId} exceeds the approved capacity ceiling.`);
    }
  }

  const phaseIds = new Map(draft.phases.map((phase) => [phase.key, stableId(policy.projectId, "phase", phase.key)]));
  const taskIds = new Map(draft.tasks.map((task) => [task.key, stableId(policy.projectId, "task", task.key)]));
  const criterionIds = new Map<string, string>();
  for (const phase of draft.phases) {
    for (const criterion of phase.acceptanceCriteria) {
      criterionIds.set(`phase:${phase.key}:${criterion.key}`, stableId(policy.projectId, "criterion", `phase:${phase.key}:${criterion.key}`));
    }
  }
  for (const task of draft.tasks) {
    for (const criterion of task.acceptanceCriteria) {
      criterionIds.set(`task:${task.key}:${criterion.key}`, stableId(policy.projectId, "criterion", `task:${task.key}:${criterion.key}`));
    }
  }

  for (const task of draft.tasks) {
    for (const capability of task.requiredCapabilities) {
      if (!allowedCapabilities.has(capability)) {
        throw new Error(`Task ${task.key} requires capability ${capability} outside the authorized capability ceiling.`);
      }
    }
    if (!allowedTargets.has(task.recommendedTarget)) {
      throw new Error(`Task ${task.key} recommends execution target ${task.recommendedTarget} outside the authorized target ceiling.`);
    }
    if (task.resources.some((item) => !resources.has(item.resourceId))) {
      throw new Error(`Task ${task.key} requires an undeclared resource pool.`);
    }
  }

  const criteria: ProjectAcceptanceCriterion[] = [];
  for (const phase of draft.phases) {
    for (const criterion of phase.acceptanceCriteria) {
      criteria.push({
        criterionId: criterionIds.get(`phase:${phase.key}:${criterion.key}`)!,
        ownerKind: "phase",
        ownerId: phaseIds.get(phase.key)!,
        description: criterion.description,
        verificationMethod: criterion.verificationMethod,
        required: criterion.required
      });
    }
  }
  for (const task of draft.tasks) {
    for (const criterion of task.acceptanceCriteria) {
      criteria.push({
        criterionId: criterionIds.get(`task:${task.key}:${criterion.key}`)!,
        ownerKind: "task",
        ownerId: taskIds.get(task.key)!,
        description: criterion.description,
        verificationMethod: criterion.verificationMethod,
        required: criterion.required
      });
    }
  }

  const tasks: ProjectTask[] = draft.tasks.map((task) => ({
    taskId: taskIds.get(task.key)!,
    phaseId: phaseIds.get(task.phaseKey)!,
    title: task.title,
    description: task.description,
    category: task.category,
    dependsOnTaskIds: task.dependsOnTaskKeys.map((key) => taskIds.get(key)!),
    requiredCapabilities: [...task.requiredCapabilities],
    resources: task.resources.map((item) => ({ ...item })),
    inputArtifactRefs: [...task.inputArtifactRefs],
    outputContracts: task.outputContracts.map((output) => ({
      contractId: stableId(policy.projectId, "output", `task:${task.key}:${output.key}`),
      description: output.description,
      required: output.required
    })),
    acceptanceCriterionIds: task.acceptanceCriteria.map((criterion) =>
      criterionIds.get(`task:${task.key}:${criterion.key}`)!
    ),
    executionTarget: task.recommendedTarget,
    priority: task.priority,
    required: task.required,
    budgets: { ...policy.taskBudgets }
  }));

  const phases = draft.phases.map((phase) => ({
    phaseId: phaseIds.get(phase.key)!,
    title: phase.title,
    description: phase.description,
    dependsOnPhaseIds: phase.dependsOnPhaseKeys.map((key) => phaseIds.get(key)!),
    taskIds: draft.tasks.filter((task) => task.phaseKey === phase.key).map((task) => taskIds.get(task.key)!),
    acceptanceCriterionIds: phase.acceptanceCriteria.map((criterion) =>
      criterionIds.get(`phase:${phase.key}:${criterion.key}`)!
    ),
    required: phase.required
  }));

  const graph = projectExecutionGraphSchema.parse({
    schemaVersion: 1,
    projectId: policy.projectId,
    runId: policy.runId,
    scopeId: policy.scopeId,
    objective: draft.objective,
    phases,
    tasks,
    acceptanceCriteria: criteria,
    resources: draft.resources.map((resource) => ({ ...resource })),
    maxParallelTasks: policy.maxParallelTasks,
    constraints: [...draft.constraints],
    assumptions: [...draft.assumptions],
    openQuestions: [...draft.openQuestions],
    createdAt: policy.createdAt
  });
  return { status: "ready", graph };
}

function stableId(projectId: string, kind: string, logicalKey: string): string {
  const digest = createHash("sha256")
    .update(`${projectId}:${kind}:${logicalKey}`)
    .digest("hex")
    .slice(0, 24);
  return `${kind}_${digest}`;
}

function topologicalOrder(
  ids: string[],
  dependencies: Record<string, string[]>
): string[] | null {
  const known = new Set(ids);
  const indegree = new Map(ids.map((id) => [id, 0]));
  const dependents = new Map(ids.map((id) => [id, [] as string[]]));
  for (const id of ids) {
    for (const dependency of dependencies[id] ?? []) {
      if (!known.has(dependency)) return null;
      indegree.set(id, (indegree.get(id) ?? 0) + 1);
      dependents.get(dependency)!.push(id);
    }
  }
  const ready = ids.filter((id) => indegree.get(id) === 0);
  const ordered: string[] = [];
  while (ready.length > 0) {
    const current = ready.shift()!;
    ordered.push(current);
    for (const dependent of dependents.get(current) ?? []) {
      const next = (indegree.get(dependent) ?? 0) - 1;
      indegree.set(dependent, next);
      if (next === 0) ready.push(dependent);
    }
  }
  return ordered.length === ids.length ? ordered : null;
}