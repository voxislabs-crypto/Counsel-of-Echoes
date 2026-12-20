import assert from "node:assert/strict";
import express from "express";
import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { VipTaskStore } from "./taskStore.js";
import { createVipTransportRouter } from "./transport.js";

const secret = "vip-test-secret-that-is-at-least-32-bytes";
const scope = {
  resourceType: "cognitive_context_packet",
  resourceRef: "vip-transport-scope-001",
  purpose: "shadow_review",
  readOnly: true
};

function envelope(operation: "task.submit" | "task.cancel", payload: Record<string, unknown>, id: string) {
  const now = Date.now();
  return {
    protocol: "vip",
    version: "1.0",
    messageId: "message-" + id,
    correlationId: "correlation-" + id,
    ...(operation === "task.submit" ? { idempotencyKey: "idem-" + id } : {}),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 300000).toISOString(),
    sender: "voxis",
    recipient: "coe",
    operation,
    mode: "shadow_review",
    scope,
    payload
  };
}

function taskPayload(taskId = "vip-transport-task-001") {
  return {
    taskId,
    kind: "shadow_review",
    objective: "Review evidence provenance and identity consistency.",
    evidence: {
      packetId: "packet-transport-001",
      packetType: "cognitive_context_packet",
      schemaVersion: "0.1.0",
      scopeRef: scope.resourceRef,
      reference: "voxis:evidence:transport-001"
    },
    reviewDimensions: ["provenance_integrity", "identity_consistency"],
    seatAssignments: {},
    budgets: { maxContextChars: 8000, maxOutputChars: 4000, deadlineMs: 120000 },
    outputContract: "vip.shadow_review.result/1.0"
  };
}

async function withServer(run: (baseUrl: string, store: VipTaskStore) => Promise<void>, transportOptions: { maxSubmissionsPerMinute?: number; maxConcurrentStreams?: number } = {}) {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), "vip-transport-"));
  const store = new VipTaskStore({ baseDir });
  await store.initialize();
  const app = express();
  const router = createVipTransportRouter({ enabled: true, secret, store, heartbeatMs: 1000, ...transportOptions });
  assert.ok(router);
  app.use("/internal/vip/v1", router);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    await run("http://127.0.0.1:" + address.port + "/internal/vip/v1", store);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(baseDir, { recursive: true, force: true });
  }
}

const auth = { Authorization: "Bearer " + secret };

test("transport factory fails closed unless enabled with a dedicated 32-byte secret", () => {
  const store = new VipTaskStore({ baseDir: path.join(os.tmpdir(), "vip-disabled-unused") });
  assert.equal(createVipTransportRouter({ enabled: false, secret, store }), undefined);
  assert.equal(createVipTransportRouter({ enabled: true, secret: "short", store }), undefined);
  assert.equal(createVipTransportRouter({ enabled: true, store }), undefined);
});

test("transport authenticates loopback requests and supports submit, snapshot, and queued cancellation", async () => {
  await withServer(async (baseUrl) => {
    const denied = await fetch(baseUrl + "/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(envelope("task.submit", taskPayload(), "unauth"))
    });
    assert.equal(denied.status, 401);
    const deniedBody = await denied.json() as { protocol: string; error: { code: string } };
    assert.equal(deniedBody.protocol, "vip");
    assert.equal(deniedBody.error.code, "VIP_AUTHENTICATION_FAILED");

    const oversized = await fetch(baseUrl + "/tasks", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ payload: "x".repeat(70 * 1024) })
    });
    assert.equal(oversized.status, 413);
    const oversizedBody = await oversized.json() as { error: { code: string } };
    assert.equal(oversizedBody.error.code, "VIP_PAYLOAD_TOO_LARGE");

    const submitted = await fetch(baseUrl + "/tasks", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify(envelope("task.submit", taskPayload(), "submit"))
    });
    assert.equal(submitted.status, 202);
    const accepted = await submitted.json() as { operation: string; payload: { eventType: string } };
    assert.equal(accepted.operation, "event.stream");
    assert.equal(accepted.payload.eventType, "task.accepted");

    const snapshot = await fetch(baseUrl + "/tasks/vip-transport-task-001", { headers: auth });
    assert.equal(snapshot.status, 200);
    const snapshotBody = await snapshot.json() as { payload: { eventType: string; snapshot: { status: string } } };
    assert.equal(snapshotBody.payload.eventType, "task.snapshot");
    assert.equal(snapshotBody.payload.snapshot.status, "queued");

    const cancelled = await fetch(baseUrl + "/tasks/vip-transport-task-001/cancel", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify(envelope("task.cancel", { taskId: "vip-transport-task-001", reason: "test cancellation" }, "cancel"))
    });
    assert.equal(cancelled.status, 200);
    const cancelledBody = await cancelled.json() as { payload: { snapshot: { status: string } } };
    assert.equal(cancelledBody.payload.snapshot.status, "cancelled");
  });
});

test("transport enforces the configured per-principal submission rate", async () => {
  await withServer(async (baseUrl) => {
    const first = await fetch(baseUrl + "/tasks", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify(envelope("task.submit", taskPayload("vip-rate-task-001"), "rate-001"))
    });
    assert.equal(first.status, 202);
    const second = await fetch(baseUrl + "/tasks", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify(envelope("task.submit", taskPayload("vip-rate-task-002"), "rate-002"))
    });
    assert.equal(second.status, 429);
    const body = await second.json() as { error: { code: string } };
    assert.equal(body.error.code, "VIP_RATE_LIMITED");
  }, { maxSubmissionsPerMinute: 1 });
});

test("transport enforces the configured concurrent SSE stream limit", async () => {
  await withServer(async (baseUrl, store) => {
    await store.submit(envelope("task.submit", taskPayload(), "stream-limit"));
    const first = await fetch(baseUrl + "/tasks/vip-transport-task-001/events", { headers: auth });
    assert.equal(first.status, 200);
    const second = await fetch(baseUrl + "/tasks/vip-transport-task-001/events", { headers: auth });
    assert.equal(second.status, 429);
    const body = await second.json() as { error: { code: string } };
    assert.equal(body.error.code, "VIP_RATE_LIMITED");
    await first.body?.cancel();
  }, { maxConcurrentStreams: 1 });
});

test("SSE replays persisted events and streams a later terminal event exactly once", async () => {
  await withServer(async (baseUrl, store) => {
    await store.submit(envelope("task.submit", taskPayload(), "sse-submit"));
    const response = await fetch(baseUrl + "/tasks/vip-transport-task-001/events", { headers: auth });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") || "", /text\/event-stream/);
    const reader = response.body?.getReader();
    assert.ok(reader);
    await store.requestCancel("vip-transport-task-001", "SSE test completion");
    const chunks: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const next = await reader.read();
      if (next.done) break;
      chunks.push(new TextDecoder().decode(next.value));
      if (chunks.join("").includes("task.cancelled")) break;
    }
    const stream = chunks.join("");
    assert.match(stream, /task.accepted/);
    assert.match(stream, /task.cancelled/);
    assert.equal((stream.match(/event: task.cancelled/g) || []).length, 1);
    await reader.cancel();
  });
});
