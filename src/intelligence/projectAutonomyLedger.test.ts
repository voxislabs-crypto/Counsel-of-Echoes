import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { RunRequest } from "../core/schemas.js";
import { RunStore } from "../store/runStore.js";
import { RunStoreBlackboardAdapter } from "./collaborationBlackboard.js";
import { validateCollaborationEventPayload } from "./collaborationSchemas.js";
import { ProjectAutonomyLedger } from "./projectAutonomyLedger.js";
import { projectAutonomyPolicySchema, type ProjectAutonomyAction } from "./projectAutonomyPolicy.js";

const request: RunRequest = {
  question: "Persist a policy-gated action decision.",
  context: "",
  research: false,
  lens: "general",
  mode: "mock"
};
const at = "2026-12-30T20:30:00.000Z";
const policy = projectAutonomyPolicySchema.parse({
  schemaVersion: 1,
  policyId: "autonomy_policy_v1",
  version: 1,
  autoApproveCategories: ["testing", "documentation"],
  requireMilestoneReview: true,
  enabled: true
});
const action: ProjectAutonomyAction = {
  actionId: "action_ledger_01",
  category: "testing",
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
};

async function withLedger(callback: (input: {
  runId: string;
  store: RunStore;
  ledger: ProjectAutonomyLedger;
}) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), "coe-autonomy-ledger-"));
  try {
    const store = new RunStore(directory);
    await store.initialize();
    const run = store.createRun(request);
    await store.appendEvent(run.runId, { type: "run.started", payload: { question: request.question } });
    const ledger = new ProjectAutonomyLedger(new RunStoreBlackboardAdapter(store));
    await callback({ runId: run.runId, store, ledger });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("policy decisions are appended to authoritative run history before caller proceeds", async () => {
  await withLedger(async ({ runId, store, ledger }) => {
    const result = await ledger.evaluateAndRecord({
      runId,
      projectId: "project_ledger_01",
      scopeId: "scope_ledger_01",
      policy,
      action,
      decidedAt: at
    });
    assert.equal(result.decision.outcome, "auto_approved");
    assert.equal(result.receipt.event.type, "collaboration.project.autonomy.decision.recorded");
    assert.equal(result.receipt.duplicate, false);
    const run = await store.readRun(runId);
    const event = run?.events.at(-1);
    assert.equal(event?.type, "collaboration.project.autonomy.decision.recorded");
    assert.ok(event && validateCollaborationEventPayload(event.type, event.payload));
    assert.equal((event?.payload.decision as { policyVersion: number }).policyVersion, 1);
    assert.equal((event?.payload.decision as { category: string }).category, action.category);
  });
});

test("replaying the same action and policy version is idempotent", async () => {
  await withLedger(async ({ runId, store, ledger }) => {
    const input = {
      runId,
      projectId: "project_ledger_01",
      scopeId: "scope_ledger_01",
      policy,
      action,
      decidedAt: at
    };
    const first = await ledger.evaluateAndRecord(input);
    const second = await ledger.evaluateAndRecord(input);
    const run = await store.readRun(runId);
    assert.equal(first.receipt.event.eventId, second.receipt.event.eventId);
    assert.equal(second.receipt.duplicate, true);
    assert.equal(run?.events.filter((event) => event.type === "collaboration.project.autonomy.decision.recorded").length, 1);
  });
});

test("out-of-scope decisions are durably recorded as blocked, not silently authorized", async () => {
  await withLedger(async ({ runId, store, ledger }) => {
    const result = await ledger.evaluateAndRecord({
      runId,
      projectId: "project_ledger_01",
      scopeId: "scope_ledger_01",
      policy,
      action: { ...action, withinApprovedScope: false },
      decidedAt: at
    });
    assert.equal(result.decision.outcome, "blocked");
    const run = await store.readRun(runId);
    const event = run?.events.at(-1);
    assert.equal(event?.type, "collaboration.project.autonomy.decision.recorded");
    assert.equal((event?.payload.decision as { outcome: string }).outcome, "blocked");
  });
});
