import assert from "node:assert/strict";
import test from "node:test";
import { buildVipCouncilRunRequest, validateVipResultForTask } from "./consumer.js";
import type { VipScope, VipShadowReviewTask } from "./contracts.js";

const task: VipShadowReviewTask = {
  taskId: "vip-task-0001",
  kind: "shadow_review",
  objective: "Review provenance and identity consistency.",
  evidence: {
    packetId: "packet-0001",
    packetType: "cognitive_context_packet",
    schemaVersion: "0.1.0",
    scopeRef: "observation-batch-0001",
    reference: "voxis:shadow:packet:0001"
  },
  reviewDimensions: ["provenance_integrity", "identity_consistency", "shadow_boundary"],
  seatAssignments: {
    gpt: "Focus on whether the evidence supports the declared identity.",
    claude: "Check each source reference and preserve contradictions.",
    grok: "Try to falsify the strongest conclusion."
  },
  budgets: { maxContextChars: 8000, maxOutputChars: 4000, deadlineMs: 120000 },
  outputContract: "vip.shadow_review.result/1.0"
};

const scope: VipScope = {
  resourceType: "cognitive_observation_batch",
  resourceRef: "observation-batch-0001",
  purpose: "shadow_review",
  readOnly: true
};

const completedResult = {
  contract: "vip.shadow_review.result/1.0",
  taskId: "vip-task-0001",
  correlationId: "vip-correlation-0001",
  status: "completed",
  findings: [],
  contradictions: [],
  seatOutputs: [
    { seatId: "gpt", summary: "Coverage checked.", findingIds: [], limitations: [] },
    { seatId: "claude", summary: "Provenance checked.", findingIds: [], limitations: [] },
    { seatId: "grok", summary: "Failure paths checked.", findingIds: [], limitations: [] }
  ],
  disagreements: [],
  recommendations: [],
  degradedComponents: [],
  limitations: [],
  startedAt: "2026-12-17T07:01:00.000Z",
  completedAt: "2026-12-17T07:02:00.000Z",
  authority: { classification: "advisory_only", voting: false, mayMutateVoxis: false, mayInvokeForge: false }
};

const evidence = {
  packetId: "packet-0001",
  scopeRef: "observation-batch-0001",
  reference: "voxis:shadow:packet:0001",
  schemaVersion: "0.1.0",
  content: "Observation evidence. Source: canonical turn record. Status: observed. No write authority is conveyed.",
  receivedAt: "2026-12-17T07:00:00.000Z"
};

test("maps a resolved VIP task into the existing non-voting CoE run contract", () => {
  const request = buildVipCouncilRunRequest({ task, scope, evidence });
  assert.match(request.question, /VIP Shadow Review/);
  assert.equal(request.research, false);
  assert.equal(request.contextBudgetChars, 8000);
  assert.equal(request.disableVoxisIntegration, true);
  assert.equal(request.advisory?.voting, false);
  assert.equal(request.advisory?.authority, "advisory_only");
  assert.equal(request.advisory?.items[0].required, true);
  assert.equal(request.advisory?.items[0].sourceRef, evidence.reference);
  assert.deepEqual(Object.keys(request.seatContexts ?? {}).sort(), ["claude", "gpt", "grok"]);
});

test("maps temporary per-seat lenses without changing seat registry or provider assignments", () => {
  const request = buildVipCouncilRunRequest({ task, scope, evidence });
  assert.match(request.seatContexts?.gpt ?? "", /Focus on whether the evidence supports the declared identity/);
  assert.match(request.seatContexts?.claude ?? "", /preserve contradictions/);
  assert.match(request.seatContexts?.grok ?? "", /Try to falsify/);
  for (const seatContext of Object.values(request.seatContexts ?? {})) {
    assert.match(seatContext, /this run only/i);
    assert.match(seatContext, /does not alter the seat's permanent system prompt/i);
  }
  assert.equal(request.mode, undefined);
});

test("rejects a resolved packet that does not match the task reference or authorized scope", () => {
  assert.throws(() => buildVipCouncilRunRequest({
    task, scope, evidence: { ...evidence, reference: "voxis:other:packet" }
  }));
  assert.throws(() => buildVipCouncilRunRequest({
    task, scope: { ...scope, resourceRef: "another-batch" }, evidence
  }));
  assert.throws(() => buildVipCouncilRunRequest({
    task, scope, evidence: { ...evidence, packetId: "another-packet" }
  }));
});

test("rejects malformed, oversized, or over-budget evidence", () => {
  assert.throws(() => buildVipCouncilRunRequest({
    task, scope, evidence: { ...evidence, extraAuthority: true } as never
  }));
  assert.throws(() => buildVipCouncilRunRequest({
    task: { ...task, budgets: { ...task.budgets, maxContextChars: 256 } },
    scope,
    evidence
  }));
  assert.throws(() => buildVipCouncilRunRequest({
    task, scope, evidence: { ...evidence, content: "x".repeat(8001) }
  }));
});

test("validates task identity, correlation, and serialized output budget", () => {
  assert.doesNotThrow(() => validateVipResultForTask(task, completedResult, "vip-correlation-0001"));
  assert.throws(() => validateVipResultForTask(task, completedResult, "wrong-correlation"));
  assert.throws(() => validateVipResultForTask({
    ...task,
    budgets: { ...task.budgets, maxOutputChars: 256 }
  }, completedResult, "vip-correlation-0001"), /output character budget/);
});

test("rejects any non-read-only scope", () => {
  assert.throws(() => buildVipCouncilRunRequest({
    task,
    scope: { ...scope, readOnly: false } as never,
    evidence
  }));
});
