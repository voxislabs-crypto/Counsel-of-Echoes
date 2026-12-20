import assert from "node:assert/strict";
import test from "node:test";
import { resolveVipEvidence, VipEvidenceClientError } from "./evidenceClient.js";
import type { VipScope, VipShadowReviewTask } from "./contracts.js";

const secret = "coe-vip-evidence-client-test-secret-32";
const scope: VipScope = {
  resourceType: "cognitive_context_packet",
  resourceRef: "voxis:scope:client-001",
  purpose: "shadow_review",
  readOnly: true
};
const task: VipShadowReviewTask = {
  taskId: "vip-client-task-001",
  kind: "shadow_review",
  objective: "Review evidence provenance and identity consistency.",
  evidence: {
    packetId: "packet-client-001",
    packetType: "cognitive_context_packet",
    schemaVersion: "0.1.0",
    scopeRef: scope.resourceRef,
    reference: "voxis:evidence:client-001"
  },
  reviewDimensions: ["provenance_integrity"],
  seatAssignments: {},
  budgets: { maxContextChars: 8000, maxOutputChars: 4000, deadlineMs: 120000 },
  outputContract: "vip.shadow_review.result/1.0"
};
const responseBody = {
  descriptor: { ...task.evidence },
  content: JSON.stringify({ packetType: "cognitive_context_packet", evidence: [] }),
  receivedAt: "2026-12-17T07:00:00.000Z"
};

test("resolves only the descriptor and scope bound to the submitted task", async () => {
  let requestedUrl = "";
  let authorization = "";
  const resolved = await resolveVipEvidence(task, scope, {
    baseUrl: "http://127.0.0.1:3101",
    secret,
    fetchImpl: async (url, init) => {
      requestedUrl = String(url);
      authorization = new Headers(init?.headers).get("authorization") || "";
      return new Response(JSON.stringify(responseBody), { status: 200 });
    }
  });
  assert.match(requestedUrl, /\/internal\/vip\/v1\/evidence\/voxis%3Aevidence%3Aclient-001/);
  assert.equal(authorization, "Bearer " + secret);
  assert.equal(resolved.packetId, task.evidence.packetId);
  assert.equal(resolved.scopeRef, scope.resourceRef);
  assert.equal(resolved.content, responseBody.content);
});

test("rejects non-loopback resolver origins and weak service secrets", async () => {
  await assert.rejects(
    resolveVipEvidence(task, scope, { baseUrl: "https://example.com", secret }),
    (error) => error instanceof VipEvidenceClientError && error.code === "VIP_AUTHORIZATION_DENIED"
  );
  await assert.rejects(
    resolveVipEvidence(task, scope, { baseUrl: "http://127.0.0.1:3101", secret: "weak" }),
    (error) => error instanceof VipEvidenceClientError && error.code === "VIP_AUTHENTICATION_FAILED"
  );
});

test("rejects descriptor substitution and propagates typed resolver errors", async () => {
  await assert.rejects(
    resolveVipEvidence(task, scope, {
      baseUrl: "http://localhost:3101",
      secret,
      fetchImpl: async () => new Response(JSON.stringify({
        ...responseBody,
        descriptor: { ...responseBody.descriptor, scopeRef: "other-scope" }
      }), { status: 200 })
    }),
    (error) => error instanceof VipEvidenceClientError && error.code === "VIP_SCOPE_INVALID"
  );

  await assert.rejects(
    resolveVipEvidence(task, scope, {
      baseUrl: "http://127.0.0.1:3101",
      secret,
      fetchImpl: async () => new Response(JSON.stringify({
        error: { code: "VIP_TASK_EXPIRED", message: "Evidence reference expired." }
      }), { status: 410 })
    }),
    (error) => error instanceof VipEvidenceClientError && error.code === "VIP_TASK_EXPIRED"
  );
});
