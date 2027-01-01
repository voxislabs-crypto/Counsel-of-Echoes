import type { ProjectCouncilWorker, ProjectCouncilWorkerResult } from "./projectCouncilWorker.js";
import type { ProjectExecutionScheduler, ProjectSchedulerRecoveryResult } from "./projectExecutionScheduler.js";

/**
 * Bounded in-process dispatcher for already-authorized Council task leases.
 * Scheduler owns claiming and authorization; the worker owns execution fences.
 * Dispatch is deliberately sequential here: scheduler resource admission and
 * task budgets remain authoritative, and this coordinator never invokes Forge.
 */
export class ProjectCouncilDispatcher {
  constructor(
    private readonly scheduler: ProjectExecutionScheduler,
    private readonly worker: ProjectCouncilWorker
  ) {}

  async dispatch(input: {
    runId: string;
    projectId: string;
    workerId: string;
    now: string;
    leaseDurationMs: number;
  }): Promise<{
    recovery: ProjectSchedulerRecoveryResult;
    results: ProjectCouncilWorkerResult[];
    failures: Array<{ taskId: string; dispatchId: string; reason: string }>;
  }> {
    const recovery = await this.scheduler.recoverAndClaim(input);
    const results: ProjectCouncilWorkerResult[] = [];
    const failures: Array<{ taskId: string; dispatchId: string; reason: string }> = [];

    for (const candidate of recovery.dispatchCandidates) {
      try {
        results.push(await this.worker.execute(candidate));
      } catch (error) {
        failures.push({
          taskId: candidate.taskId,
          dispatchId: candidate.dispatchId,
          reason: error instanceof Error ? error.message.slice(0, 2000) : "Council worker failed."
        });
      }
    }

    return { recovery, results, failures };
  }
}
