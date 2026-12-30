import { z } from "zod";
import { projectAutonomyActionCategorySchema } from "./projectAutonomyPolicy.js";

const id = z.string().trim().min(8).max(160);
const shortText = (max = 2000) => z.string().trim().min(1).max(max);

export const projectCapabilitySchema = z.enum([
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
]);

export const projectExecutionTargetSchema = z.enum(["council", "forge", "tool", "human"]);

export const projectResourceDefinitionSchema = z.object({
  resourceId: shortText(120),
  description: shortText(300),
  capacity: z.number().int().positive().max(1000)
}).strict();

export const projectResourceRequirementSchema = z.object({
  resourceId: shortText(120),
  units: z.number().int().positive().max(1000),
  mode: z.enum(["shared", "exclusive"])
}).strict();

export const projectOutputContractSchema = z.object({
  contractId: shortText(120),
  description: shortText(500),
  required: z.boolean()
}).strict();

export const projectPhaseSchema = z.object({
  phaseId: id,
  title: shortText(160),
  description: shortText(2000),
  dependsOnPhaseIds: z.array(id).max(40),
  taskIds: z.array(id).min(1).max(100),
  acceptanceCriterionIds: z.array(id).max(100),
  required: z.boolean()
}).strict().superRefine((phase, context) => {
  if (new Set(phase.taskIds).size !== phase.taskIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["taskIds"], message: "Phase task references must be unique." });
  }
  if (new Set(phase.dependsOnPhaseIds).size !== phase.dependsOnPhaseIds.length || phase.dependsOnPhaseIds.includes(phase.phaseId)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["dependsOnPhaseIds"], message: "Phase dependencies must be unique and cannot include the phase itself." });
  }
  if (new Set(phase.acceptanceCriterionIds).size !== phase.acceptanceCriterionIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["acceptanceCriterionIds"], message: "Phase acceptance criteria must be unique." });
  }
});

export const projectTaskSchema = z.object({
  taskId: id,
  phaseId: id,
  title: shortText(160),
  description: shortText(4000),
  category: projectAutonomyActionCategorySchema.default("unclassified"),
  dependsOnTaskIds: z.array(id).max(100),
  requiredCapabilities: z.array(projectCapabilitySchema).max(12),
  resources: z.array(projectResourceRequirementSchema).max(20),
  inputArtifactRefs: z.array(shortText(500)).max(100),
  outputContracts: z.array(projectOutputContractSchema).max(30),
  acceptanceCriterionIds: z.array(id).max(100),
  executionTarget: projectExecutionTargetSchema,
  priority: z.number().int().min(0).max(100),
  required: z.boolean(),
  budgets: z.object({
    maxAttempts: z.number().int().min(1).max(10),
    timeoutMs: z.number().int().min(1000).max(86_400_000),
    maxOutputChars: z.number().int().min(256).max(200_000),
    maxProviderCalls: z.number().int().min(0).max(100)
  }).strict()
}).strict().superRefine((task, context) => {
  if (new Set(task.dependsOnTaskIds).size !== task.dependsOnTaskIds.length || task.dependsOnTaskIds.includes(task.taskId)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["dependsOnTaskIds"], message: "Task dependencies must be unique and cannot include the task itself." });
  }
  if (new Set(task.requiredCapabilities).size !== task.requiredCapabilities.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["requiredCapabilities"], message: "Task capabilities must be unique." });
  }
  if (new Set(task.resources.map((item) => item.resourceId)).size !== task.resources.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["resources"], message: "A task may declare each resource only once." });
  }
  if (new Set(task.acceptanceCriterionIds).size !== task.acceptanceCriterionIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["acceptanceCriterionIds"], message: "Task acceptance criteria must be unique." });
  }
  if (new Set(task.outputContracts.map((item) => item.contractId)).size !== task.outputContracts.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["outputContracts"], message: "Output contract IDs must be unique within a task." });
  }
});

export const projectAcceptanceCriterionSchema = z.object({
  criterionId: id,
  ownerKind: z.enum(["task", "phase"]),
  ownerId: id,
  description: shortText(1000),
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

export const projectExecutionGraphSchema = z.object({
  schemaVersion: z.literal(1),
  projectId: id,
  runId: id,
  scopeId: id,
  objective: shortText(4000),
  phases: z.array(projectPhaseSchema).min(1).max(40),
  tasks: z.array(projectTaskSchema).min(1).max(500),
  acceptanceCriteria: z.array(projectAcceptanceCriterionSchema).max(500),
  resources: z.array(projectResourceDefinitionSchema).max(80),
  maxParallelTasks: z.number().int().min(1).max(40),
  constraints: z.array(shortText(1000)).max(80),
  assumptions: z.array(shortText(1000)).max(80),
  openQuestions: z.array(shortText(1000)).max(40).default([]),
  createdAt: z.string().datetime()
}).strict().superRefine((graph, context) => {
  const phases = new Map(graph.phases.map((phase) => [phase.phaseId, phase]));
  const tasks = new Map(graph.tasks.map((task) => [task.taskId, task]));
  const criteria = new Map(graph.acceptanceCriteria.map((criterion) => [criterion.criterionId, criterion]));
  const resources = new Map(graph.resources.map((resource) => [resource.resourceId, resource]));

  if (phases.size !== graph.phases.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["phases"], message: "Phase IDs must be unique." });
  }
  if (tasks.size !== graph.tasks.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks"], message: "Task IDs must be unique." });
  }
  if (criteria.size !== graph.acceptanceCriteria.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["acceptanceCriteria"], message: "Acceptance criterion IDs must be unique." });
  }
  if (resources.size !== graph.resources.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["resources"], message: "Resource IDs must be unique." });
  }

  const phaseTaskOwners = new Map<string, string>();
  for (const [phaseIndex, phase] of graph.phases.entries()) {
    for (const dependency of phase.dependsOnPhaseIds) {
      if (!phases.has(dependency)) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["phases", phaseIndex, "dependsOnPhaseIds"], message: `Unknown phase dependency: ${dependency}.` });
      }
    }
    for (const taskId of phase.taskIds) {
      const task = tasks.get(taskId);
      if (!task) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["phases", phaseIndex, "taskIds"], message: `Unknown task reference: ${taskId}.` });
        continue;
      }
      if (!phase.required && task.required) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["phases", phaseIndex, "taskIds"], message: "Tasks inside an optional phase cannot be required." });
      }
      if (task.phaseId !== phase.phaseId) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["phases", phaseIndex, "taskIds"], message: `Task ${taskId} belongs to phase ${task.phaseId}, not ${phase.phaseId}.` });
      }
      if (phaseTaskOwners.has(taskId)) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["phases", phaseIndex, "taskIds"], message: `Task ${taskId} is assigned to more than one phase.` });
      }
      phaseTaskOwners.set(taskId, phase.phaseId);
    }
    for (const criterionId of phase.acceptanceCriterionIds) {
      const criterion = criteria.get(criterionId);
      if (!criterion || criterion.ownerKind !== "phase" || criterion.ownerId !== phase.phaseId) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["phases", phaseIndex, "acceptanceCriterionIds"], message: `Criterion ${criterionId} is not owned by this phase.` });
      }
    }
  }

  for (const [taskIndex, task] of graph.tasks.entries()) {
    if (!phases.has(task.phaseId)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "phaseId"], message: `Unknown owning phase: ${task.phaseId}.` });
    }
    if (!phaseTaskOwners.has(task.taskId)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex], message: "Every task must be listed by exactly one owning phase." });
    }
    for (const dependency of task.dependsOnTaskIds) {
      const parent = tasks.get(dependency);
      if (!parent) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "dependsOnTaskIds"], message: `Unknown task dependency: ${dependency}.` });
      } else if (task.required && !parent.required) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "dependsOnTaskIds"], message: "A required task cannot depend on an optional task." });
      } else if (parent.phaseId !== task.phaseId) {
        if (!phases.get(task.phaseId)?.dependsOnPhaseIds.includes(parent.phaseId)) {
          context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "dependsOnTaskIds"], message: "A cross-phase task dependency must also be declared as a phase dependency." });
        } else if (!parent.required) {
          context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "dependsOnTaskIds"], message: "A cross-phase dependency must target a required task so its phase cannot close before the dependency." });
        }
      }
    }
    for (const resource of task.resources) {
      if (!resources.has(resource.resourceId)) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "resources"], message: `Unknown resource: ${resource.resourceId}.` });
      } else if (resource.units > resources.get(resource.resourceId)!.capacity) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "resources"], message: `Task resource request exceeds capacity for ${resource.resourceId}.` });
      }
    }
    for (const criterionId of task.acceptanceCriterionIds) {
      const criterion = criteria.get(criterionId);
      if (!criterion || criterion.ownerKind !== "task" || criterion.ownerId !== task.taskId) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "acceptanceCriterionIds"], message: `Criterion ${criterionId} is not owned by this task.` });
      }
    }
  }

  for (const [taskIndex, task] of graph.tasks.entries()) {
    if (task.required && !task.acceptanceCriterionIds.some((criterionId) => criteria.get(criterionId)?.required)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks", taskIndex, "acceptanceCriterionIds"], message: "Every required task must have at least one required acceptance criterion." });
    }
  }

  for (const [criterionIndex, criterion] of graph.acceptanceCriteria.entries()) {
    const owner = criterion.ownerKind === "phase" ? phases.get(criterion.ownerId) : tasks.get(criterion.ownerId);
    const listed = criterion.ownerKind === "phase"
      ? owner?.acceptanceCriterionIds.includes(criterion.criterionId)
      : owner?.acceptanceCriterionIds.includes(criterion.criterionId);
    if (!owner || !listed) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["acceptanceCriteria", criterionIndex, "ownerId"], message: "Acceptance criterion owner and owner reference list must agree." });
    }
  }

  if (phaseTaskOwners.size !== graph.tasks.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["phases"], message: "Every task must belong to exactly one phase." });
  }

  const phaseOrder = topologicalOrder(graph.phases.map((phase) => phase.phaseId), Object.fromEntries(
    graph.phases.map((phase) => [phase.phaseId, phase.dependsOnPhaseIds])
  ));
  if (!phaseOrder) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["phases"], message: "Phase dependencies contain a cycle." });
  }
  const taskOrder = topologicalOrder(graph.tasks.map((task) => task.taskId), Object.fromEntries(
    graph.tasks.map((task) => [task.taskId, task.dependsOnTaskIds])
  ));
  if (!taskOrder) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["tasks"], message: "Task dependencies contain a cycle." });
  }
});

export type ProjectCapability = z.infer<typeof projectCapabilitySchema>;
export type ProjectExecutionTarget = z.infer<typeof projectExecutionTargetSchema>;
export type ProjectExecutionGraph = z.infer<typeof projectExecutionGraphSchema>;
export type ProjectPhase = z.infer<typeof projectPhaseSchema>;
export type ProjectTask = z.infer<typeof projectTaskSchema>;
export type ProjectAcceptanceCriterion = z.infer<typeof projectAcceptanceCriterionSchema>;
export type ProjectResourceDefinition = z.infer<typeof projectResourceDefinitionSchema>;
export type ProjectResourceRequirement = z.infer<typeof projectResourceRequirementSchema>;

export function topologicalOrder(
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
    const id = ready.shift()!;
    ordered.push(id);
    for (const dependent of dependents.get(id) ?? []) {
      const remaining = (indegree.get(dependent) ?? 0) - 1;
      indegree.set(dependent, remaining);
      if (remaining === 0) ready.push(dependent);
    }
  }
  return ordered.length === ids.length ? ordered : null;
}


export const projectExecutionTransitionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("approved"), approvedBy: shortText(200), approvedAt: z.string().datetime(), draftHash: z.string().regex(/^[a-f0-9]{64}$/i).nullable().default(null) }).strict(),
  z.object({ kind: z.literal("project_started"), startedAt: z.string().datetime() }).strict(),
  z.object({ kind: z.literal("phase_started"), phaseId: id, startedAt: z.string().datetime() }).strict(),
  z.object({
    kind: z.literal("task_started"),
    taskId: id,
    workerId: shortText(120),
    attempt: z.number().int().positive().max(10),
    leaseExpiresAt: z.string().datetime(),
    startedAt: z.string().datetime()
  }).strict(),
  z.object({
    kind: z.literal("verification_recorded"),
    ownerKind: z.enum(["task", "phase"]),
    ownerId: id,
    criterionId: id,
    attempt: z.number().int().nonnegative().max(10),
    result: z.enum(["passed", "failed", "blocked"]),
    evidenceRef: shortText(500),
    evidenceSha256: z.string().regex(/^[a-f0-9]{64}$/i),
    note: shortText(2000),
    verifier: shortText(160),
    verifiedAt: z.string().datetime(),
    trust: z.enum(["legacy", "trusted"]).default("legacy"),
    outputContractId: shortText(120).nullable().default(null)
  }).strict(),
  z.object({
    kind: z.literal("task_completed"),
    taskId: id,
    attempt: z.number().int().positive().max(10),
    outputs: z.array(z.object({
      contractId: shortText(120),
      artifactRef: shortText(500),
      sha256: z.string().regex(/^[a-f0-9]{64}$/i)
    }).strict()).max(30),
    completedAt: z.string().datetime()
  }).strict(),
  z.object({ kind: z.literal("task_failed"), taskId: id, attempt: z.number().int().positive().max(10), reason: shortText(2000), failedAt: z.string().datetime() }).strict(),
  z.object({ kind: z.literal("task_retry_queued"), taskId: id, reason: shortText(1000), queuedAt: z.string().datetime() }).strict(),
  z.object({ kind: z.literal("phase_completed"), phaseId: id, completedAt: z.string().datetime(), evidenceRefs: z.array(shortText(500)).max(100) }).strict(),
  z.object({ kind: z.literal("phase_reopened"), phaseId: id, reviewId: id, reopenedAt: z.string().datetime() }).strict(),
  z.object({ kind: z.literal("project_completed"), completedAt: z.string().datetime() }).strict(),
  z.object({ kind: z.literal("project_cancelled"), reason: shortText(1000), cancelledAt: z.string().datetime() }).strict()
]);

export const projectExecutionTransitionEventSchema = z.object({
  schemaVersion: z.literal(1),
  actionId: id,
  projectId: id,
  scopeId: id,
  expectedVersion: z.number().int().positive(),
  nextVersion: z.number().int().positive(),
  transition: projectExecutionTransitionSchema,
  recordedAt: z.string().datetime()
}).strict().superRefine((event, context) => {
  if (event.nextVersion !== event.expectedVersion + 1) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["nextVersion"], message: "Project graph version must advance exactly once per transition." });
  }
});


export const projectGraphProposalProvenanceSchema = z.object({
  schemaVersion: z.literal(1),
  sourceRunId: id,
  sourceEventCount: z.number().int().positive(),
  sourceHeadSeq: z.number().int().nonnegative(),
  draftHash: z.string().regex(/^[a-f0-9]{64}$/i),
  planner: z.object({
    seatId: z.enum(["gpt", "claude", "grok"]),
    providerId: shortText(120),
    modelId: shortText(200)
  }).strict(),
  proposedAt: z.string().datetime()
}).strict().superRefine((provenance, context) => {
  if (provenance.sourceHeadSeq !== provenance.sourceEventCount - 1) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["sourceHeadSeq"],
      message: "Source run head sequence must match its event count."
    });
  }
});

export const projectExecutionGraphProposalEventSchema = z.object({
  graph: projectExecutionGraphSchema,
  provenance: projectGraphProposalProvenanceSchema
}).strict().superRefine((event, context) => {
  if (event.graph.runId !== event.provenance.sourceRunId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["provenance", "sourceRunId"],
      message: "Proposal provenance must reference the graph's source run."
    });
  }
});

export type ProjectGraphProposalProvenance = z.infer<typeof projectGraphProposalProvenanceSchema>;