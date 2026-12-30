import { createHash } from "node:crypto";
import {
  getProjectScheduleSnapshot,
  ProjectExecutionGraphStore,
  type ProjectExecutionState
} from "./projectExecutionGraph.js";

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
};

/**
 * Reconciles durable task leases and produces stable dispatch identities.
 *
 * This coordinator deliberately does not invoke Forge or any execution adapter.
 * A downstream dispatcher must treat dispatchId as an idempotency key. Replaying
 * the same active lease after a process crash is intentional and safe only when
 * the receiving adapter deduplicates that key.
 */
export class ProjectExecutionScheduler {
  constructor(private readonly graphStore: ProjectExecutionGraphStore) {}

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
        // A competing scheduler may have won the same transition. Accept only
        // when a fresh replay proves that the observed lease is no longer active.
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
        // Council work is the only target this scheduler may claim implicitly.
        // Tool, human, and Forge work require a separate authorization path.
        if (candidate.executionTarget !== "council") continue;
        const runtime = state.tasks.find((task) => task.taskId === candidate.taskId);
        if (!runtime || runtime.status !== "pending") continue;
        const attempt = runtime.attemptCount + 1;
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
    const dispatchCandidates = state.status === "running"
      ? state.tasks.flatMap((runtime) => {
        const definition = definitions.get(runtime.taskId);
        if (!definition || definition.executionTarget !== "council" ||
            runtime.status !== "running" || !runtime.workerId || !runtime.leaseExpiresAt) return [];
        return [{
          projectId: state.projectId,
          runId: state.runId,
          taskId: runtime.taskId,
          phaseId: definition.phaseId,
          workerId: runtime.workerId,
          attempt: runtime.attemptCount,
          leaseExpiresAt: runtime.leaseExpiresAt,
          dispatchId: stableDispatchId(state.projectId, runtime.taskId, runtime.attemptCount)
        }];
      })
      : [];
    const authorizationRequiredTaskIds = state.status === "running"
      ? getProjectScheduleSnapshot(state, input.now).readyTasks
        .filter((task) => task.executionTarget !== "council")
        .map((task) => task.taskId)
      : [];

    return {
      projectId: state.projectId,
      runId: state.runId,
      evaluatedAt: input.now,
      recoveredExpiredTaskIds,
      exhaustedExpiredTaskIds,
      dispatchCandidates,
      authorizationRequiredTaskIds
    };
  }

  private async requireState(runId: string, projectId: string): Promise<ProjectExecutionState> {
    const state = await this.graphStore.read(runId, projectId);
    if (!state) throw new Error(`Unknown project graph: ${projectId}.`);
    return state;
  }
}

function stableActionId(...parts: string[]): string {
  return `scheduler_action_${createHash("sha256").update(parts.join("\\0")).digest("hex")}`;
}

function stableDispatchId(projectId: string, taskId: string, attempt: number): string {
  return `coe_dispatch_${createHash("sha256").update([projectId, taskId, String(attempt)].join("\\0")).digest("hex")}`;
}
