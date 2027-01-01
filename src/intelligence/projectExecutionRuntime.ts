import type { CollaborationBlackboard } from "./collaborationFabricContracts.js";
import type { CouncilProvider } from "../providers/types.js";
import { ProjectAutonomyLedger } from "./projectAutonomyLedger.js";
import { projectAutonomyPolicySchema, type ProjectAutonomyPolicy } from "./projectAutonomyPolicy.js";
import { ProjectExecutionGraphStore } from "./projectExecutionGraph.js";
import { ProjectExecutionScheduler } from "./projectExecutionScheduler.js";
import { ProjectWorkerReceiptStore } from "./projectWorkerReceipts.js";
import { ProjectArtifactStore } from "./projectArtifactStore.js";
import { ProjectTaskCompletionService } from "./projectTaskCompletionService.js";
import { ProjectVerificationService } from "./projectVerificationService.js";
import { ProjectCouncilCriterionVerifier } from "./projectCouncilCriterionVerifier.js";
import { ProjectExecutionEvidenceExecutor, type ProjectAutomatedTestProfile } from "./projectExecutionEvidenceExecutor.js";
import { ProjectCouncilWorker } from "./projectCouncilWorker.js";
import { ProjectCouncilDispatcher } from "./projectCouncilDispatcher.js";

/**
 * Host-owned baseline. It remains disabled until task-category classification
 * and the authenticated milestone-review boundary are wired into production.
 * No planner, graph, or worker input can replace this policy.
 */
export const DEFAULT_PROJECT_AUTONOMY_POLICY = projectAutonomyPolicySchema.parse({
  schemaVersion: 1,
  policyId: "coe_project_autonomy_default",
  version: 1,
  autoApproveCategories: ["investigation", "research", "testing", "verification", "documentation"],
  requireMilestoneReview: true,
  enabled: false
});

export type ProjectExecutionRuntimeOptions = Readonly<{
  providers: readonly Pick<CouncilProvider, "agentId" | "respond">[];
  artifactRoot: string;
  workerId?: string;
  /** Host-owned fixed profiles; never sourced from graph, worker, or browser input. */
  automatedTestProfiles?: readonly ProjectAutomatedTestProfile[];
  /** Test/host injection only; production composition omits this and remains fail-closed. */
  policy?: ProjectAutonomyPolicy;
}>;

export function createProjectExecutionRuntime(
  blackboard: CollaborationBlackboard,
  options?: ProjectExecutionRuntimeOptions
) {
  const autonomyLedger = new ProjectAutonomyLedger(blackboard);
  const policy = projectAutonomyPolicySchema.parse(options?.policy ?? DEFAULT_PROJECT_AUTONOMY_POLICY);
  const workerReceipts = new ProjectWorkerReceiptStore(blackboard);
  const artifacts = options ? new ProjectArtifactStore(options.artifactRoot) : undefined;
  const graphStore = new ProjectExecutionGraphStore(blackboard, artifacts);
  const scheduler = new ProjectExecutionScheduler(graphStore, autonomyLedger, policy);

  const completion = artifacts ? new ProjectTaskCompletionService(graphStore, artifacts) : undefined;
  const executionEvidence = options?.automatedTestProfiles
    ? new ProjectExecutionEvidenceExecutor(options.automatedTestProfiles)
    : undefined;
  const criterionVerifier = options
    ? new ProjectCouncilCriterionVerifier(options.providers, 60_000, executionEvidence)
    : undefined;
  const verifier = options && artifacts && criterionVerifier
    ? new ProjectVerificationService(graphStore, artifacts, criterionVerifier)
    : undefined;
  const workerId = options?.workerId ?? "coe-council-worker";
  const worker = options && artifacts && completion && verifier
    ? new ProjectCouncilWorker(graphStore, autonomyLedger, policy, artifacts, verifier, completion, {
        providers: options.providers,
        workerId,
        receipts: workerReceipts
      })
    : undefined;
  const dispatcher = worker ? new ProjectCouncilDispatcher(scheduler, worker) : undefined;

  return {
    graphStore, autonomyLedger, policy, scheduler, workerReceipts, workerId,
    ...(artifacts ? { artifacts } : {}),
    ...(completion ? { completion } : {}),
    ...(executionEvidence ? { executionEvidence } : {}),
    ...(verifier ? { verifier } : {}),
    ...(worker ? { worker } : {}),
    ...(dispatcher ? { dispatcher } : {})
  };
}

export type ProjectExecutionRuntime = ReturnType<typeof createProjectExecutionRuntime>;
