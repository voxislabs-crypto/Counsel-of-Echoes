import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { VipTaskStore, VipTaskStoreError } from "./taskStore.js";
import { VipShadowReviewWorker } from "./worker.js";
import type { RunRecord } from "../core/schemas.js";

const scope = {
  resourceType: "cognitive_context_packet" as const,
  resourceRef: "voxis:scope:worker-001",
  purpose: "shadow_review" as const,
  readOnly: true as const
};
const task = {
  taskId: "vip-worker-task-001",
  kind: "shadow_review" as const,
  objective: "Review evidence provenance and identity consistency.",
  evidence: {
    packetId: "packet-worker-001",
    packetType: "cognitive_context_packet" as const,
    schemaVersion: "0.1.0",
    scopeRef: scope.resourceRef,
    reference: "voxis:evidence:worker-001"
  },
  reviewDimensions: ["provenance_integrity" as const, "identity_consistency" as const],
  seatAssignments: {},
  budgets: { maxContextChars: 8000, maxOutputChars: 4000, deadlineMs: 120000 },
  outputContract: "vip.shadow_review.result/1.0" as const
};

function submission() {
  const now = Date.now();
  return {
    protocol: "vip",
    version: "1.0",
    messageId: "worker-message-001",
    correlationId: "worker-correlation-001",
    idempotencyKey: "worker-idem-001",
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 300000).toISOString(),
    sender: "voxis",
    recipient: "coe",
    operation: "task.submit",
    mode: "shadow_review",
    scope,
    payload: task
  };
}

function completedRun(): RunRecord {
  const createdAt = new Date().toISOString();
  const startedAt = createdAt;
  const completedAt = new Date(Date.now() + 10).toISOString();
  const synthesis = {
    finalAnswer: "The synthetic evidence was reviewed.",
    supportingClaims: [{
      statement: "The evidence provenance source remains unvalidated.",
      sourceAgents: ["gpt", "claude"],
      supportCount: 2,
      challengeCount: 0,
      confidence: 0.82
    }],
    disagreements: ["One synthetic disagreement."],
    uncertainties: ["The evidence remains unvalidated by the L1 adapter."],
    confidenceBand: "medium",
    nextActions: ["Retain the provenance boundary."],
    resolutionTrace: [],
    deliberation: {
      agreementState: "disagreement",
      viewpoints: [
        { agentId: "gpt", perspective: "Strategic", primaryClaim: "Scope is bounded.", disposition: "accepted" },
        { agentId: "claude", perspective: "Analytical", primaryClaim: "Provenance remains unvalidated.", disposition: "monitor" }
      ],
      voteRequired: false,
      votes: [
        { agentId: "gpt", ballot: "accepted", reason: "Scope is bounded." },
        { agentId: "claude", ballot: "monitor", reason: "Validation remains pending." }
      ],
      winningDisposition: "monitor",
      consensusSummary: "Synthetic consensus."
    },
    decisionRationale: { summary: "Synthetic result.", keyFactors: ["Bounded scope.", "Provenance retained."] }
  };
  return {
    runId: "mock-run-001",
    request: {} as RunRecord["request"],
    status: "completed",
    createdAt,
    updatedAt: completedAt,
    events: [
      { eventId: "event-start", runId: "mock-run-001", seq: 0, ts: startedAt, type: "run.started", payload: {} },
      { eventId: "event-complete", runId: "mock-run-001", seq: 1, ts: completedAt, type: "run.completed", payload: {} }
    ],
    proposals: (["gpt", "claude", "grok"] as const).map((agentId) => ({
      agentId,
      model: "mock-model",
      stance: "reviewed",
      summary: agentId + " synthetic seat summary.",
      claims: [],
      assumptions: ["Synthetic assumption."],
      risks: ["Synthetic limitation."],
      confidence: 0.8
    })),
    critiques: [],
    synthesis
  } as unknown as RunRecord;
}

async function withTaskStore(run: (store: VipTaskStore) => Promise<void>) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vip-worker-test-"));
  const store = new VipTaskStore({ baseDir: directory });
  await store.initialize();
  try {
    await store.submit(submission());
    await run(store);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const resolvedEvidence = {
  packetId: task.evidence.packetId,
  scopeRef: task.evidence.scopeRef,
  reference: task.evidence.reference,
  schemaVersion: task.evidence.schemaVersion,
  content: "Synthetic read-only evidence.",
  receivedAt: new Date().toISOString()
};

test("worker maps a mock council completion into a bounded advisory-only VIP result", async () => {
  await withTaskStore(async (taskStore) => {
    let submittedRequest: unknown;
    const worker = new VipShadowReviewWorker({
      taskStore,
      resolveEvidence: async () => resolvedEvidence,
      council: {
        startRun: async (request) => {
          submittedRequest = request;
          return { runId: "mock-run-001" };
        },
        cancelRun: () => false
      },
      runStore: { getRun: () => completedRun() },
      pollIntervalMs: 10
    });
    try {
      const record = await worker.run(task.taskId);
      assert.equal(record.status, "completed");
      assert.equal(record.result?.authority.classification, "advisory_only");
      assert.equal(record.result?.authority.voting, false);
      assert.deepEqual(record.result?.seatOutputs.map((seat) => seat.seatId), ["gpt", "claude", "grok"]);
      assert.equal(record.result?.findings[0]?.dimension, "provenance_integrity");
      assert.deepEqual(record.result?.seatOutputs[0]?.findingIds, ["vip-finding-1"]);
      assert.deepEqual(record.result?.seatOutputs[2]?.findingIds, []);
      assert.ok(submittedRequest && JSON.stringify(submittedRequest).includes("Synthetic read-only evidence."));
      assert.equal((submittedRequest as { disableVoxisIntegration?: boolean }).disableVoxisIntegration, true);
    } finally {
      worker.dispose();
    }
  });
});

test("worker reserves a task before awaiting and rejects concurrent duplicate execution", async () => {
  await withTaskStore(async (taskStore) => {
    let releaseEvidence!: () => void;
    const evidenceGate = new Promise<void>((resolve) => { releaseEvidence = resolve; });
    let councilStarts = 0;
    const worker = new VipShadowReviewWorker({
      taskStore,
      resolveEvidence: async () => {
        await evidenceGate;
        return resolvedEvidence;
      },
      council: {
        startRun: async () => {
          councilStarts += 1;
          return { runId: "mock-concurrent-run-001" };
        },
        cancelRun: () => false
      },
      runStore: { getRun: () => completedRun() },
      pollIntervalMs: 10
    });
    try {
      const first = worker.run(task.taskId);
      await assert.rejects(
        worker.run(task.taskId),
        (error) => error instanceof VipTaskStoreError && error.code === "VIP_RATE_LIMITED"
      );
      releaseEvidence();
      const record = await first;
      assert.equal(record.status, "completed");
      assert.equal(councilStarts, 1);
    } finally {
      releaseEvidence();
      worker.dispose();
    }
  });
});

test("worker preserves not-found errors instead of converting them into undefined task results", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vip-worker-missing-"));
  const taskStore = new VipTaskStore({ baseDir: directory });
  await taskStore.initialize();
  const worker = new VipShadowReviewWorker({
    taskStore,
    resolveEvidence: async () => resolvedEvidence,
    council: { startRun: async () => ({ runId: "unused" }), cancelRun: () => false },
    runStore: { getRun: () => undefined }
  });
  try {
    await assert.rejects(
      worker.run("missing-task"),
      (error) => error instanceof VipTaskStoreError && error.code === "VIP_TASK_NOT_FOUND"
    );
  } finally {
    worker.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("worker marks results partial rather than silently assigning unmapped claims to the first dimension", async () => {
  await withTaskStore(async (taskStore) => {
    const run = completedRun();
    run.synthesis!.supportingClaims = [{
      statement: "The model's broad conclusion does not name a review dimension.",
      sourceAgents: ["gpt"],
      supportCount: 1,
      challengeCount: 0,
      confidence: 0.7
    }];
    const worker = new VipShadowReviewWorker({
      taskStore,
      resolveEvidence: async () => resolvedEvidence,
      council: {
        startRun: async () => ({ runId: "mock-unmapped-run-001" }),
        cancelRun: () => false
      },
      runStore: { getRun: () => run },
      pollIntervalMs: 10
    });
    try {
      const record = await worker.run(task.taskId);
      assert.equal(record.status, "partial");
      assert.equal(record.result?.status, "partial");
      assert.deepEqual(record.result?.findings, []);
      assert.ok(record.result?.limitations.some((item) => item.includes("could not be mapped")));
      assert.ok(record.result?.limitations.some((item) => item.includes("Paired packet-evidence references")));
    } finally {
      worker.dispose();
    }
  });
});

test("worker forwards running cancellation to the council and records a cancelled task", async () => {
  await withTaskStore(async (taskStore) => {
    let cancelCalls = 0;
    const worker = new VipShadowReviewWorker({
      taskStore,
      resolveEvidence: async () => resolvedEvidence,
      council: {
        startRun: async () => {
          await taskStore.requestCancel(task.taskId, "test cancellation");
          return { runId: "mock-cancel-run-001" };
        },
        cancelRun: () => { cancelCalls += 1; return true; }
      },
      runStore: {
        getRun: () => ({
          ...completedRun(),
          runId: "mock-cancel-run-001",
          status: "failed",
          error: "Run cancelled."
        })
      },
      pollIntervalMs: 10
    });
    try {
      const record = await worker.run(task.taskId);
      assert.equal(record.status, "cancelled");
      assert.ok(cancelCalls >= 1);
    } finally {
      worker.dispose();
    }
  });
});
