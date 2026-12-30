import { createHash } from "node:crypto";
import type { ProjectExecutionGraphStore, ProjectTaskOutput } from "./projectExecutionGraph.js";
import type { ProjectArtifactStore } from "./projectArtifactStore.js";

/**
 * Trusted task-closure boundary. Every submitted output is re-read from its
 * immutable, attempt-scoped artifact store location immediately before the
 * graph completion transition. HTTP input must not call this with arbitrary
 * graph/artifact-store instances or supply verifier identities.
 */
export class ProjectTaskCompletionService {
  constructor(
    private readonly graphs: ProjectExecutionGraphStore,
    private readonly artifacts: ProjectArtifactStore
  ) {}

  async completeTask(input: Readonly<{
    runId: string;
    projectId: string;
    taskId: string;
    attempt: number;
    outputs: ProjectTaskOutput[];
    completedAt: string;
    actionId?: string;
  }>) {
    const state = await this.graphs.read(input.runId, input.projectId);
    if (!state) throw new Error("Unknown project graph.");
    const definition = state.graph.tasks.find((task) => task.taskId === input.taskId);
    const runtime = state.tasks.find((task) => task.taskId === input.taskId);
    if (!definition || !runtime) throw new Error("Unknown project task.");
    if ((runtime.status !== "running" && runtime.status !== "verifying") ||
        runtime.attemptCount !== input.attempt) {
      throw new Error("Task completion must reference the currently running attempt.");
    }

    const contracts = new Map(definition.outputContracts.map((contract) => [contract.contractId, contract]));
    const outputs = new Map<string, ProjectTaskOutput>();
    for (const output of input.outputs) {
      if (outputs.has(output.contractId)) {
        throw new Error("Task completion contains duplicate output contracts.");
      }
      if (!contracts.has(output.contractId)) {
        throw new Error("Task completion contains an undeclared output contract.");
      }
      const bytes = await this.artifacts.read({
        runId: input.runId,
        projectId: input.projectId,
        taskId: input.taskId,
        attempt: input.attempt,
        contractId: output.contractId
      }, output.artifactRef);
      const actualDigest = createHash("sha256").update(bytes).digest("hex");
      if (!/^[a-f0-9]{64}$/i.test(output.sha256) || actualDigest !== output.sha256.toLowerCase()) {
        throw new Error(`Task output ${output.contractId} failed completion-time digest validation.`);
      }
      outputs.set(output.contractId, output);
    }

    for (const contract of definition.outputContracts) {
      if (contract.required && !outputs.has(contract.contractId)) {
        throw new Error(`Task completion is missing required output contract ${contract.contractId}.`);
      }
    }

    const requiredCriteria = state.graph.acceptanceCriteria.filter((criterion) =>
      criterion.ownerKind === "task" && criterion.ownerId === input.taskId && criterion.required
    );
    for (const criterion of requiredCriteria) {
      const attestations = state.verifications.filter((item) =>
        item.ownerKind === "task" && item.ownerId === input.taskId &&
        item.criterionId === criterion.criterionId && item.attempt === input.attempt &&
        item.trusted && item.result === "passed"
      );
      if (attestations.length === 0 || attestations.some((attestation) => {
        if (!attestation.outputContractId) return true;
        const output = outputs.get(attestation.outputContractId);
        return !output || output.artifactRef !== attestation.evidenceRef ||
          output.sha256.toLowerCase() !== attestation.evidenceSha256.toLowerCase();
      })) {
        throw new Error(`Task cannot close: required criterion ${criterion.criterionId} lacks matching trusted evidence for this attempt.`);
      }
    }

    return this.graphs.completeTask({
      runId: input.runId,
      projectId: input.projectId,
      taskId: input.taskId,
      attempt: input.attempt,
      outputs: [...outputs.values()],
      completedAt: input.completedAt,
      actionId: input.actionId
    });
  }
}
