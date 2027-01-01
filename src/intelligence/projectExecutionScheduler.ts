import { createHash } from "node:crypto";
import {
  getProjectScheduleSnapshot,
  ProjectExecutionGraphStore,
  type ProjectExecutionState
} from "./projectExecutionGraph.js";
import { ProjectAutonomyLedger } from "./projectAutonomyLedger.js";
import type { ProjectAutonomyPolicy } from "./projectAutonomyPolicy.js";

export type ProjectTaskDispatchCandidate = {
  projectId: string;
  runId: string;
  taskId: string;
  phaseId: string;
  workerId: string;
  attempt: number;
  leaseExpiresAt: string;
  dispatchId: string;
};

export type ProjectSchedulerRecoveryResult = {
  projectId: string;
  runId: string;
  evaluatedAt: string;
  recoveredExpiredTaskIds: string[];
  exhaustedExpiredTaskIds: string[];
  dispatchCandidates: ProjectTaskDispatchCandidate[];
  authorizationRequiredTaskIds: string[];
  reviewRequiredTaskIds: string[];
};

/**
 * Reconciles durable task leases and produces stable dispatch identities.
 *
 * A council task is claimed only after a matching policy decision has been
 * durably appended to RunStore. Replayed running leases are dispatchable only
 * when that exact task attempt still has a matching auto-approved ledger entry.
 * This coordinator does not invoke Forge or any execution adapter.
 */
export class ProjectExecutionScheduler {
  constructor(
    private readonly graphStore: ProjectExecutionGraphStore,
    private readonly autonomyLedger: ProjectAutonomyLedger,
    private readonly autonomyPolicy: ProjectAutonomyPolicy
  ) {}

  async recoverAndClaim(input: {
    runId: string;
    projectId: string;
    workerId: string;
    now: string;
    leaseDurationMs: number;
  }): Promise<ProjectSchedulerRecoveryResult> {
    if (!input.workerId.trim() || input.workerId.trim().length > 120) {
      throw new Error("Scheduler worker ID must contain between 1 and 120 characters.");
    }
    if (!Number.isFinite(Date.parse(input.now))) {
      throw new Error("Scheduler recovery time must be a valid timestamp.");
    }
    if (!Number.isInteger(input.leaseDurationMs) || input.leaseDurationMs < 1000 || input.leaseDurationMs > 86_400_000) {
      throw new Error("Scheduler lease duration must be between one second and 24 hours.");
    }

    const recoveredExpiredTaskIds: string[] = [];
    const exhaustedExpiredTaskIds: string[] = [];
    const authorizationRequiredTaskIds = new Set<string>();
    const reviewRequiredTaskIds = new Set<string>();
    let state = await this.requireState(input.runId, input.projectId);
    const snapshot = getProjectScheduleSnapshot(state, input.now);

    for (const expired of snapshot.expiredLeases) {
      try {
        if (expired.retryBudgetAvailable) {
          await this.graphStore.reclaimExpiredTask({
            runId: input.runId,
            projectId: input.projectId,
            taskId: expired.taskId,
            now: input.now,
            actionId: stableActionId("reclaim", input.projectId, expired.taskId, String(expired.attempt), expired.leaseExpiresAt)
          });
          recoveredExpiredTaskIds.push(expired.taskId);
        } else {
          await this.graphStore.failTask({
            runId: input.runId,
            projectId: input.projectId,
            taskId: expired.taskId,
            attempt: expired.attempt,
            reason: "Worker lease expired after the approved attempt budget was exhausted.",
            failedAt: input.now,
            actionId: stableActionId("expire-fail", input.projectId, expired.taskId, String(expired.attempt), expired.leaseExpiresAt)
          });
          exhaustedExpiredTaskIds.push(expired.taskId);
        }
      } catch (error) {
        const fresh = await this.requireState(input.runId, input.projectId);
        const current = fresh.tasks.find((task) => task.taskId === expired.taskId);
        const stillExpired = current &&
          (current.status === "running" || current.status === "verifying") &&
          current.leaseExpiresAt !== null &&
          current.leaseExpiresAt <= input.now;
        if (stillExpired) throw error;
      }
    }

    state = await this.requireState(input.runId, input.projectId);
    if (state.status === "running") {
      const ready = getProjectScheduleSnapshot(state, input.now).readyTasks;
      for (const candidate of ready) {
        // Only Council work may be claimed implicitly. Other targets remain
        // outside this scheduler's authority, regardless of policy outcome.
        if (candidate.executionTarget !== "council") {
          authorizationRequiredTaskIds.add(candidate.taskId);
          continue;
        }
        const requiredCriteria = state.graph.acceptanceCriteria.filter((criterion) =>
          criterion.ownerKind === "task" && criterion.ownerId === candidate.taskId && criterion.required
        );
        if (requiredCriteria.some((criterion) => criterion.verificationMethod === "human_review" || criterion.verificationMethod === "manual_check")) {
          reviewRequiredTaskIds.add(candidate.taskId);
          continue;
        }
        const runtime = state.tasks.find((task) => task.taskId === candidate.taskId);
        if (!runtime || runtime.status !== "pending") continue;
        const attempt = runtime.attemptCount + 1;
        const actionId = taskAuthorizationActionId(input.projectId, candidate.taskId, attempt);
        const recorded = await this.autonomyLedger.evaluateAndRecord({
          runId: input.runId,
          projectId: input.projectId,
          scopeId: state.scopeId,
          policy: this.autonomyPolicy,
          action: {
            actionId,
            category: candidate.category,
            withinApprovedScope: true,
            withinApprovedBudget: true,
            reversible: true,
            changesPermissions: false,
            expandsScope: false,
            destructive: false,
            hasExternalSideEffect: false,
            handlesSensitiveData: false,
            changesArchitecture: false,
            uncertaintyOutsidePolicy: false,
            phaseBoundary: false
          },
          decidedAt: input.now
        });
        if (recorded.receipt.event.type !== "collaboration.project.autonomy.decision.recorded" ||
            recorded.decision.actionId !== actionId || recorded.decision.outcome !== "auto_approved") {
          authorizationRequiredTaskIds.add(candidate.taskId);
          continue;
        }

        try {
          state = await this.graphStore.startTask({
            runId: input.runId,
            projectId: input.projectId,
            taskId: candidate.taskId,
            workerId: input.workerId.trim(),
            startedAt: input.now,
            leaseDurationMs: Math.min(input.leaseDurationMs,
              state.graph.tasks.find((task) => task.taskId === candidate.taskId)!.budgets.timeoutMs),
            actionId: stableActionId("claim", input.projectId, candidate.taskId, String(attempt))
          });
        } catch (error) {
          const fresh = await this.requireState(input.runId, input.projectId);
          const current = fresh.tasks.find((task) => task.taskId === candidate.taskId);
          if (!current || current.status !== "running" || current.attemptCount !== attempt) {
            const stillReady = getProjectScheduleSnapshot(fresh, input.now).readyTasks
              .some((task) => task.taskId === candidate.taskId);
            if (stillReady) throw error;
          }
          state = fresh;
        }
      }
    }

    state = await this.requireState(input.runId, input.projectId);
    const definitions = new Map(state.graph.tasks.map((task) => [task.taskId, task]));
    const dispatchCandidates: ProjectTaskDispatchCandidate[] = [];
    if (state.status === "running") {
      for (const runtime of state.tasks) {
        const definition = definitions.get(runtime.taskId);
        if (!definition || definition.executionTarget !== "council" ||
            (runtime.status !== "running" && runtime.status !== "verifying") ||
            !runtime.workerId || !runtime.leaseExpiresAt) continue;
        const requiredCriteria = state.graph.acceptanceCriteria.filter((criterion) =>
          criterion.ownerKind === "task" && criterion.ownerId === runtime.taskId && criterion.required
        );
        if (requiredCriteria.some((criterion) => criterion.verificationMethod === "human_review" || criterion.verificationMethod === "manual_check")) {
          reviewRequiredTaskIds.add(runtime.taskId);
          continue;
        }
        if (!this.autonomyPolicy.enabled) {
          authorizationRequiredTaskIds.add(runtime.taskId);
          continue;
        }
        const actionId = taskAuthorizationActionId(state.projectId, runtime.taskId, runtime.attemptCount);
        const authorization = await this.autonomyLedger.findRecordedDecision({
          runId: input.runId,
          projectId: input.projectId,
          scopeId: state.scopeId,
          actionId,
          policyId: this.autonomyPolicy.policyId,
          policyVersion: this.autonomyPolicy.version
        });
        if (authorization?.outcome !== "auto_approved" || authorization.category !== definition.category) {
          authorizationRequiredTaskIds.add(runtime.taskId);
          continue;
        }
        dispatchCandidates.push({
          projectId: state.projectId,
          runId: state.runId,
          taskId: runtime.taskId,
          phaseId: definition.phaseId,
          workerId: runtime.workerId,
          attempt: runtime.attemptCount,
          leaseExpiresAt: runtime.leaseExpiresAt,
          dispatchId: stableDispatchId(state.projectId, runtime.taskId, runtime.attemptCount)
        });
      }
    }

    for (const task of state.status === "running" ? getProjectScheduleSnapshot(state, input.now).readyTasks : []) {
      if (task.executionTarget !== "council") authorizationRequiredTaskIds.add(task.taskId);
    }

    return {
      projectId: state.projectId,
      runId: state.runId,
      evaluatedAt: input.now,
      recoveredExpiredTaskIds,
      exhaustedExpiredTaskIds,
      dispatchCandidates,
      authorizationRequiredTaskIds: [...authorizationRequiredTaskIds].sort(),
      reviewRequiredTaskIds: [...reviewRequiredTaskIds].sort()
    };
  }

  private async requireState(runId: string, projectId: string): Promise<ProjectExecutionState> {
    const state = await this.graphStore.read(runId, projectId);
    if (!state) throw new Error(`Unknown project graph: ${projectId}.`);
    return state;
  }
}

function taskAuthorizationActionId(projectId: string, taskId: string, attempt: number): string {
  return stableActionId("task-authorization", projectId, taskId, String(attempt));
}

function stableActionId(...parts: string[]): string {
  return `scheduler_action_${createHash("sha256").update(parts.join("\\0")).digest("hex")}`;
}

function stableDispatchId(projectId: string, taskId: string, attempt: number): string {
  return `coe_dispatch_${createHash("sha256").update([projectId, taskId, String(attempt)].join("\\0")).digest("hex")}`;
}
