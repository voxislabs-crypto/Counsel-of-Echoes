import type { CollaborationAppendReceipt, CollaborationBlackboard } from "./collaborationFabricContracts.js";
import {
  evaluateProjectAutonomy,
  projectAutonomyDecisionSchema,
  type ProjectAutonomyAction,
  type ProjectAutonomyDecision,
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

  async findRecordedDecision(input: {
    runId: string;
    projectId: string;
    scopeId: string;
    actionId: string;
    policyId: string;
    policyVersion: number;
  }): Promise<ProjectAutonomyDecision | null> {
    let afterSeq = -1;
    while (true) {
      const page = await this.blackboard.readEvents({ runId: input.runId, afterSeq, limit: 500 });
      for (const event of page.events) {
        if (event.type !== "collaboration.project.autonomy.decision.recorded") continue;
        const decision = projectAutonomyDecisionSchema.safeParse(event.payload.decision);
        if (!decision.success) continue;
        if (event.payload.projectId !== input.projectId || event.payload.scopeId !== input.scopeId ||
            decision.data.actionId !== input.actionId || decision.data.policyId !== input.policyId ||
            decision.data.policyVersion !== input.policyVersion) continue;
        return decision.data;
      }
      if (!page.hasMore) return null;
      if (page.nextSeq === null || page.nextSeq <= afterSeq) {
        throw new Error("Autonomy ledger replay returned a non-advancing event cursor.");
      }
      afterSeq = page.nextSeq;
    }
  }
}
