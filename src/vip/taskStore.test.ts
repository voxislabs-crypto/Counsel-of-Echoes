import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { VipTaskStore, VipTaskStoreError } from "./taskStore.js";
import type { VipShadowReviewResult } from "./contracts.js";

const taskPayload = (taskId = "vip-task-store-001", overrides = {}) => ({
  taskId,
  kind: "shadow_review",
  objective: "Review evidence provenance and identity consistency.",
  evidence: {
    packetId: "packet-store-001",
    packetType: "cognitive_context_packet",
    schemaVersion: "0.1.0",
    scopeRef: "scope-store-001",
    reference: "voxis:evidence:store-001"
  },
  reviewDimensions: ["provenance_integrity", "identity_consistency"],
  seatAssignments: {},
  budgets: { maxContextChars: 8000, maxOutputChars: 4000, deadlineMs: 120000 },
  outputContract: "vip.shadow_review.result/1.0",
  ...overrides
});

const scope = {
  resourceType: "cognitive_context_packet",
  resourceRef: "scope-store-001",
  purpose: "shadow_review",
  readOnly: true
};

function makeMessage(nowMs: number, task = taskPayload(), overrides: Record<string, unknown> = {}) {
  const createdAt = new Date(nowMs).toISOString();
  return {
    protocol: "vip",
    version: "1.0",
    messageId: "message-store-001",
    correlationId: "correlation-store-001",
    idempotencyKey: "idem-store-001",
    createdAt,
    expiresAt: new Date(nowMs + 300000).toISOString(),
    sender: "voxis",
    recipient: "coe",
    operation: "task.submit",
    mode: "shadow_review",
    scope,
    payload: task,
    ...overrides
  };
}

const completedResult = (taskId: string, correlationId: string) => ({
  contract: "vip.shadow_review.result/1.0",
  taskId,
  correlationId,
  status: "completed",
  findings: [],
  contradictions: [],
  seatOutputs: [
    { seatId: "gpt", summary: "Coverage reviewed.", findingIds: [], limitations: [] },
    { seatId: "claude", summary: "Provenance reviewed.", findingIds: [], limitations: [] },
    { seatId: "grok", summary: "Failure paths reviewed.", findingIds: [], limitations: [] }
  ],
  disagreements: [],
  recommendations: [],
  degradedComponents: [],
  limitations: [],
  startedAt: "2026-12-17T07:01:00.000Z",
  completedAt: "2026-12-17T07:02:00.000Z",
  authority: { classification: "advisory_only", voting: false, mayMutateVoxis: false, mayInvokeForge: false }
});

type StoreHarness = {
  store: VipTaskStore;
  baseDir: string;
  now: () => number;
  advance: (ms: number) => void;
  newStore: () => Promise<VipTaskStore>;
};

async function withStore(
  run: (harness: StoreHarness) => Promise<void>,
  options: { maxTasks?: number } = {}
) {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), "vip-task-store-"));
  let nowMs = Date.parse("2026-12-17T07:00:00.000Z");
  let id = 0;
  const store = new VipTaskStore({
    baseDir,
    clock: () => new Date(nowMs),
    idFactory: () => `test-event-${++id}`,
    ...options
  });
  await store.initialize();
  try {
    await run({
      store,
      baseDir,
      now: () => nowMs,
      advance: (ms) => { nowMs += ms; },
      newStore: async () => {
        const next = new VipTaskStore({
          baseDir,
          clock: () => new Date(nowMs),
          idFactory: () => `recovered-event-${++id}`,
          ...options
        });
        await next.initialize();
        return next;
      }
    });
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
}

test("persists task submission and makes idempotent retries safe across restart", async () => {
  await withStore(async ({ store, now, newStore }) => {
    const message = makeMessage(now());
    const first = await store.submit(message);
    assert.equal(first.duplicate, false);
    assert.equal(first.record.status, "queued");
    assert.equal(first.record.events[0].eventType, "task.accepted");

    const retry = await store.submit(message);
    assert.equal(retry.duplicate, true);
    assert.equal(retry.record.taskId, first.record.taskId);

    const recovered = await newStore();
    const afterRestart = await recovered.submit(message);
    assert.equal(afterRestart.duplicate, true);
    assert.equal(afterRestart.record.taskId, first.record.taskId);
  });
});

test("marks an interrupted running task failed on restart without replaying it", async () => {
  await withStore(async ({ store, now, newStore }) => {
    await store.submit(makeMessage(now()));
    await store.markStarted("vip-task-store-001");
    const recovered = await newStore();
    const record = await recovered.get("vip-task-store-001");
    assert.equal(record?.status, "failed");
    assert.equal(record?.error?.code, "VIP_UPSTREAM_UNAVAILABLE");
    assert.equal(record?.error?.retryable, true);
    assert.equal(record?.events.at(-1)?.eventType, "task.failed");
    assert.match(record?.error?.message || "", /automatic replay is disabled/);
  });
});

test("rejects same idempotency key with a different canonical request digest", async () => {
  await withStore(async ({ store, now }) => {
    await store.submit(makeMessage(now()));
    const changed = taskPayload("vip-task-store-002", { objective: "Review a different evidence question." });
    await assert.rejects(
      store.submit(makeMessage(now(), changed)),
      (error) => error instanceof VipTaskStoreError && error.code === "VIP_IDEMPOTENCY_CONFLICT"
    );
  });
});

test("serializes concurrent duplicate submissions into one durable task", async () => {
  await withStore(async ({ store, now }) => {
    const message = makeMessage(now());
    const [left, right] = await Promise.all([store.submit(message), store.submit(message)]);
    assert.equal([left, right].filter((item) => !item.duplicate).length, 1);
    assert.equal(left.record.taskId, right.record.taskId);
    assert.equal((await store.get("vip-task-store-001"))?.events.length, 1);
  });
});

test("enforces lifecycle transitions, monotonic event sequence, and task snapshots", async () => {
  await withStore(async ({ store, now }) => {
    await store.submit(makeMessage(now()));
    await store.markStarted("vip-task-store-001");
    await store.reportProgress("vip-task-store-001", 0.5, "Three-seat review in progress.");
    const result = completedResult("vip-task-store-001", "correlation-store-001");
    const completed = await store.complete("vip-task-store-001", result);
    assert.equal(completed.status, "completed");
    const snapshot = await store.snapshotEvent("vip-task-store-001");
    assert.equal(snapshot?.eventType, "task.snapshot");
    assert.equal(snapshot?.snapshot?.status, "completed");
    assert.equal((snapshot?.snapshot?.result as VipShadowReviewResult | undefined)?.taskId, "vip-task-store-001");
    const events = await store.events("vip-task-store-001", 2);
    assert.deepEqual(events?.map((event) => event.sequence), [3, 4, 5]);
    await assert.rejects(store.markStarted("vip-task-store-001"));
  });
});

test("publishes only persisted lifecycle events and supports unsubscribe", async () => {
  await withStore(async ({ store, now }) => {
    const received: string[] = [];
    const unsubscribe = store.subscribe((event) => received.push(event.eventType));
    await store.submit(makeMessage(now()));
    await store.markStarted("vip-task-store-001");
    unsubscribe();
    await store.reportProgress("vip-task-store-001", 0.25, "Progress after unsubscribe.");
    assert.deepEqual(received, ["task.accepted", "task.started"]);
  });
});

test("handles queued cancellation immediately and running cancellation asynchronously", async () => {
  await withStore(async ({ store, now }) => {
    await store.submit(makeMessage(now()));
    const queued = await store.requestCancel("vip-task-store-001", "Owner cancelled before start.");
    assert.equal(queued.status, "cancelled");
    assert.equal(queued.events.at(-1)?.eventType, "task.cancelled");

    const runningTask = taskPayload("vip-task-store-002");
    const runningScope = { ...scope, resourceRef: "scope-store-001" };
    await store.submit(makeMessage(now(), runningTask, {
      messageId: "message-store-002",
      correlationId: "correlation-store-002",
      idempotencyKey: "idem-store-002",
      scope: runningScope
    }));
    await store.markStarted("vip-task-store-002");
    const requested = await store.requestCancel("vip-task-store-002", "Owner requested cancellation.");
    assert.equal(requested.status, "running");
    assert.equal(requested.events.at(-1)?.eventType, "task.cancel_requested");
    const cancelled = await store.markCancelled("vip-task-store-002");
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.events.at(-1)?.eventType, "task.cancelled");
  });
});

test("expires active tasks and persists the terminal failure", async () => {
  await withStore(async ({ store, now, advance }) => {
    const shortTask = taskPayload("vip-task-store-003", {
      budgets: { maxContextChars: 8000, maxOutputChars: 4000, deadlineMs: 1000 }
    });
    await store.submit(makeMessage(now(), shortTask, {
      messageId: "message-store-003",
      correlationId: "correlation-store-003",
      idempotencyKey: "idem-store-003"
    }));
    advance(1001);
    await assert.rejects(
      store.markStarted("vip-task-store-003"),
      (error) => error instanceof VipTaskStoreError && error.code === "VIP_TASK_EXPIRED"
    );
    const record = await store.get("vip-task-store-003");
    assert.equal(record?.status, "failed");
    assert.equal(record?.error?.code, "VIP_TASK_EXPIRED");
    assert.equal(record?.events.at(-1)?.eventType, "task.failed");
  });
});

test("expires idempotency records after the 24-hour retention window", async () => {
  await withStore(async ({ store, now, advance }) => {
    const message = makeMessage(now());
    await store.submit(message);
    advance(24 * 60 * 60 * 1000 + 1);
    const replacement = await store.submit(makeMessage(now()));
    assert.equal(replacement.duplicate, false);
  });
});

test("enforces the bounded task registry", async () => {
  await withStore(async ({ store, now }) => {
    await store.submit(makeMessage(now()));
    await assert.rejects(
      store.submit(makeMessage(now(), taskPayload("vip-task-store-009"), {
        messageId: "message-store-009",
        correlationId: "correlation-store-009",
        idempotencyKey: "idem-store-009"
      })),
      (error) => error instanceof VipTaskStoreError && error.code === "VIP_RATE_LIMITED"
    );
  }, { maxTasks: 1 });
});
