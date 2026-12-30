import type { CollaborationAppendReceipt, CollaborationBlackboard } from "./collaborationFabricContracts.js";
import {
  evaluateProjectAutonomy,
  type ProjectAutonomyAction,
  type ProjectAutonomyPolicy
} from "./projectAutonomyPolicy.js";

/**
 * Persists a policy decision in authoritative RunStore history.
 * The caller must await this receipt before allowing any action to proceed.
 * Policy is supplied by trusted host composition, never by planner/worker input.
 */
export class ProjectAutonomyLedger {
  constructor(private readonly blackboard: CollaborationBlackboard) {}

  async evaluateAndRecord(input: {
    runId: string;
    projectId: string;
    scopeId: string;
    policy: ProjectAutonomyPolicy;
    action: ProjectAutonomyAction;
    decidedAt: string;
    expectedLastSeq?: number;
  }): Promise<{
    decision: ReturnType<typeof evaluateProjectAutonomy>;
    receipt: CollaborationAppendReceipt;
  }> {
    const decision = evaluateProjectAutonomy({
      policy: input.policy,
      action: input.action,
      decidedAt: input.decidedAt
    });
    const receipt = await this.blackboard.append({
      runId: input.runId,
      expectedLastSeq: input.expectedLastSeq,
      idempotencyKey: [
        "project-autonomy",
        input.projectId,
        decision.policyId,
        decision.policyVersion,
        decision.actionId
      ].join(":"),
      event: {
        type: "collaboration.project.autonomy.decision.recorded",
        payload: {
          schemaVersion: 1,
          projectId: input.projectId,
          scopeId: input.scopeId,
          decision
        }
      }
    });
    return { decision, receipt };
  }
}
