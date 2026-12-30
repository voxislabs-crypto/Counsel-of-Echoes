import type { CollaborationBlackboard } from "./collaborationFabricContracts.js";
import { ProjectAutonomyLedger } from "./projectAutonomyLedger.js";
import { projectAutonomyPolicySchema } from "./projectAutonomyPolicy.js";
import { ProjectExecutionGraphStore } from "./projectExecutionGraph.js";
import { ProjectExecutionScheduler } from "./projectExecutionScheduler.js";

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

export function createProjectExecutionRuntime(blackboard: CollaborationBlackboard) {
  const graphStore = new ProjectExecutionGraphStore(blackboard);
  const autonomyLedger = new ProjectAutonomyLedger(blackboard);
  const policy = projectAutonomyPolicySchema.parse(DEFAULT_PROJECT_AUTONOMY_POLICY);
  const scheduler = new ProjectExecutionScheduler(graphStore, autonomyLedger, policy);
  return { graphStore, autonomyLedger, policy, scheduler };
}

export type ProjectExecutionRuntime = ReturnType<typeof createProjectExecutionRuntime>;
