import {
  buildVipCouncilRunRequest,
  type VipResolvedEvidence
} from "./consumer.js";
import {
  vipErrorCodes,
  type VipShadowReviewResult
} from "./contracts.js";
import {
  VipTaskStore,
  VipTaskStoreError,
  type VipTaskRecord
} from "./taskStore.js";
import type { RunRecord, RunRequest } from "../core/schemas.js";

type CouncilPort = {
  startRun(input: RunRequest): Promise<{ runId: string }>;
  cancelRun(runId: string): boolean;
};

type RunStorePort = {
  getRun(runId: string): RunRecord | undefined;
};

type WorkerOptions = {
  taskStore: VipTaskStore;
  council: CouncilPort;
  runStore: RunStorePort;
  resolveEvidence: (task: VipTaskRecord["task"], scope: VipTaskRecord["scope"]) => Promise<VipResolvedEvidence>;
  pollIntervalMs?: number;
  maxConcurrentTasks?: number;
  clock?: () => Date;
};

const terminalRunStatuses = new Set(["completed", "failed"]);

function dimensionForClaim(statement: string, allowed: VipTaskRecord["task"]["reviewDimensions"]): VipTaskRecord["task"]["reviewDimensions"][number] | undefined {
  const text = statement.toLowerCase();
  const candidates: Array<[VipTaskRecord["task"]["reviewDimensions"][number], RegExp]> = [
    ["provenance_integrity", /provenance|source|origin|lineage/],
    ["identity_consistency", /identity|persona|profile|authored/],
    ["contradiction_visibility", /contradiction|disagree|conflict|inconsistent/],
    ["degradation_accounting", /degrad|failure|adapter|error|unavailable/],
    ["evidence_completeness", /evidence|missing|coverage|complete|omitted/],
    ["shadow_boundary", /shadow|boundary|mutation|prompt|write access/]
  ];
  return candidates.find(([dimension, pattern]) => allowed.includes(dimension) && pattern.test(text))?.[0];
}

function completedResult(record: VipTaskRecord, run: RunRecord): VipShadowReviewResult {
  if (!run.synthesis) throw new VipTaskStoreError("VIP_UPSTREAM_UNAVAILABLE", "Council run completed without a synthesis.");
  const mappedClaims = run.synthesis.supportingClaims.flatMap((claim, index) => {
    const dimension = dimensionForClaim(claim.statement, record.task.reviewDimensions);
    if (!dimension) return [];
    return [{
      findingId: "vip-finding-" + (index + 1),
      dimension,
      statement: claim.statement.slice(0, 2000),
      evidenceRefs: [],
      confidence: claim.confidence,
      sourceAgents: claim.sourceAgents
    }];
  });
  const findings = mappedClaims.map(({ sourceAgents: _sourceAgents, ...finding }) => finding);
  const unmappedClaimCount = run.synthesis.supportingClaims.length - mappedClaims.length;
  const findingSources = new Map(mappedClaims.map((claim) => [
    claim.findingId,
    new Set(claim.sourceAgents)
  ]));
  const seats = ["gpt", "claude", "grok"] as const;
  const proposals = new Map(run.proposals.map((proposal) => [proposal.agentId, proposal]));
  const seatOutputs = seats.map((seatId) => {
    const proposal = proposals.get(seatId);
    if (!proposal) throw new VipTaskStoreError("VIP_UPSTREAM_UNAVAILABLE", "Council run is missing a required deliberative seat output: " + seatId);
    return {
      seatId,
      summary: proposal.summary.slice(0, 3000),
      findingIds: findings.filter((finding) => findingSources.get(finding.findingId)?.has(seatId)).map((finding) => finding.findingId),
      limitations: proposal.risks.slice(0, 10).map((item) => item.slice(0, 500))
    };
  });
  const startedAt = run.events.find((event) => event.type === "run.started")?.ts ?? run.createdAt;
  const completedAt = run.events.find((event) => event.type === "run.completed")?.ts ?? run.updatedAt;
  return {
    contract: "vip.shadow_review.result/1.0",
    taskId: record.taskId,
    correlationId: record.correlationId,
    status: unmappedClaimCount > 0 ? "partial" : "completed",
    findings,
    // CoE synthesis does not provide paired packet-evidence references; never invent contradiction links.
    contradictions: [],
    seatOutputs,
    disagreements: run.synthesis.disagreements.slice(0, 30).map((item) => item.slice(0, 1500)),
    recommendations: run.synthesis.nextActions.slice(0, 30).map((item) => item.slice(0, 1500)),
    degradedComponents: [],
    limitations: [
      ...run.synthesis.uncertainties.slice(0, 28).map((item) => item.slice(0, 500)),
      ...(unmappedClaimCount > 0 ? [unmappedClaimCount + " synthesis claim(s) could not be mapped to a requested review dimension and were omitted; result is partial."] : []),
      "Paired packet-evidence references are not emitted by the current CoE synthesis contract; contradiction records were not inferred."
    ].slice(0, 30),
    startedAt,
    completedAt,
    authority: {
      classification: "advisory_only",
      voting: false,
      mayMutateVoxis: false,
      mayInvokeForge: false
    }
  };
}

/**
 * Explicitly invoked worker for VIP Shadow Review tasks.
 * It is not scheduled or constructed by the application bootstrap.
 */
export class VipShadowReviewWorker {
  private readonly active = new Set<string>();
  private readonly runIds = new Map<string, string>();
  private readonly cancellationRequested = new Set<string>();
  private readonly unsubscribe: () => void;
  private readonly pollIntervalMs: number;
  private readonly maxConcurrentTasks: number;
  private readonly clock: () => Date;

  constructor(private readonly options: WorkerOptions) {
    this.pollIntervalMs = options.pollIntervalMs ?? 100;
    this.maxConcurrentTasks = options.maxConcurrentTasks ?? 1;
    this.clock = options.clock ?? (() => new Date());
    if (!Number.isInteger(this.pollIntervalMs) || this.pollIntervalMs < 10 || this.pollIntervalMs > 2000) {
      throw new TypeError("VIP worker poll interval must be between 10 and 2000 ms.");
    }
    if (!Number.isInteger(this.maxConcurrentTasks) || this.maxConcurrentTasks < 1 || this.maxConcurrentTasks > 10) {
      throw new TypeError("VIP worker concurrency must be between 1 and 10.");
    }
    this.unsubscribe = options.taskStore.subscribe((event) => {
      if (event.eventType !== "task.cancel_requested") return;
      this.cancellationRequested.add(event.taskId);
      const runId = this.runIds.get(event.taskId);
      if (runId) this.options.council.cancelRun(runId);
    });
  }

  dispose(): void {
    this.unsubscribe();
  }

  async run(taskId: string): Promise<VipTaskRecord> {
    if (this.active.has(taskId)) {
      throw new VipTaskStoreError("VIP_RATE_LIMITED", "This VIP task is already being processed.");
    }
    if (this.active.size >= this.maxConcurrentTasks) {
      throw new VipTaskStoreError("VIP_RATE_LIMITED", "VIP worker concurrency limit reached.");
    }
    this.active.add(taskId);
    try {
      let record = await this.options.taskStore.get(taskId);
      if (!record) throw new VipTaskStoreError("VIP_TASK_NOT_FOUND", "Task was not found.");
      if (record.status !== "queued") return record;

      record = await this.options.taskStore.markStarted(taskId);
      await this.options.taskStore.reportProgress(taskId, 0.05, "Resolving authorized read-only evidence.");
      const evidence = await this.options.resolveEvidence(record.task, record.scope);
      if (this.cancellationRequested.has(taskId)) {
        return await this.options.taskStore.markCancelled(taskId, "Cancelled before council execution.");
      }
      record = await this.options.taskStore.get(taskId) ?? record;
      const request = buildVipCouncilRunRequest({
        task: record.task,
        scope: record.scope,
        evidence
      });
      await this.options.taskStore.reportProgress(taskId, 0.2, "Evidence validated; starting the existing three-seat council.");
      const started = await this.options.council.startRun(request);
      this.runIds.set(taskId, started.runId);
      if (this.cancellationRequested.has(taskId)) this.options.council.cancelRun(started.runId);

      const run = await this.waitForRun(taskId, started.runId, Date.parse(record.expiresAt));
      if (this.cancellationRequested.has(taskId) || run.error === "Run cancelled.") {
        return await this.options.taskStore.markCancelled(taskId, "Council execution acknowledged cancellation.");
      }
      if (run.status !== "completed") {
        await this.options.taskStore.fail(taskId, {
          code: "VIP_UPSTREAM_UNAVAILABLE",
          message: (run.error || "Council run failed.").slice(0, 500),
          retryable: true
        });
        return (await this.options.taskStore.get(taskId))!;
      }
      await this.options.taskStore.reportProgress(taskId, 0.95, "Council completed; validating advisory-only result.");
      const result = completedResult(record, run);
      await this.options.taskStore.complete(taskId, result);
      return (await this.options.taskStore.get(taskId))!;
    } catch (error) {
      const latest = await this.options.taskStore.get(taskId);
      if (!latest) throw error;
      if (latest.status === "cancelled") return latest;
      if (latest?.status === "failed") return latest;
      if (this.cancellationRequested.has(taskId)) {
        try { return await this.options.taskStore.markCancelled(taskId, "Cancellation acknowledged."); }
        catch { return (await this.options.taskStore.get(taskId)) ?? latest!; }
      }
      const rawCode = error instanceof VipTaskStoreError ? error.code : "VIP_UPSTREAM_UNAVAILABLE";
      const code = vipErrorCodes.includes(rawCode as (typeof vipErrorCodes)[number])
        ? rawCode as (typeof vipErrorCodes)[number] : "VIP_UPSTREAM_UNAVAILABLE";
      try {
        await this.options.taskStore.fail(taskId, {
          code,
          message: (error instanceof Error ? error.message : "VIP worker failed.").slice(0, 500),
          retryable: code === "VIP_UPSTREAM_UNAVAILABLE"
        });
      } catch {
        // The task may have expired or been cancelled while the worker was unwinding.
      }
      return (await this.options.taskStore.get(taskId)) ?? latest!;
    } finally {
      this.active.delete(taskId);
      this.runIds.delete(taskId);
      this.cancellationRequested.delete(taskId);
    }
  }

  private async waitForRun(taskId: string, runId: string, deadlineMs: number): Promise<RunRecord> {
    while (true) {
      const run = this.options.runStore.getRun(runId);
      if (!run) throw new VipTaskStoreError("VIP_UPSTREAM_UNAVAILABLE", "Council run disappeared before completion.");
      if (terminalRunStatuses.has(run.status)) return run;
      if (this.cancellationRequested.has(taskId)) this.options.council.cancelRun(runId);
      if (this.clock().getTime() >= deadlineMs) {
        this.options.council.cancelRun(runId);
        await this.options.taskStore.get(taskId);
        throw new VipTaskStoreError("VIP_TASK_EXPIRED", "VIP task deadline elapsed during council execution.");
      }
      await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
    }
  }
}
