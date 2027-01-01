import { createHash, randomUUID } from "node:crypto";
import type { ProjectExecutionGraphStore } from "./projectExecutionGraph.js";
import type { ProjectArtifactStore } from "./projectArtifactStore.js";

export type ProjectCriterionVerifier = Readonly<{
  principalId: string;
  implementationId: string;
  version: string;
  verify(input: Readonly<{
    criterionId: string;
    contractId?: string;
    description: string;
    method: string;
    artifact: Uint8Array;
    artifactSha256: string;
    workerProviderId?: string;
  }>): Promise<Readonly<{ result: "passed" | "failed" | "blocked"; note: string; evidence?: Uint8Array }>>;
}>;

/**
 * Trusted composition service for artifact-backed task verification.
 * The verifier is injected by application composition, never selected per request.
 * This service is not an authentication mechanism by itself: only trusted server
 * composition may expose it, and HTTP callers must not control verifier injection.
 */
export class ProjectVerificationService {
  constructor(
    private readonly graphs: ProjectExecutionGraphStore,
    private readonly artifacts: ProjectArtifactStore,
    private readonly verifier: ProjectCriterionVerifier,
    private readonly now: () => string = () => new Date().toISOString()
  ) {
    if (!verifier.principalId.trim() || !verifier.implementationId.trim() || !verifier.version.trim()) {
      throw new Error("A stable trusted verifier identity and version are required.");
    }
  }

  async verifyTaskCriterion(input: Readonly<{
    runId: string;
    projectId: string;
    taskId: string;
    criterionId: string;
    contractId: string;
    artifactRef: string;
    actionId?: string;
    workerProviderId?: string;
  }>) {
    const state = await this.graphs.read(input.runId, input.projectId);
    if (!state) throw new Error("Unknown project graph.");
    const definition = state.graph.tasks.find((task) => task.taskId === input.taskId);
    const runtime = state.tasks.find((task) => task.taskId === input.taskId);
    const criterion = state.graph.acceptanceCriteria.find((item) => item.criterionId === input.criterionId);
    if (!definition || !runtime || !criterion ||
        criterion.ownerKind !== "task" || criterion.ownerId !== input.taskId ||
        !definition.acceptanceCriterionIds.includes(input.criterionId)) {
      throw new Error("Verification request does not match a task acceptance criterion.");
    }
    if (runtime.status !== "running" && runtime.status !== "verifying") {
      throw new Error("Verification requires an active task attempt.");
    }
    if (runtime.workerId === this.verifier.principalId) {
      throw new Error("A task worker cannot independently verify its own attempt.");
    }
    if (criterion.verificationMethod === "human_review" || criterion.verificationMethod === "manual_check") {
      throw new Error("Human/manual criteria require a separately authorized human review path.");
    }
    const contract = definition.outputContracts.find((item) => item.contractId === input.contractId);
    if (!contract) throw new Error("Artifact contract is not declared by this task.");
    const scope = {
      runId: input.runId,
      projectId: input.projectId,
      taskId: input.taskId,
      attempt: runtime.attemptCount,
      contractId: input.contractId
    };
    const bytes = await this.artifacts.read(scope, input.artifactRef);
    const artifactSha256 = createHash("sha256").update(bytes).digest("hex");
    const verdict = await this.verifier.verify({
      criterionId: criterion.criterionId,
      contractId: input.contractId,
      description: criterion.description,
      method: criterion.verificationMethod,
      artifact: bytes,
      artifactSha256,
      workerProviderId: input.workerProviderId
    });
    if (!verdict.note.trim()) throw new Error("Verifier must provide an auditable result note.");
    const evidence = verdict.evidence
      ? await this.artifacts.put({
          runId: input.runId,
          projectId: input.projectId,
          taskId: input.taskId,
          attempt: runtime.attemptCount,
          contractId: "verification-" + createHash("sha256").update(input.criterionId).digest("hex").slice(0, 32)
        }, verdict.evidence)
      : null;
    return this.graphs.recordTrustedVerification({
      runId: input.runId,
      projectId: input.projectId,
      ownerKind: "task",
      ownerId: input.taskId,
      criterionId: input.criterionId,
      attempt: runtime.attemptCount,
      result: verdict.result,
      evidenceRef: input.artifactRef,
      evidenceSha256: artifactSha256,
      note: evidence
        ? verdict.note + " Execution evidence: " + evidence.artifactRef + " (SHA-256 " + evidence.sha256 + ")."
        : verdict.note,
      verifier: this.verifier.principalId + "@" + this.verifier.implementationId + ":" + this.verifier.version,
      verifiedAt: this.now(),
      outputContractId: input.contractId,
      actionId: input.actionId ?? "verify_" + randomUUID()
    });
  }

  async verifyPhaseCriterion(input: Readonly<{
    runId: string;
    projectId: string;
    phaseId: string;
    criterionId: string;
    taskId: string;
    contractId: string;
    artifactRef: string;
    expectedGraphVersion?: number;
    actionId?: string;
  }>) {
    const state = await this.graphs.read(input.runId, input.projectId);
    if (!state) throw new Error("Unknown project graph.");
    if (input.expectedGraphVersion !== undefined && state.version !== input.expectedGraphVersion) {
      throw new Error("Project graph version conflict: expected " + input.expectedGraphVersion + ", found " + state.version + ".");
    }
    const phaseDefinition = state.graph.phases.find((item) => item.phaseId === input.phaseId);
    const phaseRuntime = state.phases.find((item) => item.phaseId === input.phaseId);
    const criterion = state.graph.acceptanceCriteria.find((item) => item.criterionId === input.criterionId);
    if (!phaseDefinition || !phaseRuntime || !criterion ||
        criterion.ownerKind !== "phase" || criterion.ownerId !== input.phaseId ||
        !phaseDefinition.acceptanceCriterionIds.includes(input.criterionId)) {
      throw new Error("Verification request does not match a phase acceptance criterion.");
    }
    if (phaseRuntime.status !== "active") {
      throw new Error("Phase verification requires an active phase.");
    }
    if (!phaseDefinition.taskIds.every((taskId) =>
      state.tasks.find((task) => task.taskId === taskId)?.status === "completed")) {
      throw new Error("Phase verification requires all phase tasks to be completed.");
    }
    const taskDefinition = state.graph.tasks.find((task) => task.taskId === input.taskId);
    const taskRuntime = state.tasks.find((task) => task.taskId === input.taskId);
    if (!taskDefinition || !taskRuntime || taskDefinition.phaseId !== input.phaseId ||
        taskRuntime.status !== "completed" ||
        !taskRuntime.outputs.some((output) => output.contractId === input.contractId && output.artifactRef === input.artifactRef)) {
      throw new Error("Phase verification artifact must be a persisted output of a completed task in the active phase.");
    }
    if (criterion.verificationMethod === "human_review" || criterion.verificationMethod === "manual_check") {
      throw new Error("Human/manual criteria require a separately authorized human review path.");
    }
    if (!taskDefinition.outputContracts.some((contract) => contract.contractId === input.contractId)) {
      throw new Error("Artifact contract is not declared by the selected phase task.");
    }
    const scope = {
      runId: input.runId,
      projectId: input.projectId,
      taskId: input.taskId,
      attempt: taskRuntime.attemptCount,
      contractId: input.contractId
    };
    const bytes = await this.artifacts.read(scope, input.artifactRef);
    const artifactSha256 = createHash("sha256").update(bytes).digest("hex");
    const verdict = await this.verifier.verify({
      criterionId: criterion.criterionId,
      contractId: input.contractId,
      description: criterion.description,
      method: criterion.verificationMethod,
      artifact: bytes,
      artifactSha256
    });
    if (!verdict.note.trim()) throw new Error("Verifier must provide an auditable result note.");
    const evidence = verdict.evidence
      ? await this.artifacts.put({
          ...scope,
          contractId: "verification-" + createHash("sha256").update(input.criterionId).digest("hex").slice(0, 32)
        }, verdict.evidence)
      : null;
    return this.graphs.recordTrustedPhaseVerification({
      runId: input.runId,
      projectId: input.projectId,
      ownerId: input.phaseId,
      criterionId: input.criterionId,
      result: verdict.result,
      evidenceRef: evidence?.artifactRef ?? input.artifactRef,
      evidenceSha256: evidence?.sha256 ?? artifactSha256,
      note: verdict.note,
      verifier: this.verifier.principalId + "@" + this.verifier.implementationId + ":" + this.verifier.version,
      verifiedAt: this.now(),
      actionId: input.actionId ?? "verify-phase-" + randomUUID(),
      expectedVersion: input.expectedGraphVersion
    });
  }
}
