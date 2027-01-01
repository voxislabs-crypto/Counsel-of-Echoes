import { createHash, randomUUID } from "node:crypto";
import type { CouncilEvent } from "../core/schemas.js";
import type { CollaborationBlackboard } from "./collaborationFabricContracts.js";
import type { ProjectArtifactStore } from "./projectArtifactStore.js";
import { validateCollaborationEventPayload } from "./collaborationSchemas.js";
import {
  projectExecutionGraphSchema,
  projectExecutionTransitionEventSchema,
  projectExecutionGraphProposalEventSchema,
  projectGraphProposalProvenanceSchema,
  type ProjectGraphProposalProvenance,
  projectExecutionTransitionSchema,
  type ProjectExecutionGraph,
  type ProjectTask
} from "./projectExecutionGraphContracts.js";

export type ProjectStatus = "proposed" | "approved" | "running" | "completed" | "cancelled";
export type PhaseStatus = "pending" | "active" | "completed" | "cancelled";
export type TaskStatus = "pending" | "running" | "verifying" | "completed" | "failed" | "cancelled";

export type ProjectTaskOutput = {
  contractId: string;
  artifactRef: string;
  sha256: string;
};

export type ProjectMilestoneReview = {
  reviewId: string;
  projectId: string;
  scopeId: string;
  phaseId: string;
  expectedGraphVersion: number;
  decision: "accept" | "reject" | "request_changes";
  reviewerUserId: string;
  reviewerSessionId: string;
  comment: string;
  recordedAt: string;
};

export type ProjectVerificationRecord = {
  ownerKind: "task" | "phase";
  ownerId: string;
  criterionId: string;
  attempt: number;
  result: "passed" | "failed" | "blocked";
  evidenceRef: string;
  evidenceSha256: string;
  note: string;
  verifier: string;
  verifiedAt: string;
  trusted: boolean;
  outputContractId: string | null;
};

export type ProjectExecutionState = {
  schemaVersion: 1;
  projectId: string;
  runId: string;
  scopeId: string;
  graph: ProjectExecutionGraph;
  proposalProvenance: ProjectGraphProposalProvenance | null;
  version: number;
  status: ProjectStatus;
  approvedBy: string | null;
  approvedAt: string | null;
  phases: Array<{
    phaseId: string;
    status: PhaseStatus;
    startedAt: string | null;
    completedAt: string | null;
    evidenceRefs: string[];
  }>;
  tasks: Array<{
    taskId: string;
    status: TaskStatus;
    attemptCount: number;
    workerId: string | null;
    leaseExpiresAt: string | null;
    startedAt: string | null;
    completedAt: string | null;
    failureReason: string | null;
    outputs: ProjectTaskOutput[];
  }>;
  verifications: ProjectVerificationRecord[];
  milestoneReviews: ProjectMilestoneReview[];
  cursor: { runId: string; seq: number };
};

type Transition = ReturnType<typeof projectExecutionTransitionSchema.parse>;
type History = { events: CouncilEvent[]; headSeq: number };

export type ReadyProjectTask = {
  taskId: string;
  phaseId: string;
  priority: number;
  category: ProjectTask["category"];
  executionTarget: ProjectTask["executionTarget"];
  requiredCapabilities: ProjectTask["requiredCapabilities"];
  resourceRequirements: ProjectTask["resources"];
};

export class ProjectExecutionGraphStore {
  constructor(
    private readonly blackboard: CollaborationBlackboard,
    private readonly artifacts?: ProjectArtifactStore
  ) {}

  async create(graphInput: ProjectExecutionGraph): Promise<ProjectExecutionState> {
    const graph = projectExecutionGraphSchema.parse(graphInput);
    const history = await this.readHistory(graph.runId);
    const existingEvent = history.events.find((event) =>
      (event.type === "collaboration.project.graph.created" || event.type === "collaboration.project.graph.proposed") &&
      (event.payload.graph as { projectId?: string } | undefined)?.projectId === graph.projectId
    );

    if (existingEvent) {
      const existing = await this.read(graph.runId, graph.projectId);
      if (!existing) throw new Error("Project graph history exists but could not be projected.");
      if (JSON.stringify(existing.graph) !== JSON.stringify(graph)) {
        throw new Error("Project ID already exists with a different immutable graph definition.");
      }
      return existing;
    }

    if (graphInput.runId !== graph.runId) throw new Error("Project graph run identity changed during validation.");
    await this.blackboard.append({
      runId: graph.runId,
      idempotencyKey: `project-graph:${graph.projectId}:created`,
      expectedLastSeq: history.headSeq,
      event: {
        type: "collaboration.project.graph.created",
        payload: { graph }
      }
    });
    const created = await this.read(graph.runId, graph.projectId);
    if (!created) throw new Error("Project graph was appended but could not be replayed.");
    return created;
  }

  async persistProposal(input: {
    graph: ProjectExecutionGraph;
    provenance: ProjectGraphProposalProvenance;
  }): Promise<ProjectExecutionState> {
    const graph = projectExecutionGraphSchema.parse(input.graph);
    const provenance = projectGraphProposalProvenanceSchema.parse(input.provenance);
    const payload = projectExecutionGraphProposalEventSchema.parse({ graph, provenance });
    if (graph.runId !== provenance.sourceRunId) {
      throw new Error("Proposal source run must match the project graph run.");
    }

    const history = await this.readHistory(graph.runId);
    const existingProposal = history.events.find((event) =>
      event.type === "collaboration.project.graph.proposed" &&
      (event.payload.graph as { projectId?: string } | undefined)?.projectId === graph.projectId
    );
    if (existingProposal) {
      if (!validateCollaborationEventPayload(existingProposal.type, existingProposal.payload)) {
        throw new Error("Persisted project proposal failed schema validation.");
      }
      const existingPayload = projectExecutionGraphProposalEventSchema.parse(existingProposal.payload);
      if (JSON.stringify(existingPayload.graph) !== JSON.stringify(graph) ||
          JSON.stringify(existingPayload.provenance) !== JSON.stringify(provenance)) {
        throw new Error("Project ID already has a different immutable proposal or provenance record.");
      }
      const existing = await this.read(graph.runId, graph.projectId);
      if (!existing) throw new Error("Persisted project proposal could not be replayed.");
      return existing;
    }

    const existingCreated = history.events.find((event) =>
      event.type === "collaboration.project.graph.created" &&
      (event.payload.graph as { projectId?: string } | undefined)?.projectId === graph.projectId
    );
    if (existingCreated) {
      throw new Error("Project graph already exists without proposal provenance; a planner proposal cannot be attached after creation.");
    }
    if (history.headSeq !== provenance.sourceHeadSeq) {
      throw new Error("Source Council run changed after the proposal was prepared; regenerate the proposal against the current run head.");
    }

    await this.blackboard.append({
      runId: graph.runId,
      idempotencyKey: "project-graph:" + graph.projectId + ":proposal:" + provenance.draftHash,
      expectedLastSeq: history.headSeq,
      event: {
        type: "collaboration.project.graph.proposed",
        payload
      }
    });
    const persisted = await this.read(graph.runId, graph.projectId);
    if (!persisted) throw new Error("Project proposal was appended but could not be replayed.");
    return persisted;
  }
  async read(runId: string, projectId: string): Promise<ProjectExecutionState | null> {
    const history = await this.readHistory(runId);
    return this.projectHistory(history, runId, projectId);
  }

  async approve(input: {
    runId: string;
    projectId: string;
    approvedBy: string;
    approvedAt: string;
    actionId?: string;
  }): Promise<ProjectExecutionState> {
    const state = await this.requireState(input.runId, input.projectId);
    return this.transition(input, {
      kind: "approved",
      approvedBy: input.approvedBy,
      approvedAt: input.approvedAt,
      draftHash: state.proposalProvenance?.draftHash ?? null
    }, state.version);
  }

  async approveProposal(input: {
    runId: string;
    projectId: string;
    expectedDraftHash: string;
    approvedBy: string;
    approvedAt: string;
    actionId?: string;
  }): Promise<ProjectExecutionState> {
    const state = await this.requireState(input.runId, input.projectId);
    if (!state.proposalProvenance) {
      throw new Error("Project graph has no persisted Council proposal provenance to approve.");
    }
    if (state.proposalProvenance.draftHash !== input.expectedDraftHash) {
      throw new Error("Approval draft hash does not match the currently persisted proposal.");
    }
    return this.approve(input);
  }
  async startProject(input: {
    runId: string;
    projectId: string;
    startedAt: string;
    actionId?: string;
    expectedVersion?: number;
  }): Promise<ProjectExecutionState> {
    return this.transition(input, { kind: "project_started", startedAt: input.startedAt }, input.expectedVersion);
  }

  async startPhase(input: {
    runId: string;
    projectId: string;
    phaseId: string;
    startedAt: string;
    actionId?: string;
    expectedVersion?: number;
  }): Promise<ProjectExecutionState> {
    return this.transition(input, {
      kind: "phase_started",
      phaseId: input.phaseId,
      startedAt: input.startedAt
    }, input.expectedVersion);
  }

  async startTask(input: {
    runId: string;
    projectId: string;
    taskId: string;
    workerId: string;
    startedAt: string;
    leaseDurationMs: number;
    actionId?: string;
  }): Promise<ProjectExecutionState> {
    if (!Number.isInteger(input.leaseDurationMs) || input.leaseDurationMs < 1000 || input.leaseDurationMs > 86_400_000) {
      throw new Error("Project task lease duration must be between one second and 24 hours.");
    }
    const state = await this.requireState(input.runId, input.projectId);
    const task = state.graph.tasks.find((item) => item.taskId === input.taskId);
    const runtime = state.tasks.find((item) => item.taskId === input.taskId);
    if (!task || !runtime) throw new Error(`Unknown project task: ${input.taskId}.`);
    if (input.leaseDurationMs > task.budgets.timeoutMs) {
      throw new Error("Task lease duration cannot exceed the approved task timeout budget.");
    }
    if (!getReadyProjectTasks(state).some((item) => item.taskId === input.taskId)) {
      throw new Error("Project task is not ready: phase, dependencies, concurrency, or resource gates are not satisfied.");
    }
    const attempt = runtime.attemptCount + 1;
    if (attempt > task.budgets.maxAttempts) throw new Error("Project task exhausted its approved attempt budget.");
    const leaseExpiresAt = new Date(Date.parse(input.startedAt) + input.leaseDurationMs).toISOString();
    return this.transition(input, {
      kind: "task_started",
      taskId: input.taskId,
      workerId: input.workerId,
      attempt,
      leaseExpiresAt,
      startedAt: input.startedAt
    }, state.version);
  }

  async recordVerification(input: {
    runId: string;
    projectId: string;
    ownerKind: "task" | "phase";
    ownerId: string;
    criterionId: string;
    attempt: number;
    result: "passed" | "failed" | "blocked";
    evidenceRef: string;
    evidenceSha256: string;
    note: string;
    verifier: string;
    verifiedAt: string;
    actionId?: string;
  }): Promise<ProjectExecutionState> {
    return this.transition(input, {
      kind: "verification_recorded",
      ownerKind: input.ownerKind,
      ownerId: input.ownerId,
      criterionId: input.criterionId,
      attempt: input.attempt,
      result: input.result,
      evidenceRef: input.evidenceRef,
      evidenceSha256: input.evidenceSha256,
      note: input.note,
      verifier: input.verifier,
      verifiedAt: input.verifiedAt,
      trust: "legacy",
      outputContractId: null
    });
  }

  /**
   * Trusted server-composition entry point. Never expose this method directly
   * to untrusted HTTP input; the verifier identity must come from composition.
   */
  async recordTrustedVerification(input: {
    runId: string;
    projectId: string;
    ownerKind: "task";
    ownerId: string;
    criterionId: string;
    attempt: number;
    result: "passed" | "failed" | "blocked";
    evidenceRef: string;
    evidenceSha256: string;
    note: string;
    verifier: string;
    verifiedAt: string;
    outputContractId: string;
    actionId?: string;
  }): Promise<ProjectExecutionState> {
    return this.transition(input, {
      kind: "verification_recorded",
      ownerKind: input.ownerKind,
      ownerId: input.ownerId,
      criterionId: input.criterionId,
      attempt: input.attempt,
      result: input.result,
      evidenceRef: input.evidenceRef,
      evidenceSha256: input.evidenceSha256,
      note: input.note,
      verifier: input.verifier,
      verifiedAt: input.verifiedAt,
      trust: "trusted",
      outputContractId: input.outputContractId
    });
  }

  /**
   * Trusted in-process phase-review entry point. This does not authenticate a
   * human by itself; application composition must supply a verified reviewer.
   */
  async recordTrustedPhaseVerification(input: {
    runId: string;
    projectId: string;
    ownerId: string;
    criterionId: string;
    result: "passed" | "failed" | "blocked";
    evidenceRef: string;
    evidenceSha256: string;
    note: string;
    verifier: string;
    verifiedAt: string;
    actionId?: string;
    expectedVersion?: number;
  }): Promise<ProjectExecutionState> {
    const state = await this.requireState(input.runId, input.projectId);
    const phase = state.phases.find((item) => item.phaseId === input.ownerId);
    const criterion = state.graph.acceptanceCriteria.find((item) => item.criterionId === input.criterionId);
    if (!phase || phase.status !== "active" || !criterion ||
        criterion.ownerKind !== "phase" || criterion.ownerId !== input.ownerId ||
        criterion.verificationMethod === "human_review" || criterion.verificationMethod === "manual_check") {
      throw new Error("Trusted phase verification must target an active phase execution criterion.");
    }
    return this.transition(input, {
      kind: "verification_recorded",
      ownerKind: "phase",
      ownerId: input.ownerId,
      criterionId: input.criterionId,
      attempt: 0,
      result: input.result,
      evidenceRef: input.evidenceRef,
      evidenceSha256: input.evidenceSha256,
      note: input.note,
      verifier: input.verifier,
      verifiedAt: input.verifiedAt,
      trust: "trusted",
      outputContractId: null
    }, input.expectedVersion);
  }

  async recordTrustedPhaseReview(input: {
    runId: string;
    projectId: string;
    ownerId: string;
    criterionId: string;
    result: "passed" | "failed" | "blocked";
    evidenceRef: string;
    evidenceSha256: string;
    note: string;
    reviewer: string;
    reviewedAt: string;
    actionId?: string;
  }): Promise<ProjectExecutionState> {
    const state = await this.requireState(input.runId, input.projectId);
    const criterion = state.graph.acceptanceCriteria.find((item) => item.criterionId === input.criterionId);
    if (!criterion || criterion.ownerKind !== "phase" || criterion.ownerId !== input.ownerId ||
        (criterion.verificationMethod !== "human_review" && criterion.verificationMethod !== "manual_check")) {
      throw new Error("Trusted phase review must target a declared human/manual phase criterion.");
    }
    return this.transition(input, {
      kind: "verification_recorded",
      ownerKind: "phase",
      ownerId: input.ownerId,
      criterionId: input.criterionId,
      attempt: 0,
      result: input.result,
      evidenceRef: input.evidenceRef,
      evidenceSha256: input.evidenceSha256,
      note: input.note,
      verifier: input.reviewer,
      verifiedAt: input.reviewedAt,
      trust: "trusted",
      outputContractId: null
    });
  }

  async completeTask(input: {
    runId: string;
    projectId: string;
    taskId: string;
    attempt: number;
    outputs: ProjectTaskOutput[];
    completedAt: string;
    actionId?: string;
  }): Promise<ProjectExecutionState> {
    if (!this.artifacts) throw new Error("Task completion requires the trusted project artifact store.");
    const state = await this.requireState(input.runId, input.projectId);
    const definition = requireTaskDefinition(state, input.taskId);
    const runtime = requireTaskRuntime(state, input.taskId);
    if (runtime.attemptCount !== input.attempt || (runtime.status !== "running" && runtime.status !== "verifying")) {
      throw new Error("Task completion must reference the currently running attempt.");
    }
    const contractIds = new Set<string>();
    for (const output of input.outputs) {
      if (contractIds.has(output.contractId)) throw new Error("Task completion contains duplicate output contracts.");
      contractIds.add(output.contractId);
      if (!definition.outputContracts.some((contract) => contract.contractId === output.contractId)) {
        throw new Error("Task completion contains an undeclared output contract.");
      }
      const bytes = await this.artifacts!.read({ runId: input.runId, projectId: input.projectId,
        taskId: input.taskId, attempt: input.attempt, contractId: output.contractId }, output.artifactRef);
      const digest = createHash("sha256").update(bytes).digest("hex");
      if (digest !== output.sha256.toLowerCase()) throw new Error("Task completion output digest does not match persisted artifact bytes.");
    }
    const requiredOutputs = definition.outputContracts.filter((contract) => contract.required);
    if (requiredOutputs.some((contract) => !contractIds.has(contract.contractId))) {
      throw new Error("Task cannot close: one or more required output artifacts are missing.");
    }
    for (const criterion of state.graph.acceptanceCriteria.filter((item) =>
      item.ownerKind === "task" && item.ownerId === input.taskId && item.required
    )) {
      const evidence = state.verifications.find((item) => item.ownerKind === "task" && item.ownerId === input.taskId &&
        item.criterionId === criterion.criterionId && item.attempt === input.attempt);
      if (!evidence?.trusted || evidence.result !== "passed" || !evidence.outputContractId) continue;
      const output = input.outputs.find((item) => item.contractId === evidence.outputContractId);
      if (!output || output.artifactRef !== evidence.evidenceRef || output.sha256.toLowerCase() !== evidence.evidenceSha256.toLowerCase()) {
        throw new Error(`Task completion evidence for criterion ${criterion.criterionId} does not match its verified output.`);
      }
      const bytes = await this.artifacts!.read({ runId: input.runId, projectId: input.projectId,
        taskId: input.taskId, attempt: input.attempt, contractId: evidence.outputContractId }, evidence.evidenceRef);
      const digest = createHash("sha256").update(bytes).digest("hex");
      if (digest !== evidence.evidenceSha256.toLowerCase()) {
        throw new Error(`Task completion evidence for criterion ${criterion.criterionId} failed integrity revalidation.`);
      }
    }
    return this.transition(input, {
      kind: "task_completed",
      taskId: input.taskId,
      attempt: input.attempt,
      outputs: input.outputs,
      completedAt: input.completedAt
    });
  }

  async failTask(input: {
    runId: string;
    projectId: string;
    taskId: string;
    attempt: number;
    reason: string;
    failedAt: string;
    actionId?: string;
  }): Promise<ProjectExecutionState> {
    return this.transition(input, {
      kind: "task_failed",
      taskId: input.taskId,
      attempt: input.attempt,
      reason: input.reason,
      failedAt: input.failedAt
    });
  }

  async retryTask(input: {
    runId: string;
    projectId: string;
    taskId: string;
    reason: string;
    queuedAt: string;
    actionId?: string;
  }): Promise<ProjectExecutionState> {
    return this.transition(input, {
      kind: "task_retry_queued",
      taskId: input.taskId,
      reason: input.reason,
      queuedAt: input.queuedAt
    });
  }

  async completePhase(input: {
    runId: string;
    projectId: string;
    phaseId: string;
    evidenceRefs: string[];
    completedAt: string;
    actionId?: string;
    expectedVersion?: number;
  }): Promise<ProjectExecutionState> {
    return this.transition(input, {
      kind: "phase_completed",
      phaseId: input.phaseId,
      evidenceRefs: input.evidenceRefs,
      completedAt: input.completedAt
    }, input.expectedVersion);
  }

  async reopenPhase(input: {
    runId: string;
    projectId: string;
    phaseId: string;
    reviewId: string;
    reopenedAt: string;
    actionId?: string;
  }): Promise<ProjectExecutionState> {
    const state = await this.requireState(input.runId, input.projectId);
    return this.transition(input, {
      kind: "phase_reopened",
      phaseId: input.phaseId,
      reviewId: input.reviewId,
      reopenedAt: input.reopenedAt
    }, state.version);
  }

  async completeProject(input: {
    runId: string;
    projectId: string;
    completedAt: string;
    actionId?: string;
  }): Promise<ProjectExecutionState> {
    return this.transition(input, { kind: "project_completed", completedAt: input.completedAt });
  }

  async cancelProject(input: {
    runId: string;
    projectId: string;
    reason: string;
    cancelledAt: string;
    actionId?: string;
  }): Promise<ProjectExecutionState> {
    return this.transition(input, {
      kind: "project_cancelled",
      reason: input.reason,
      cancelledAt: input.cancelledAt
    });
  }

  async reclaimExpiredTask(input: {
    runId: string;
    projectId: string;
    taskId: string;
    now: string;
    actionId?: string;
  }): Promise<ProjectExecutionState> {
    const state = await this.requireState(input.runId, input.projectId);
    const task = state.tasks.find((item) => item.taskId === input.taskId);
    if (!task || (task.status !== "running" && task.status !== "verifying") ||
        !task.leaseExpiresAt || task.leaseExpiresAt > input.now) {
      throw new Error("Project task has no expired active lease to reclaim.");
    }
    return this.retryTask({ runId: input.runId, projectId: input.projectId, taskId: input.taskId, queuedAt: input.now, actionId: input.actionId, reason: "Worker lease expired; the task was returned to the ready queue." });
  }

  async readyTasks(runId: string, projectId: string): Promise<ReadyProjectTask[]> {
    return getReadyProjectTasks(await this.requireState(runId, projectId));
  }

  private async transition(
    input: { runId: string; projectId: string; actionId?: string },
    transition: Transition,
    expectedVersion?: number
  ): Promise<ProjectExecutionState> {
    const history = await this.readHistory(input.runId);
    const state = this.projectHistory(history, input.runId, input.projectId);
    if (!state) throw new Error(`Unknown project graph: ${input.projectId}.`);
    const actionId = input.actionId ?? randomUUID();

    const priorAction = history.events.find((event) =>
      event.type === "collaboration.project.execution.transition.recorded" &&
      (event.payload as { actionId?: string }).actionId === actionId
    );
    if (priorAction) {
      const parsed = projectExecutionTransitionEventSchema.parse(priorAction.payload);
      if (parsed.projectId !== input.projectId || JSON.stringify(parsed.transition) !== JSON.stringify(transition)) {
        throw new Error("Project action ID was reused with different transition content.");
      }
      return state;
    }

    if (expectedVersion !== undefined && state.version !== expectedVersion) {
      throw new Error(`Project graph version conflict: expected ${expectedVersion}, found ${state.version}.`);
    }
    const nextVersion = state.version + 1;
    const parsedTransition = projectExecutionTransitionSchema.parse(transition);
    applyProjectTransition(state, parsedTransition);
    const payload = projectExecutionTransitionEventSchema.parse({
      schemaVersion: 1,
      actionId,
      projectId: state.projectId,
      scopeId: state.scopeId,
      expectedVersion: state.version,
      nextVersion,
      transition: parsedTransition,
      recordedAt: transitionRecordedAt(parsedTransition)
    });

    await this.blackboard.append({
      runId: input.runId,
      idempotencyKey: `project-graph:${input.projectId}:action:${actionId}`,
      expectedLastSeq: history.headSeq,
      event: {
        type: "collaboration.project.execution.transition.recorded",
        payload
      }
    });
    const updated = await this.read(input.runId, input.projectId);
    if (!updated) throw new Error("Project transition was appended but the graph could not be replayed.");
    return updated;
  }

  private async requireState(runId: string, projectId: string): Promise<ProjectExecutionState> {
    const state = await this.read(runId, projectId);
    if (!state) throw new Error(`Unknown project graph: ${projectId}.`);
    return state;
  }

  private async readHistory(runId: string): Promise<History> {
    const events: CouncilEvent[] = [];
    let afterSeq = -1;
    let headSeq = -1;
    while (true) {
      const page = await this.blackboard.readEvents({ runId, afterSeq, limit: 500 });
      events.push(...page.events);
      headSeq = page.cursor.seq;
      if (!page.hasMore) break;
      if (page.nextSeq === null || page.nextSeq <= afterSeq) {
        throw new Error("Project graph replay returned a non-advancing event cursor.");
      }
      afterSeq = page.nextSeq;
    }
    if (events.length === 0 && headSeq === 0) headSeq = -1;
    return { events, headSeq };
  }

  private projectHistory(history: History, runId: string, projectId: string): ProjectExecutionState | null {
    const created = history.events.find((event) =>
      (event.type === "collaboration.project.graph.created" || event.type === "collaboration.project.graph.proposed") &&
      (event.payload.graph as { projectId?: string; runId?: string } | undefined)?.projectId === projectId
    );
    if (!created) return null;
    if (!validateCollaborationEventPayload(created.type, created.payload)) {
      throw new Error("Persisted project graph creation/proposal event failed schema validation.");
    }

    let graph: ProjectExecutionGraph;
    let proposalProvenance: ProjectGraphProposalProvenance | null = null;
    if (created.type === "collaboration.project.graph.proposed") {
      const proposal = projectExecutionGraphProposalEventSchema.parse(created.payload);
      graph = proposal.graph;
      proposalProvenance = proposal.provenance;
    } else {
      graph = projectExecutionGraphSchema.parse(created.payload.graph);
      const proposalEvent = history.events.find((event) =>
        event.type === "collaboration.project.graph.proposed" &&
        (event.payload.graph as { projectId?: string } | undefined)?.projectId === projectId
      );
      if (proposalEvent) {
        if (!validateCollaborationEventPayload(proposalEvent.type, proposalEvent.payload)) {
          throw new Error("Persisted project proposal provenance failed schema validation.");
        }
        const proposal = projectExecutionGraphProposalEventSchema.parse(proposalEvent.payload);
        if (JSON.stringify(proposal.graph) !== JSON.stringify(graph)) {
          throw new Error("Persisted project proposal graph differs from the immutable graph definition.");
        }
        proposalProvenance = proposal.provenance;
      }
    }
    if (graph.runId !== runId) throw new Error("Project graph run identity does not match its event stream.");

    const state = initialProjectExecutionState(graph, created.seq, proposalProvenance);
    for (const event of history.events) {
      if (event.seq <= created.seq) continue;
      if (event.type === "collaboration.project.milestone.review.recorded") {
        if (!validateCollaborationEventPayload(event.type, event.payload)) {
          throw new Error("Persisted milestone review at event " + event.seq + " failed schema validation.");
        }
        const review = event.payload as ProjectMilestoneReview;
        if (review.projectId !== projectId) continue;
        if (review.scopeId !== state.scopeId || !state.phases.some((phase) => phase.phaseId === review.phaseId)) {
          throw new Error("Persisted milestone review at event " + event.seq + " does not match its project scope or phase.");
        }
        if (review.expectedGraphVersion !== state.version) {
          throw new Error("Persisted milestone review at event " + event.seq + " targets a stale project graph version.");
        }
        if (review.decision !== "accept" && state.graph.phases.some((phase) =>
          phase.dependsOnPhaseIds.includes(review.phaseId) && state.phases.find((runtime) => runtime.phaseId === phase.phaseId)?.status !== "pending")) {
          throw new Error("Persisted milestone rejection/change request arrived after dependent phase execution had started.");
        }
        state.milestoneReviews.push(review);
        continue;
      }
      if (event.type !== "collaboration.project.execution.transition.recorded") continue;
      if (!validateCollaborationEventPayload(event.type, event.payload)) {
        throw new Error("Persisted project transition at event " + event.seq + " failed schema validation.");
      }
      const payload = projectExecutionTransitionEventSchema.parse(event.payload);
      if (payload.projectId !== projectId) continue;
      if (payload.scopeId !== state.scopeId || payload.expectedVersion !== state.version) {
        throw new Error("Project event history is inconsistent at event " + event.seq + ".");
      }
      applyProjectTransition(state, payload.transition);
      state.version = payload.nextVersion;
      state.cursor.seq = event.seq;
    }
    state.cursor.seq = Math.max(state.cursor.seq, history.headSeq);
    return state;
  }

}
export function initialProjectExecutionState(
  graphInput: ProjectExecutionGraph,
  createdSeq = 0,
  proposalProvenance: ProjectGraphProposalProvenance | null = null
): ProjectExecutionState {
  const graph = projectExecutionGraphSchema.parse(graphInput);
  return {
    schemaVersion: 1,
    projectId: graph.projectId,
    runId: graph.runId,
    scopeId: graph.scopeId,
    graph,
    proposalProvenance,
    version: 1,
    status: "proposed",
    approvedBy: null,
    approvedAt: null,
    phases: graph.phases.map((phase) => ({
      phaseId: phase.phaseId,
      status: "pending",
      startedAt: null,
      completedAt: null,
      evidenceRefs: []
    })),
    tasks: graph.tasks.map((task) => ({
      taskId: task.taskId,
      status: "pending",
      attemptCount: 0,
      workerId: null,
      leaseExpiresAt: null,
      startedAt: null,
      completedAt: null,
      failureReason: null,
      outputs: []
    })),
    verifications: [],
    milestoneReviews: [],
    cursor: { runId: graph.runId, seq: createdSeq }
  };
}

export type ProjectScheduleSnapshot = {
  projectId: string;
  runId: string;
  projectStatus: ProjectStatus;
  version: number;
  evaluatedAt: string;
  executionEnabled: boolean;
  startablePhases: Array<{ phaseId: string; dependsOnPhaseIds: string[] }>;
  readyTasks: ReadyProjectTask[];
  expiredLeases: Array<{
    taskId: string;
    attempt: number;
    workerId: string | null;
    leaseExpiresAt: string;
    retryBudgetAvailable: boolean;
  }>;
};

export function getProjectScheduleSnapshot(
  state: ProjectExecutionState,
  evaluatedAt: string
): ProjectScheduleSnapshot {
  if (!Number.isFinite(Date.parse(evaluatedAt))) {
    throw new Error("Schedule evaluation time must be a valid timestamp.");
  }
  const completedPhases = new Set(state.phases
    .filter((phase) => phase.status === "completed" && latestMilestoneReview(state, phase.phaseId)?.decision === "accept")
    .map((phase) => phase.phaseId));
  const startablePhases = state.status === "running"
    ? state.graph.phases
      .filter((phase) => state.phases.find((runtime) => runtime.phaseId === phase.phaseId)?.status === "pending")
      .filter((phase) => phase.dependsOnPhaseIds.every((dependency) => completedPhases.has(dependency)))
      .map((phase) => ({ phaseId: phase.phaseId, dependsOnPhaseIds: [...phase.dependsOnPhaseIds] }))
    : [];
  const taskDefinitions = new Map(state.graph.tasks.map((task) => [task.taskId, task]));
  const expiredLeases = state.status === "running"
    ? state.tasks.flatMap((runtime) => {
      if ((runtime.status !== "running" && runtime.status !== "verifying") ||
          !runtime.leaseExpiresAt || runtime.leaseExpiresAt > evaluatedAt) return [];
      const definition = taskDefinitions.get(runtime.taskId);
      if (!definition) return [];
      return [{
        taskId: runtime.taskId,
        attempt: runtime.attemptCount,
        workerId: runtime.workerId,
        leaseExpiresAt: runtime.leaseExpiresAt,
        retryBudgetAvailable: runtime.attemptCount < definition.budgets.maxAttempts
      }];
    })
    : [];
  return {
    projectId: state.projectId,
    runId: state.runId,
    projectStatus: state.status,
    version: state.version,
    evaluatedAt,
    executionEnabled: state.status === "running",
    startablePhases,
    readyTasks: getReadyProjectTasks(state),
    expiredLeases
  };
}

export function getReadyProjectTasks(state: ProjectExecutionState): ReadyProjectTask[] {
  if (state.status !== "running") return [];
  const activeTasks = state.tasks.filter((task) => task.status === "running" || task.status === "verifying");
  const availableSlots = Math.max(0, state.graph.maxParallelTasks - activeTasks.length);
  if (availableSlots === 0) return [];

  const taskById = new Map(state.graph.tasks.map((task) => [task.taskId, task]));
  const runtimeById = new Map(state.tasks.map((task) => [task.taskId, task]));
  const completed = new Set(state.tasks.filter((task) => task.status === "completed").map((task) => task.taskId));
  const phaseStates = new Map(state.phases.map((phase) => [phase.phaseId, phase]));
  const phaseOrder = new Map(state.graph.phases.map((phase, index) => [phase.phaseId, index]));
  const taskOrder = new Map(state.graph.tasks.map((task, index) => [task.taskId, index]));
  const candidates = state.graph.tasks
    .filter((task) => phaseStates.get(task.phaseId)?.status === "active")
    .filter((task) => runtimeById.get(task.taskId)?.status === "pending")
    .filter((task) => task.dependsOnTaskIds.every((dependency) => completed.has(dependency)))
    .sort((left, right) =>
      right.priority - left.priority ||
      (phaseOrder.get(left.phaseId)! - phaseOrder.get(right.phaseId)!) ||
      (taskOrder.get(left.taskId)! - taskOrder.get(right.taskId)!)
    );

  const selected: ProjectTask[] = [];
  for (const task of candidates) {
    if (selected.length >= availableSlots) break;
    if (!resourcesFit(task, [...activeTasks.flatMap((runtime) => {
      const active = taskById.get(runtime.taskId);
      return active ? [active] : [];
    }), ...selected], state.graph)) continue;
    selected.push(task);
  }
  return selected.map((task) => ({
    taskId: task.taskId,
    phaseId: task.phaseId,
    priority: task.priority,
    category: task.category,
    executionTarget: task.executionTarget,
    requiredCapabilities: [...task.requiredCapabilities],
    resourceRequirements: task.resources.map((resource) => ({ ...resource }))
  }));
}

function resourcesFit(candidate: ProjectTask, active: ProjectTask[], graph: ProjectExecutionGraph): boolean {
  for (const request of candidate.resources) {
    const pool = graph.resources.find((resource) => resource.resourceId === request.resourceId);
    if (!pool) return false;
    const current = active.flatMap((task) =>
      task.resources.filter((resource) => resource.resourceId === request.resourceId)
    );
    if (request.mode === "exclusive" && current.length > 0) return false;
    if (current.some((resource) => resource.mode === "exclusive")) return false;
    const used = current.reduce((sum, resource) => sum + resource.units, 0);
    if (used + request.units > pool.capacity) return false;
  }
  return true;
}

function applyProjectTransition(state: ProjectExecutionState, transition: Transition): void {
  switch (transition.kind) {
    case "approved": {
      if (state.status !== "proposed") throw new Error("Only a proposed project graph can be approved.");
      const expectedDraftHash = state.proposalProvenance?.draftHash ?? null;
      if (transition.draftHash !== expectedDraftHash) {
        throw new Error("Approval must reference the exact persisted proposal draft hash.");
      }
      state.status = "approved";
      state.approvedBy = transition.approvedBy;
      state.approvedAt = transition.approvedAt;
      return;
    }
    case "project_started": {
      if (state.status !== "approved") throw new Error("Project execution requires prior graph approval.");
      state.status = "running";
      return;
    }
    case "phase_started": {
      assertProjectRunning(state);
      const phase = requirePhase(state, transition.phaseId);
      if (phase.status !== "pending") throw new Error("Only a pending phase can be started.");
      const definition = state.graph.phases.find((item) => item.phaseId === transition.phaseId)!;
      const completed = new Set(state.phases
        .filter((item) => item.status === "completed" && latestMilestoneReview(state, item.phaseId)?.decision === "accept")
        .map((item) => item.phaseId));
      if (!definition.dependsOnPhaseIds.every((dependency) => completed.has(dependency))) {
        throw new Error("Phase cannot start before all prerequisite phases are complete.");
      }
      phase.status = "active";
      phase.startedAt = transition.startedAt;
      return;
    }
    case "task_started": {
      assertProjectRunning(state);
      const definition = requireTaskDefinition(state, transition.taskId);
      const phase = requirePhase(state, definition.phaseId);
      if (phase.status !== "active") throw new Error("Task's phase is not active.");
      const task = requireTaskRuntime(state, transition.taskId);
      if (task.status !== "pending") throw new Error("Only a pending task can start.");
      const completed = new Set(state.tasks.filter((item) => item.status === "completed").map((item) => item.taskId));
      if (!definition.dependsOnTaskIds.every((dependency) => completed.has(dependency))) {
        throw new Error("Task cannot start before all task dependencies are complete.");
      }
      if (transition.attempt !== task.attemptCount + 1 || transition.attempt > definition.budgets.maxAttempts) {
        throw new Error("Task attempt does not match its approved retry budget.");
      }
      if (Date.parse(transition.leaseExpiresAt) <= Date.parse(transition.startedAt)) {
        throw new Error("Task lease must expire after its start time.");
      }
      if (Date.parse(transition.leaseExpiresAt) - Date.parse(transition.startedAt) > definition.budgets.timeoutMs) {
        throw new Error("Task lease duration exceeds the approved task timeout budget.");
      }
      if (!getReadyProjectTasks(state).some((item) => item.taskId === transition.taskId)) {
        throw new Error("Task start violates the project concurrency or resource schedule.");
      }
      task.status = "running";
      task.attemptCount = transition.attempt;
      task.workerId = transition.workerId;
      task.leaseExpiresAt = transition.leaseExpiresAt;
      task.startedAt = transition.startedAt;
      task.completedAt = null;
      task.failureReason = null;
      task.outputs = [];
      return;
    }
    case "verification_recorded": {
      const criterion = state.graph.acceptanceCriteria.find((item) => item.criterionId === transition.criterionId);
      if (!criterion || criterion.ownerKind !== transition.ownerKind || criterion.ownerId !== transition.ownerId) {
        throw new Error("Verification does not match a criterion in the project graph.");
      }
      if (!criterion.required && transition.result === "blocked") {
        // Optional criteria may remain unresolved without blocking task or phase closure.
      }
      if (transition.ownerKind === "task") {
        const definition = requireTaskDefinition(state, transition.ownerId);
        const runtime = requireTaskRuntime(state, transition.ownerId);
        if (!definition.acceptanceCriterionIds.includes(transition.criterionId) ||
            (runtime.status !== "running" && runtime.status !== "verifying") ||
            transition.attempt !== runtime.attemptCount) {
          throw new Error("Task verification is not bound to the active task attempt.");
        }
        runtime.status = "verifying";
      } else {
        const phaseDefinition = state.graph.phases.find((item) => item.phaseId === transition.ownerId);
        const phase = requirePhase(state, transition.ownerId);
        if (!phaseDefinition?.acceptanceCriterionIds.includes(transition.criterionId) || phase.status !== "active" || transition.attempt !== 0) {
          throw new Error("Phase verification is not bound to the active phase.");
        }
      }
      const duplicate = state.verifications.some((item) =>
        item.ownerKind === transition.ownerKind &&
        item.ownerId === transition.ownerId &&
        item.criterionId === transition.criterionId &&
        item.attempt === transition.attempt
      );
      if (duplicate) throw new Error("A verification result already exists for this criterion and attempt.");
      state.verifications.push({
        ownerKind: transition.ownerKind,
        ownerId: transition.ownerId,
        criterionId: transition.criterionId,
        attempt: transition.attempt,
        result: transition.result,
        evidenceRef: transition.evidenceRef,
        evidenceSha256: transition.evidenceSha256,
        note: transition.note,
        verifier: transition.verifier,
        verifiedAt: transition.verifiedAt,
        trusted: transition.trust === "trusted",
        outputContractId: transition.outputContractId
      });
      return;
    }
    case "task_completed": {
      assertProjectRunning(state);
      const definition = requireTaskDefinition(state, transition.taskId);
      const task = requireTaskRuntime(state, transition.taskId);
      if ((task.status !== "running" && task.status !== "verifying") || transition.attempt !== task.attemptCount) {
        throw new Error("Task completion must reference the currently running attempt.");
      }
      const requiredCriteria = state.graph.acceptanceCriteria.filter((criterion) =>
        criterion.ownerKind === "task" && criterion.ownerId === transition.taskId && criterion.required
      );
      for (const criterion of requiredCriteria) {
        const evidence = state.verifications.find((item) =>
          item.ownerKind === "task" && item.ownerId === transition.taskId &&
          item.criterionId === criterion.criterionId && item.attempt === transition.attempt
        );
        if (!evidence || evidence.result !== "passed" || !evidence.trusted ||
            !evidence.outputContractId ||
            !transition.outputs.some((output) =>
              output.contractId === evidence.outputContractId &&
              output.artifactRef === evidence.evidenceRef &&
              output.sha256.toLowerCase() === evidence.evidenceSha256.toLowerCase()
            )) {
          throw new Error(`Task cannot close: required acceptance criterion ${criterion.criterionId} has no passing evidence for this attempt.`);
        }
      }
      const requiredOutputs = definition.outputContracts.filter((output) => output.required);
      const outputIds = new Set(transition.outputs.map((output) => output.contractId));
      if (outputIds.size !== transition.outputs.length ||
          transition.outputs.some((output) => !definition.outputContracts.some((item) => item.contractId === output.contractId))) {
        throw new Error("Task completion contains duplicate or undeclared output contracts.");
      }
      if (requiredOutputs.some((output) => !outputIds.has(output.contractId))) {
        throw new Error("Task cannot close: one or more required output artifacts are missing.");
      }
      task.status = "completed";
      task.completedAt = transition.completedAt;
      task.leaseExpiresAt = null;
      task.workerId = null;
      task.outputs = transition.outputs.map((output) => ({ ...output }));
      return;
    }
    case "task_failed": {
      const definition = requireTaskDefinition(state, transition.taskId);
      const task = requireTaskRuntime(state, transition.taskId);
      if ((task.status !== "running" && task.status !== "verifying") || transition.attempt !== task.attemptCount ||
          transition.attempt > definition.budgets.maxAttempts) {
        throw new Error("Task failure must reference the currently active attempt.");
      }
      task.status = "failed";
      task.failureReason = transition.reason;
      task.leaseExpiresAt = null;
      task.workerId = null;
      return;
    }
    case "task_retry_queued": {
      const definition = requireTaskDefinition(state, transition.taskId);
      const task = requireTaskRuntime(state, transition.taskId);
      const expiredActiveLease = (task.status === "running" || task.status === "verifying") && task.leaseExpiresAt !== null && task.leaseExpiresAt <= transition.queuedAt;
      const failedVerification = state.verifications.some((item) => item.ownerKind === "task" && item.ownerId === transition.taskId && item.attempt === task.attemptCount && item.result !== "passed");
      if (task.status !== "failed" && !failedVerification && !expiredActiveLease) {
        throw new Error("Only a failed task, a task with failed verification, or a task with an expired lease can be requeued.");
      }
      if (task.attemptCount >= definition.budgets.maxAttempts) {
        throw new Error("Task cannot be requeued because its attempt budget is exhausted.");
      }
      task.status = "pending";
      task.workerId = null;
      task.leaseExpiresAt = null;
      task.startedAt = null;
      task.failureReason = null;
      task.outputs = [];
      return;
    }
    case "phase_completed": {
      assertProjectRunning(state);
      const definition = state.graph.phases.find((item) => item.phaseId === transition.phaseId);
      const phase = requirePhase(state, transition.phaseId);
      if (!definition || phase.status !== "active") throw new Error("Only an active phase can be completed.");
      const taskDefinitions = state.graph.tasks.filter((task) => definition.taskIds.includes(task.taskId));
      const taskStates = state.tasks.filter((task) => definition.taskIds.includes(task.taskId));
      const requiredTasks = taskDefinitions.filter((task) => task.required);
      if (requiredTasks.some((task) => taskStates.find((item) => item.taskId === task.taskId)?.status !== "completed")) {
        throw new Error("Phase cannot close until every required task is completed.");
      }
      if (taskStates.some((task) => task.status === "pending" || task.status === "running" || task.status === "verifying")) {
        throw new Error("Phase cannot close while any task is pending, running, or awaiting verification.");
      }
      const requiredCriteria = state.graph.acceptanceCriteria.filter((criterion) =>
        criterion.ownerKind === "phase" && criterion.ownerId === transition.phaseId && criterion.required
      );
      for (const criterion of requiredCriteria) {
        const evidence = state.verifications.find((item) =>
          item.ownerKind === "phase" && item.ownerId === transition.phaseId &&
          item.criterionId === criterion.criterionId && item.attempt === 0
        );
        if (!evidence || evidence.result !== "passed" || !evidence.trusted) {
          throw new Error(`Phase cannot close: required acceptance criterion ${criterion.criterionId} has no passing evidence.`);
        }
      }
      phase.status = "completed";
      phase.completedAt = transition.completedAt;
      phase.evidenceRefs = [...transition.evidenceRefs];
      return;
    }
    case "phase_reopened": {
      assertProjectRunning(state);
      const phase = requirePhase(state, transition.phaseId);
      if (phase.status !== "completed") throw new Error("Only a completed phase can be reopened for rework.");
      const review = latestMilestoneReview(state, transition.phaseId);
      if (!review || review.reviewId !== transition.reviewId || review.expectedGraphVersion !== state.version ||
          (review.decision !== "reject" && review.decision !== "request_changes")) {
        throw new Error("Phase rework must reference the latest reject or request-changes review for the current completed phase version.");
      }
      if (state.graph.phases.some((definition) => definition.dependsOnPhaseIds.includes(transition.phaseId) &&
          state.phases.find((runtime) => runtime.phaseId === definition.phaseId)?.status !== "pending")) {
        throw new Error("Phase cannot be reopened after a dependent phase has started.");
      }
      const definitions = state.graph.tasks.filter((task) => task.phaseId === transition.phaseId);
      const runtimes = state.tasks.filter((task) => definitions.some((definition) => definition.taskId === task.taskId));
      if (runtimes.some((task) => task.attemptCount >= definitions.find((definition) => definition.taskId === task.taskId)!.budgets.maxAttempts)) {
        throw new Error("Phase cannot be reopened because at least one task has exhausted its approved attempt budget.");
      }
      for (const task of runtimes) {
        if (task.status === "running" || task.status === "verifying") throw new Error("Phase cannot be reopened while a task has an active lease or verification.");
      }
      phase.status = "active";
      phase.startedAt = transition.reopenedAt;
      phase.completedAt = null;
      phase.evidenceRefs = [];
      for (const task of runtimes) {
        task.status = "pending";
        task.workerId = null;
        task.leaseExpiresAt = null;
        task.startedAt = null;
        task.completedAt = null;
        task.failureReason = null;
        task.outputs = [];
      }
      state.verifications = state.verifications.filter((record) => record.ownerId !== transition.phaseId &&
        !(record.ownerKind === "task" && definitions.some((definition) => definition.taskId === record.ownerId)));
      return;
    }
    case "project_completed": {
      assertProjectRunning(state);
      if (state.phases.some((phase) => phase.status === "active") || state.tasks.some((task) => task.status === "running" || task.status === "verifying")) {
        throw new Error("Project cannot close while a phase or task is still active.");
      }
      const requiredPhases = state.graph.phases.filter((phase) => phase.required);
      if (requiredPhases.some((phase) => {
        const runtime = state.phases.find((item) => item.phaseId === phase.phaseId);
        return runtime?.status !== "completed" || latestMilestoneReview(state, phase.phaseId)?.decision !== "accept";
      })) {
        throw new Error("Project cannot close until every required phase is completed.");
      }
      state.status = "completed";
      return;
    }
    case "project_cancelled": {
      if (state.status === "completed" || state.status === "cancelled") {
        throw new Error("A completed or cancelled project cannot be cancelled again.");
      }
      state.status = "cancelled";
      for (const phase of state.phases) if (phase.status !== "completed") phase.status = "cancelled";
      for (const task of state.tasks) if (task.status !== "completed") {
        task.status = "cancelled";
        task.workerId = null;
        task.leaseExpiresAt = null;
      }
      return;
    }
    default: {
      const exhaustive: never = transition;
      throw new Error(`Unsupported project transition: ${String(exhaustive)}`);
    }
  }
}

function assertProjectRunning(state: ProjectExecutionState): void {
  if (state.status !== "running") throw new Error("Project is not in the running state.");
}

function latestMilestoneReview(state: ProjectExecutionState, phaseId: string): ProjectMilestoneReview | undefined {
  for (let index = state.milestoneReviews.length - 1; index >= 0; index -= 1) {
    if (state.milestoneReviews[index].phaseId === phaseId) return state.milestoneReviews[index];
  }
  return undefined;
}

function requirePhase(state: ProjectExecutionState, phaseId: string): ProjectExecutionState["phases"][number] {
  const phase = state.phases.find((item) => item.phaseId === phaseId);
  if (!phase) throw new Error(`Unknown project phase: ${phaseId}.`);
  return phase;
}

function requireTaskRuntime(state: ProjectExecutionState, taskId: string): ProjectExecutionState["tasks"][number] {
  const task = state.tasks.find((item) => item.taskId === taskId);
  if (!task) throw new Error(`Unknown project task: ${taskId}.`);
  return task;
}

function requireTaskDefinition(state: ProjectExecutionState, taskId: string): ProjectTask {
  const task = state.graph.tasks.find((item) => item.taskId === taskId);
  if (!task) throw new Error(`Unknown project task: ${taskId}.`);
  return task;
}

function transitionRecordedAt(transition: Transition): string {
  switch (transition.kind) {
    case "approved": return transition.approvedAt;
    case "project_started": return transition.startedAt;
    case "phase_started": return transition.startedAt;
    case "task_started": return transition.startedAt;
    case "verification_recorded": return transition.verifiedAt;
    case "task_completed": return transition.completedAt;
    case "task_failed": return transition.failedAt;
    case "task_retry_queued": return transition.queuedAt;
    case "phase_completed": return transition.completedAt;
    case "phase_reopened": return transition.reopenedAt;
    case "project_completed": return transition.completedAt;
    case "project_cancelled": return transition.cancelledAt;
    default: {
      const exhaustive: never = transition;
      return String(exhaustive);
    }
  }
}