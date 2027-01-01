import { createHash, randomUUID } from "node:crypto";
import type { ProjectExecutionGraphStore } from "./projectExecutionGraph.js";
import type { ProjectArtifactStore } from "./projectArtifactStore.js";

export type ProjectCriterionVerifier = Readonly<{
  principalId: string;
  implementationId: string;
  version: string;
  verify(input: Readonly<{
    criterionId: string;
    description: string;
    method: string;
    artifact: Uint8Array;
    artifactSha256: string;
    workerProviderId?: string;
  }>): Promise<Readonly<{ result: "passed" | "failed" | "blocked"; note: string }>>;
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
      description: criterion.description,
      method: criterion.verificationMethod,
      artifact: bytes,
      artifactSha256,
      workerProviderId: input.workerProviderId
    });
    if (!verdict.note.trim()) throw new Error("Verifier must provide an auditable result note.");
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
      note: verdict.note,
      verifier: this.verifier.principalId + "@" + this.verifier.implementationId + ":" + this.verifier.version,
      verifiedAt: this.now(),
      outputContractId: input.contractId,
      actionId: input.actionId ?? "verify_" + randomUUID()
    });
  }
}
