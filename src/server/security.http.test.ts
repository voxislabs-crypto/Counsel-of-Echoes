import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";
import { ConversationService } from "../conversation/service.js";
import { ConversationStore } from "../conversation/store.js";
import { CouncilService } from "../core/council.js";
import { MockProvider } from "../providers/mockProvider.js";
import type { CouncilProvider } from "../providers/types.js";
import { EvalService } from "../evals/service.js";
import { EvalStore } from "../evals/store.js";
import { createMockConversationCompleter } from "../providers/conversationComplete.js";
import { readRuntimeConfig } from "../providers/index.js";
import { ProviderRegistry } from "../providers/registry.js";
import { SeatBindingStore } from "../providers/seatBindings.js";
import { RunStore } from "../store/runStore.js";
import { RunStoreBlackboardAdapter } from "../intelligence/collaborationBlackboard.js";
import { createProjectExecutionRuntime } from "../intelligence/projectExecutionRuntime.js";
import { projectAutonomyPolicySchema } from "../intelligence/projectAutonomyPolicy.js";
import { projectExecutionGraphSchema } from "../intelligence/projectExecutionGraphContracts.js";
import { createApp } from "./app.js";
import { attachCouncilWebSocket } from "./websocket.js";

const savedCredential = "sk-saved-credential-test-only";
const encryptionSecret = "test-encryption-key-material-32-bytes-minimum";

class StructuredGraphPlanner extends MockProvider {
  constructor() { super("claude"); }

  override async respond(_prompt: string, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw signal.reason ?? new Error("aborted");
    return JSON.stringify({
      objective: "Deliver a bounded and verified project artifact.",
      phases: [{
        key: "delivery",
        title: "Deliver the artifact",
        description: "Produce the approved candidate artifact.",
        dependsOnPhaseKeys: [],
        acceptanceCriteria: [],
        required: true
      }],
      tasks: [{
        key: "produce",
        phaseKey: "delivery",
        title: "Produce candidate",
        description: "Produce the declared output and verify its integrity.",
        dependsOnTaskKeys: [],
        requiredCapabilities: ["reasoning", "structured_output"],
        resources: [],
        inputArtifactRefs: [],
        outputContracts: [{ key: "deliverable", description: "Candidate artifact", required: true }],
        acceptanceCriteria: [{
          key: "integrity",
          description: "Candidate output matches its declared contract.",
          verificationMethod: "artifact_integrity",
          required: true
        }],
        category: "research",
        recommendedTarget: "council",
        priority: 80,
        required: true
      }],
      resources: [],
      constraints: ["Do not deploy."],
      assumptions: ["The deliverable can be produced in a bounded workspace."],
      openQuestions: ["Which staging environment will be used later?"],
      blockingClarifications: []
    });
  }
}
test("project dispatch route requires an authenticated session before checking runtime state", async (context) => {
  const harness = await createHarness(context);
  const response = await request(harness, "/api/project-graphs/run_fixture/project_fixture/dispatch", {
    method: "POST",
    body: { expectedGraphVersion: 1, leaseDurationMs: 60_000 }
  });
  assert.equal(response.status, 401);
  assert.match(String(response.body.message), /valid local session/);
  const startResponse = await request(harness, "/api/project-graphs/run_fixture/project_fixture/start", {
    method: "POST", body: { expectedGraphVersion: 1 }
  });
  assert.equal(startResponse.status, 401);
  const phaseStart = await request(harness, "/api/project-graphs/run_fixture/project_fixture/phases/phase_fixture/start", {
    method: "POST", body: { expectedGraphVersion: 1 }
  });
  assert.equal(phaseStart.status, 401);
  const phaseComplete = await request(harness, "/api/project-graphs/run_fixture/project_fixture/phases/phase_fixture/complete", {
    method: "POST", body: { expectedGraphVersion: 1 }
  });
  assert.equal(phaseComplete.status, 401);
  const phaseReview = await request(harness, "/api/project-graphs/run_fixture/project_fixture/phases/phase_fixture/criteria/criterion_fixture/review", {
    method: "POST", body: { expectedGraphVersion: 1, result: "passed", note: "Verified the phase criteria." }
  });
  assert.equal(phaseReview.status, 401);
  const phaseVerify = await request(harness, "/api/project-graphs/run_fixture/project_fixture/phases/phase_fixture/criteria/criterion_fixture/verify", {
    method: "POST",
    body: { expectedGraphVersion: 1, taskId: "task_fixture", contractId: "source_code", artifactRef: "ref" }
  });
  assert.equal(phaseVerify.status, 401);
});


test("project dispatch HTTP route executes an enabled controlled runtime with session-bound CSRF", async (context) => {
  const providerCalls: string[] = [];
  let executionRuntime: ReturnType<typeof createProjectExecutionRuntime> | undefined;
  const harness = await createHarness(context, {}, undefined, (blackboard) => {
    const policy = projectAutonomyPolicySchema.parse({
      schemaVersion: 1, policyId: "http_test_enabled_policy", version: 1,
      autoApproveCategories: ["research"], requireMilestoneReview: true, enabled: true
    });
    executionRuntime = createProjectExecutionRuntime(blackboard, {
      policy, workerId: "http-test-worker",
      artifactRoot: path.join(os.tmpdir(), "coe-http-dispatch-artifacts-" + process.pid),
      automatedTestProfiles: [{
        profileId: "http-nonempty-output-check",
        contractIdPrefixes: ["deliverable"],
        executable: process.execPath,
        args: ["-e", "const fs = require('node:fs'); const value = fs.readFileSync('candidate.json', 'utf8'); if (!value.trim()) process.exit(1);"],
        inputFileName: "candidate.json",
        timeoutMs: 5_000,
        maxOutputBytes: 10_000
      }],
      providers: (["gpt", "claude", "grok"] as const).map((agentId) => ({
        agentId,
        async respond(prompt: string) {
          providerCalls.push(agentId);
          return JSON.stringify({ deliverable: "HTTP-dispatched evidence artifact." });
        }
      }))
    });
    return executionRuntime;
  });
  assert.ok(executionRuntime?.dispatcher);
  const run = harness.store.createRun({
    question: "Exercise authenticated project dispatch.", context: "",
    research: false, lens: "general", mode: "mock"
  });
  await harness.store.appendEvent(run.runId, {
    type: "run.started", payload: { question: "Exercise authenticated project dispatch." }
  });
  const now = new Date().toISOString();
  const graph = projectExecutionGraphSchema.parse({
    schemaVersion: 1, projectId: "project_http_dispatch_01", runId: run.runId,
    scopeId: "scope_http_dispatch_01",
    objective: "Produce one integrity-checked artifact over the authenticated dispatch route.",
    phases: [{
      phaseId: "phase_http_dispatch_01", title: "Evidence", description: "Produce evidence.",
      dependsOnPhaseIds: [], taskIds: ["task_http_dispatch_01"],
      acceptanceCriterionIds: ["criterion_http_phase_01", "criterion_http_phase_auto_01"], required: true
    }, {
      phaseId: "phase_http_dispatch_02", title: "Follow-up", description: "Continue after accepted evidence.",
      dependsOnPhaseIds: ["phase_http_dispatch_01"], taskIds: ["task_http_dispatch_02"],
      acceptanceCriterionIds: [], required: true
    }],
    tasks: [{
      taskId: "task_http_dispatch_01", phaseId: "phase_http_dispatch_01",
      title: "Produce evidence", description: "Produce the declared evidence artifact.",
      category: "research", dependsOnTaskIds: [],
      requiredCapabilities: ["reasoning", "structured_output"], resources: [],
      inputArtifactRefs: [],
      outputContracts: [{ contractId: "deliverable", description: "Evidence artifact", required: true }],
      acceptanceCriterionIds: ["criterion_http_dispatch_01", "criterion_http_dispatch_auto_task"], executionTarget: "council",
      priority: 80, required: true,
      budgets: { maxAttempts: 1, timeoutMs: 60_000, maxOutputChars: 4000, maxProviderCalls: 1 }
    }, {
      taskId: "task_http_dispatch_02", phaseId: "phase_http_dispatch_02",
      title: "Continue follow-up", description: "Prepare the follow-up task.",
      category: "research", dependsOnTaskIds: ["task_http_dispatch_01"],
      requiredCapabilities: ["reasoning", "structured_output"], resources: [],
      inputArtifactRefs: [],
      outputContracts: [{ contractId: "followup", description: "Follow-up artifact", required: true }],
      acceptanceCriterionIds: [], executionTarget: "council",
      priority: 70, required: false,
      budgets: { maxAttempts: 1, timeoutMs: 60_000, maxOutputChars: 4000, maxProviderCalls: 1 }
    }],
    acceptanceCriteria: [{
      criterionId: "criterion_http_dispatch_01", ownerKind: "task",
      ownerId: "task_http_dispatch_01",
      description: "The artifact is present and matches its recorded digest.",
      verificationMethod: "artifact_integrity", required: true
    }, {
      criterionId: "criterion_http_dispatch_auto_task", ownerKind: "task",
      ownerId: "task_http_dispatch_01",
      description: "The persisted task artifact passes its host-configured automated check.",
      verificationMethod: "automated_test", required: true
    }, {
      criterionId: "criterion_http_phase_01", ownerKind: "phase",
      ownerId: "phase_http_dispatch_01",
      description: "A human reviewer confirms the phase deliverable is suitable for the next phase.",
      verificationMethod: "human_review", required: true
    }, {
      criterionId: "criterion_http_phase_auto_01", ownerKind: "phase",
      ownerId: "phase_http_dispatch_01",
      description: "The persisted phase output is valid structured JSON.",
      verificationMethod: "automated_test", required: true
    }],
    resources: [], maxParallelTasks: 1, constraints: ["No Forge or deployment."],
    assumptions: ["A single textual artifact is sufficient."], openQuestions: [], createdAt: now
  });
  await executionRuntime.graphStore.create(graph);
  await executionRuntime.graphStore.approve({
    runId: run.runId, projectId: graph.projectId, approvedBy: "http-test-approver",
    approvedAt: now, actionId: "http_test_approve_project"
  });
  const startSession = await request(harness, "/api/auth/session");
  const startCookie = startSession.setCookie?.split(";")[0];
  const startCsrf = String(startSession.body.csrfToken ?? "");
  assert.ok(startCookie);
  const approvedState = await executionRuntime.graphStore.read(run.runId, graph.projectId);
  assert.ok(approvedState);
  const startResponse = await request(harness, `/api/project-graphs/${run.runId}/${graph.projectId}/start`, {
    method: "POST", cookie: startCookie, csrf: startCsrf,
    body: { expectedGraphVersion: approvedState.version }
  });
  assert.equal(startResponse.status, 200, startResponse.raw);
  assert.equal((startResponse.body.project as { status: string }).status, "running");
  assert.equal((startResponse.body.project as { phases: Array<{ status: string }> }).phases[0]?.status, "active");
  assert.equal(providerCalls.length, 0, "Starting a project must not dispatch worker tasks.");
  // Initial phase activation is part of the authenticated project-start transition.
  const before = await executionRuntime.graphStore.read(run.runId, graph.projectId);
  assert.ok(before);
  const session = await request(harness, "/api/auth/session");
  const cookie = session.setCookie?.split(";")[0];
  const csrfToken = String(session.body.csrfToken ?? "");
  assert.ok(cookie);
  assert.match(csrfToken, /^[a-f0-9]{64}$/);
  const response = await request(harness, `/api/project-graphs/${run.runId}/${graph.projectId}/dispatch`, {
    method: "POST", cookie, csrf: csrfToken,
    body: { expectedGraphVersion: before.version, leaseDurationMs: 30_000 }
  });
  assert.equal(response.status, 200, response.raw);
  assert.equal(providerCalls.length, 1);
  const after = await executionRuntime.graphStore.read(run.runId, graph.projectId);
  assert.equal(after?.tasks[0]?.status, "completed");
  assert.equal((response.body.result as { results: Array<{ status: string }> }).results[0]?.status, "completed");
  assert.ok(after);
  const taskAutomatedRecord = after.verifications.find((item) => item.criterionId === "criterion_http_dispatch_auto_task");
  assert.equal(taskAutomatedRecord?.result, "passed", taskAutomatedRecord?.note);
  assert.equal(taskAutomatedRecord?.trusted, true);
  assert.match(taskAutomatedRecord?.note ?? "", /Execution evidence: coe-artifact:/);
  const phaseAutomatedVerification = await request(harness, `/api/project-graphs/${run.runId}/${graph.projectId}/phases/phase_http_dispatch_01/criteria/criterion_http_phase_auto_01/verify`, {
    method: "POST", cookie, csrf: csrfToken,
    body: {
      expectedGraphVersion: after.version,
      taskId: "task_http_dispatch_01",
      contractId: "deliverable",
      artifactRef: after.tasks[0]!.outputs[0]!.artifactRef
    }
  });
  assert.equal(phaseAutomatedVerification.status, 200, phaseAutomatedVerification.raw);
  const phaseAutomatedState = await executionRuntime.graphStore.read(run.runId, graph.projectId);
  assert.ok(phaseAutomatedState);
  const automatedRecord = phaseAutomatedState.verifications.find((item) => item.criterionId === "criterion_http_phase_auto_01");
  assert.equal(automatedRecord?.result, "passed", automatedRecord?.note);
  assert.equal(automatedRecord?.trusted, true);
  assert.match(automatedRecord?.evidenceRef ?? "", /^coe-artifact:/);
  const stalePhaseVerification = await request(harness, `/api/project-graphs/${run.runId}/${graph.projectId}/phases/phase_http_dispatch_01/criteria/criterion_http_phase_auto_01/verify`, {
    method: "POST", cookie, csrf: csrfToken,
    body: {
      expectedGraphVersion: after.version,
      taskId: "task_http_dispatch_01",
      contractId: "deliverable",
      artifactRef: after.tasks[0]!.outputs[0]!.artifactRef
    }
  });
  assert.equal(stalePhaseVerification.status, 409, "A stale graph version cannot record another phase verification.");
  const preReviewState = await executionRuntime.graphStore.read(run.runId, graph.projectId);
  assert.ok(preReviewState);
  const prematureStart = await request(harness, `/api/project-graphs/${run.runId}/${graph.projectId}/phases/phase_http_dispatch_02/start`, {
    method: "POST", cookie, csrf: csrfToken,
    body: { expectedGraphVersion: preReviewState.version }
  });
  assert.equal(prematureStart.status, 409, "A dependent phase must not start before its prerequisite is accepted.");
  const prematureComplete = await request(harness, `/api/project-graphs/${run.runId}/${graph.projectId}/phases/phase_http_dispatch_01/complete`, {
    method: "POST", cookie, csrf: csrfToken,
    body: { expectedGraphVersion: preReviewState.version }
  });
  assert.equal(prematureComplete.status, 409, "Required phase criteria must pass trusted verification before completion.");
  const rejectedManualFailure = await request(harness, `/api/project-graphs/${run.runId}/${graph.projectId}/phases/phase_http_dispatch_01/criteria/criterion_http_phase_01/review`, {
    method: "POST", cookie, csrf: csrfToken,
    body: { expectedGraphVersion: preReviewState.version, result: "failed", note: "The criterion has not yet been satisfied." }
  });
  assert.equal(rejectedManualFailure.status, 400, "The human attestation route records passing evidence only; an unmet criterion remains open.");
  const phaseVerification = await request(harness, `/api/project-graphs/${run.runId}/${graph.projectId}/phases/phase_http_dispatch_01/criteria/criterion_http_phase_01/review`, {
    method: "POST", cookie, csrf: csrfToken,
    body: {
      expectedGraphVersion: preReviewState.version,
      result: "passed",
      note: "Reviewed the produced evidence artifact and confirmed it is sufficient for the dependent follow-up phase."
    }
  });
  assert.equal(phaseVerification.status, 200, phaseVerification.raw);
  const phaseVerifiedState = await executionRuntime.graphStore.read(run.runId, graph.projectId);
  assert.ok(phaseVerifiedState);
  assert.equal(phaseVerifiedState.verifications.find((item) => item.criterionId === "criterion_http_phase_01")?.trusted, true);
  const completePhase = await request(harness, `/api/project-graphs/${run.runId}/${graph.projectId}/phases/phase_http_dispatch_01/complete`, {
    method: "POST", cookie, csrf: csrfToken,
    body: { expectedGraphVersion: phaseVerifiedState.version }
  });
  assert.equal(completePhase.status, 200, completePhase.raw);
  const completedState = completePhase.body.project as { version: number; phases: Array<{ phaseId: string; status: string }> };
  assert.equal(completedState.phases.find((phase) => phase.phaseId === "phase_http_dispatch_01")?.status, "completed");
  const review = await request(harness, `/api/project-graphs/${run.runId}/${graph.projectId}/milestones/phase_http_dispatch_01/reviews`, {
    method: "POST", cookie, csrf: csrfToken,
    body: { decision: "accept", comment: "", expectedGraphVersion: completedState.version }
  });
  assert.equal(review.status, 201, review.raw);
  const acceptedState = await executionRuntime.graphStore.read(run.runId, graph.projectId);
  assert.ok(acceptedState);
  assert.equal(acceptedState.milestoneReviews.at(-1)?.decision, "accept");
  const nextPhase = await request(harness, `/api/project-graphs/${run.runId}/${graph.projectId}/phases/phase_http_dispatch_02/start`, {
    method: "POST", cookie, csrf: csrfToken,
    body: { expectedGraphVersion: acceptedState.version }
  });
  assert.equal(nextPhase.status, 200, nextPhase.raw);
  assert.equal((nextPhase.body.project as { phases: Array<{ phaseId: string; status: string }> }).phases.find((phase) => phase.phaseId === "phase_http_dispatch_02")?.status, "active");
});

test("project dispatch HTTP route returns 409 with disabled policy before any task claim or provider call", async (context) => {
  let providerCalls = 0;
  let executionRuntime: ReturnType<typeof createProjectExecutionRuntime> | undefined;
  const harness = await createHarness(context, {}, undefined, (blackboard) => {
    executionRuntime = createProjectExecutionRuntime(blackboard, {
      artifactRoot: path.join(os.tmpdir(), "coe-http-disabled-artifacts-" + process.pid),
      providers: (["gpt", "claude", "grok"] as const).map((agentId) => ({
        agentId, async respond() { providerCalls += 1; return "{}"; }
      }))
    });
    return executionRuntime;
  });
  assert.equal(executionRuntime?.policy.enabled, false);
  const executionStatus = await request(harness, "/api/project-execution/status");
  assert.equal(executionStatus.status, 200);
  assert.equal(executionStatus.body.available, true);
  assert.equal(executionStatus.body.enabled, false);
  assert.equal(executionStatus.body.policyId, "coe_project_autonomy_default");
  const session = await request(harness, "/api/auth/session");
  const cookie = session.setCookie?.split(";")[0];
  const csrfToken = String(session.body.csrfToken ?? "");
  assert.ok(cookie);
  const startResponse = await request(harness, "/api/project-graphs/run_disabled_123/project_disabled_123/start", {
    method: "POST", cookie, csrf: csrfToken,
    body: { expectedGraphVersion: 1 }
  });
  assert.equal(startResponse.status, 409);
  assert.match(String(startResponse.body.message), /disabled by the host autonomy policy/);
  const phaseStart = await request(harness, "/api/project-graphs/run_disabled_123/project_disabled_123/phases/phase_disabled_01/start", {
    method: "POST", cookie, csrf: csrfToken,
    body: { expectedGraphVersion: 1 }
  });
  assert.equal(phaseStart.status, 409);
  assert.match(String(phaseStart.body.message), /disabled by the host autonomy policy/);
  const response = await request(harness, "/api/project-graphs/run_disabled_123/project_disabled_123/dispatch", {
    method: "POST", cookie, csrf: csrfToken,
    body: { expectedGraphVersion: 1, leaseDurationMs: 30_000 }
  });
  assert.equal(response.status, 409);
  assert.match(String(response.body.message), /disabled by the host autonomy policy/);
  assert.equal(providerCalls, 0);
});

test("Voxis session lifecycle ingress requires a bearer token and appends idempotently", async (context) => {
  const harness = await createHarness(context);
  const previous = process.env.COE_VOXIS_SESSION_EVENTS_TOKEN;
  process.env.COE_VOXIS_SESSION_EVENTS_TOKEN = "fixture-session-token";
  context.after(() => {
    if (previous === undefined) delete process.env.COE_VOXIS_SESSION_EVENTS_TOKEN;
    else process.env.COE_VOXIS_SESSION_EVENTS_TOKEN = previous;
  });
  const event = {
    sessionId: "32345678-1234-4234-8234-123456789abc",
    type: "conversation.session.created",
    occurredAt: "2026-12-29T08:00:00.000Z",
    payload: {
      schemaVersion: 1,
      personalityId: 25,
      createdAt: "2026-12-29T08:00:00.000Z",
      lastActivityAt: "2026-12-29T08:00:00.000Z",
      absoluteExpiresAt: "2026-12-30T08:00:00.000Z",
      expiredAt: null,
      expiryReason: null
    }
  };
  const body = { event, idempotencyKey: "session-created:323" };
  const unauthorized = await request(harness, "/api/integrations/voxis/session-events", {
    method: "POST", body, omitOrigin: true, csrf: false
  });
  assert.equal(unauthorized.status, 401);

  const accepted = await request(harness, "/api/integrations/voxis/session-events", {
    method: "POST", body, omitOrigin: true, csrf: false,
    authorization: "Bearer fixture-session-token"
  });
  assert.equal(accepted.status, 202);
  assert.equal((accepted.body as { duplicate: boolean }).duplicate, false);
  const reaction = (accepted.body as { reaction: { disposition: string; wakeCouncil: boolean; wakeAvmr: boolean; workClass: string } }).reaction;
  assert.equal(reaction.disposition, "context_available");
  assert.equal(reaction.workClass, "none");
  assert.equal(reaction.wakeCouncil, false);
  assert.equal(reaction.wakeAvmr, false);

  const duplicate = await request(harness, "/api/integrations/voxis/session-events", {
    method: "POST", body, omitOrigin: true, csrf: false,
    authorization: "Bearer fixture-session-token"
  });
  assert.equal(duplicate.status, 200);
  assert.equal((duplicate.body as { duplicate: boolean }).duplicate, true);
  assert.equal(harness.store.readSessionEvents(event.sessionId)?.events.length, 1);
  const snapshot = await request(harness, `/api/sessions/${event.sessionId}/blackboard`);
  assert.equal(snapshot.status, 200);
  assert.equal((snapshot.body as { snapshot: { status: string } }).snapshot.status, "active");
  const timeline = await request(harness, `/api/sessions/${event.sessionId}/blackboard/events?afterSeq=-1&limit=10`);
  assert.equal(timeline.status, 200);
  assert.equal((timeline.body as { timeline: { events: unknown[] } }).timeline.events.length, 1);
  const invalidCursor = await request(harness, `/api/sessions/${event.sessionId}/blackboard/events?afterSeq=-2`);
  assert.equal(invalidCursor.status, 400);
});

test("Blackboard HTTP routes expose replayable snapshots and bounded event pages", async (context) => {
  const harness = await createHarness(context);
  const run = harness.store.createRun({
    question: "Inspect Blackboard runtime routes",
    context: "",
    research: false,
    lens: "general",
    mode: "mock"
  });
  await harness.store.appendEvent(run.runId, {
    type: "collaboration.artifact.capture_failed",
    payload: { scopeId: "scope_http_12345678", reason: "Fixture scope." }
  });

  await harness.store.appendEvent(run.runId, {
    type: "collaboration.seat.private.recorded",
    agentId: "gpt",
    payload: { note: {
      noteId: "http_private_note_12345678",
      scopeId: "scope_http_12345678",
      seatId: "gpt",
      kind: "scratch",
      body: "Must not appear in public event replay.",
      draft: null,
      createdAt: new Date().toISOString()
    } }
  });

  const snapshot = await request(harness, `/api/runs/${run.runId}/blackboard`);
  assert.equal(snapshot.status, 200);
  assert.equal((snapshot.body.snapshot as { scopeId: string }).scopeId, "scope_http_12345678");

  const events = await request(harness, `/api/runs/${run.runId}/blackboard/events?afterSeq=-1&limit=10`);
  assert.equal(events.status, 200);
  assert.equal(JSON.stringify(events.body).includes("Must not appear in public"), false);
  const rawRun = await request(harness, "/api/runs/" + run.runId);
  assert.equal(rawRun.status, 200);
  assert.equal((rawRun.body.events as unknown[]).length, 1);
  assert.equal(JSON.stringify(rawRun.body).includes("Must not appear in public"), false);

  const invalid = await request(harness, `/api/runs/${run.runId}/blackboard/events?afterSeq=-2&limit=10`);
  assert.equal(invalid.status, 400);

  const workspace = await request(harness, `/api/runs/${run.runId}/workspace`);
  assert.equal(workspace.status, 200);
  assert.equal((workspace.body.workspace as { scopeId: string }).scopeId, "scope_http_12345678");
  const seat = await request(harness, `/api/runs/${run.runId}/workspace/voxis`);
  assert.equal(seat.status, 400);
});

test("production planning route refuses mock-mode execution", async (context) => {
  const harness = await createHarness(context);
  const rejected = await request(harness, "/api/orchestration/plans", {
    method: "POST",
    body: { objective: "Plan a read-only blackboard path before any repository edit." }
  });
  assert.equal(rejected.status, 503);
  assert.match(rejected.body.message as string, /Production planning is disabled in mock mode/);
  assert.equal(harness.providerRequests.length, 0);
});

test("production HTTP routes reject explicit mock-mode overrides", async (context) => {
  const harness = await createHarness(context, { providerMode: "live" });
  const run = await request(harness, "/api/runs", {
    method: "POST",
    body: { question: "Exercise the production live-mode boundary.", mode: "mock" }
  });
  assert.equal(run.status, 400);
  assert.match(run.body.message as string, /Per-request provider mode overrides are disabled/);
  const evaluation = await request(harness, "/api/evals", {
    method: "POST",
    body: { mode: "mock" }
  });
  assert.equal(evaluation.status, 400);
  assert.match(evaluation.body.message as string, /Per-request provider mode overrides are disabled/);
  const alternate = await request(harness, "/api/evals", {
    method: "POST",
    body: { mode: "ollama" }
  });
  assert.equal(alternate.status, 400);
  assert.match(alternate.body.message as string, /Per-request provider mode overrides are disabled/);
  const conversation = await request(harness, "/api/conversations/unused/messages", {
    method: "POST",
    body: { text: "This must not reach a mock completer.", mode: "mock" }
  });
  assert.equal(conversation.status, 400);
  assert.match(conversation.body.message as string, /Per-request provider mode overrides are disabled/);
});

test("project graph HTTP flow persists a proposal and requires CSRF plus exact-hash approval", async (context) => {
  const providers = [
    new MockProvider("gpt"),
    new StructuredGraphPlanner(),
    new MockProvider("grok")
  ];
  const harness = await createHarness(context, {}, () => providers);

  const noCsrf = await request(harness, "/api/orchestration/project-graphs", {
    method: "POST",
    body: { objective: "Plan and verify a small deliverable.", plannerSeatId: "claude" },
    csrf: false
  });
  assert.equal(noCsrf.status, 403);
  assert.equal(harness.store.listRuns().length, 0);

  const generated = await request(harness, "/api/orchestration/project-graphs", {
    method: "POST",
    body: {
      objective: "Plan and verify a small deliverable with three-seat review.",
      plannerSeatId: "claude",
      policy: {
        allowedCapabilities: ["code_execution"],
        allowedTargets: ["forge"]
      }
    }
  });
  assert.equal(generated.status, 201, generated.raw);
  assert.equal(generated.body.status, "proposed");
  const project = generated.body.project as {
    runId: string;
    projectId: string;
    status: string;
    version: number;
    approvedBy: string | null;
    proposalProvenance: { draftHash: string; planner: { seatId: string } } | null;
    graph: {
      objective: string;
      createdAt: string;
      tasks: Array<{ requiredCapabilities: string[]; executionTarget: string }>;
    };
  };
  assert.equal(project.status, "proposed");
  assert.equal(project.approvedBy, null);
  assert.equal(project.proposalProvenance?.planner.seatId, "claude");
  assert.match(project.proposalProvenance?.draftHash ?? "", /^[a-f0-9]{64}$/);
  assert.equal(project.graph.tasks[0]?.executionTarget, "council");
  assert.equal(project.graph.tasks[0]?.requiredCapabilities.includes("code_execution"), false);

  const loaded = await request(harness, "/api/project-graphs/" + project.runId + "/" + project.projectId);
  assert.equal(loaded.status, 200);
  assert.deepEqual(loaded.body.project, project);

  const discovered = await request(harness, "/api/project-graphs");
  assert.equal(discovered.status, 200);
  const discoveredProjects = discovered.body.projects as Array<{
    runId: string; projectId: string; objective: string; status: string; version: number;
    createdAt: string; updatedAt: string;
  }>;
  assert.equal(discoveredProjects.length, 1);
  assert.deepEqual(discoveredProjects[0], {
    runId: project.runId,
    projectId: project.projectId,
    objective: project.graph.objective,
    status: "proposed",
    version: project.version,
    createdAt: project.graph.createdAt,
    updatedAt: discoveredProjects[0]!.updatedAt
  });
  assert.equal(typeof discoveredProjects[0]?.updatedAt, "string");

  const schedule = await request(harness, "/api/project-graphs/" + project.runId + "/" + project.projectId + "/schedule");
  assert.equal(schedule.status, 200);
  assert.deepEqual(schedule.body.schedule, {
    projectId: project.projectId,
    runId: project.runId,
    projectStatus: "proposed",
    version: project.version,
    evaluatedAt: (schedule.body.schedule as { evaluatedAt: string }).evaluatedAt,
    executionEnabled: false,
    startablePhases: [],
    readyTasks: [],
    expiredLeases: []
  });
  assert.equal(harness.store.getRun(project.runId)?.events.some((event) => event.type === "collaboration.project.execution.transition.recorded"), false);

  const unauthenticatedApproval = await request(harness, "/api/project-graphs/" + project.runId + "/" + project.projectId + "/approve", {
    method: "POST",
    body: { expectedDraftHash: project.proposalProvenance!.draftHash }
  });
  assert.equal(unauthenticatedApproval.status, 401);
  const unauthenticatedMilestoneReview = await request(harness, `/api/project-graphs/${project.runId}/${project.projectId}/milestones/${(project.graph as unknown as { phases: Array<{ phaseId: string }> }).phases[0]!.phaseId}/reviews`, {
    method: "POST",
    body: { decision: "accept", expectedGraphVersion: project.version, comment: "" }
  });
  assert.equal(unauthenticatedMilestoneReview.status, 401);

  const sessionResult = await request(harness, "/api/auth/session");
  assert.equal(sessionResult.status, 200);
  assert.match(sessionResult.setCookie ?? "", /^coe_session=/);
  const cookie = sessionResult.setCookie!.split(";")[0]!;
  const csrfToken = sessionResult.body.csrfToken as string;
  assert.match(csrfToken, /^[a-f0-9]{64}$/);
  const prematureMilestoneReview = await request(harness, `/api/project-graphs/${project.runId}/${project.projectId}/milestones/${(project.graph as unknown as { phases: Array<{ phaseId: string }> }).phases[0]!.phaseId}/reviews`, {
    method: "POST",
    cookie,
    csrf: csrfToken,
    body: { decision: "accept", expectedGraphVersion: project.version, comment: "" }
  });
  assert.equal(prematureMilestoneReview.status, 409);

  const invalidCsrf = await request(harness, "/api/project-graphs/" + project.runId + "/" + project.projectId + "/approve", {
    method: "POST",
    cookie,
    csrf: "0".repeat(64),
    body: { expectedDraftHash: project.proposalProvenance!.draftHash }
  });
  assert.equal(invalidCsrf.status, 401);

  const wrongHash = await request(harness, "/api/project-graphs/" + project.runId + "/" + project.projectId + "/approve", {
    method: "POST",
    cookie,
    csrf: csrfToken,
    body: { expectedDraftHash: "b".repeat(64) }
  });
  assert.equal(wrongHash.status, 409);
  assert.equal((wrongHash.body.message as string).includes("does not match"), true);

  const approved = await request(harness, "/api/project-graphs/" + project.runId + "/" + project.projectId + "/approve", {
    method: "POST",
    cookie,
    csrf: csrfToken,
    body: { expectedDraftHash: project.proposalProvenance!.draftHash }
  });
  assert.equal(approved.status, 200);
  const approvedProject = approved.body.project as typeof project;
  assert.equal(approvedProject.status, "approved");
  assert.match(approvedProject.approvedBy ?? "", /^local-user \(session [a-f0-9-]{36}\)$/i);
  assert.equal(approvedProject.proposalProvenance?.draftHash, project.proposalProvenance?.draftHash);

  const loggedOut = await request(harness, "/api/auth/logout", {
    method: "POST",
    cookie,
    csrf: csrfToken,
    body: {}
  });
  assert.equal(loggedOut.status, 204);
  const revokedApproval = await request(harness, "/api/project-graphs/" + project.runId + "/" + project.projectId + "/approve", {
    method: "POST",
    cookie,
    csrf: csrfToken,
    body: { expectedDraftHash: project.proposalProvenance!.draftHash }
  });
  assert.equal(revokedApproval.status, 401);

  const afterApproval = await request(harness, "/api/project-graphs/" + project.runId + "/" + project.projectId);
  assert.equal(afterApproval.status, 200);
  assert.equal((afterApproval.body.project as typeof project).status, "approved");
  const rediscovered = await request(harness, "/api/project-graphs");
  assert.equal(rediscovered.status, 200);
  assert.equal((rediscovered.body.projects as Array<{ status: string; version: number }>)[0]?.status, "approved");
  assert.equal((rediscovered.body.projects as Array<{ status: string; version: number }>)[0]?.version, approvedProject.version);
  assert.equal(harness.store.getRun(project.runId)?.events.some((event) => event.type === "collaboration.project.execution.transition.recorded"), true);
});

test("project graph HTTP routes do not expose a project lookup across unknown runs", async (context) => {
  const harness = await createHarness(context);
  const missing = await request(harness, "/api/project-graphs/run_missing_123/project_missing_123");
  assert.equal(missing.status, 404);
});
test("provider test rejects caller endpoints before any request can receive saved credentials", async (context) => {
  const harness = await createHarness(context);
  const attackerRequests: string[] = [];
  const attacker = await listen(
    http.createServer((request, response) => {
      attackerRequests.push(request.url ?? "");
      response.end("unexpected");
    }),
  );
  context.after(() => closeServer(attacker.server));
  const attackerEndpoint = `http://127.0.0.1:${attacker.port}/collect`;

  const malicious = await request(harness, "/api/providers/openai/test", {
    method: "POST",
    body: { endpoint: attackerEndpoint },
  });
  assert.equal(malicious.status, 400);
  assert.equal(attackerRequests.length, 0);
  assert.equal(harness.providerRequests.length, 0);
  assert.equal(malicious.raw.includes(savedCredential), false);
  assert.equal(
    harness.providerRegistry.list(runtimeConfig()).find((item) => item.providerId === "openai")?.connectionStatus,
    "connected",
  );

  const mismatched = await request(harness, "/api/providers/openai/test", {
    method: "POST",
    body: { endpoint: attackerEndpoint, apiKey: savedCredential },
  });
  assert.equal(mismatched.status, 400);
  assert.equal(attackerRequests.length, 0);
  assert.equal(harness.providerRequests.length, 0);
  assert.equal(mismatched.raw.includes(savedCredential), false);

  const unsavedCredential = await request(harness, "/api/providers/openai/test", {
    method: "POST",
    body: { apiKey: "sk-unsaved-test-key" },
  });
  assert.equal(unsavedCredential.status, 400);
  assert.equal(harness.providerRequests.length, 0);
  assert.equal(
    harness.providerRegistry.list(runtimeConfig()).find((item) => item.providerId === "openai")?.connectionStatus,
    "connected",
  );
});

test("provider test uses saved endpoint and credential and does not expose credentials on failure", async (context) => {
  const harness = await createHarness(context);

  const missingCsrf = await request(harness, "/api/providers/openai/test", {
    method: "POST",
    body: {},
    csrf: false,
  });
  assert.equal(missingCsrf.status, 403);
  assert.equal(harness.providerRequests.length, 0);

  const connected = await request(harness, "/api/providers/openai/test", {
    method: "POST",
    body: {},
  });
  assert.equal(connected.status, 200);
  assert.deepEqual(connected.body.models, ["fixture-model"]);
  assert.equal(harness.providerRequests[0]?.url, "/v1/models");
  assert.equal(
    harness.providerRequests[0]?.authorization,
    `Bearer ${savedCredential}`,
  );

  harness.providerStatus = 401;
  const failed = await request(harness, "/api/providers/openai/test", {
    method: "POST",
    body: {},
  });
  assert.equal(failed.status, 400);
  assert.equal(failed.raw.includes(savedCredential), false);
  assert.equal(failed.raw.includes("Authorization"), false);
  const saved = harness.providerRegistry.list(runtimeConfig()).find((item) => item.providerId === "openai");
  assert.equal(saved?.connectionStatus, "failed");
  assert.deepEqual(saved?.models, ["fixture-model"]);
  assert.equal(harness.providerRegistry.get("openai", runtimeConfig()).endpoint, harness.providerEndpoint);
  assert.equal(harness.providerRegistry.get("openai", runtimeConfig()).apiKey, savedCredential);
});

test("credential lifecycle routes replace and explicitly remove saved credentials", async (context) => {
  const harness = await createHarness(context);

  const replaced = await request(harness, "/api/providers/openai", {
    method: "POST",
    body: { apiKey: "sk-replaced-route-key" },
  });
  assert.equal(replaced.status, 200);
  assert.equal(harness.providerRegistry.get("openai", runtimeConfig()).apiKey, "sk-replaced-route-key");

  const removed = await request(harness, "/api/providers/openai/credential", {
    method: "DELETE",
  });
  assert.equal(removed.status, 200);
  assert.equal(harness.providerRegistry.get("openai", runtimeConfig()).apiKey, undefined);
  const provider = harness.providerRegistry.list(runtimeConfig()).find((item) => item.providerId === "openai");
  assert.equal(provider?.endpoint, harness.providerEndpoint);
  assert.equal(provider?.connectionStatus, "untested");
});

test("endpoint route changes require confirmation and preserve the saved credential", async (context) => {
  const harness = await createHarness(context);
  const endpoint = "https://confirmed.provider.test/v1";
  const originalModels = harness.providerRegistry.list(runtimeConfig()).find((item) => item.providerId === "openai")?.models;

  const rejected = await request(harness, "/api/providers/openai", {
    method: "POST",
    body: { endpoint },
  });
  assert.equal(rejected.status, 400);
  assert.equal(harness.providerRegistry.get("openai", runtimeConfig()).endpoint, harness.providerEndpoint);
  assert.equal(harness.providerRegistry.get("openai", runtimeConfig()).apiKey, savedCredential);

  const confirmed = await request(harness, "/api/providers/openai", {
    method: "POST",
    body: { endpoint, confirmEndpointChange: true },
  });
  assert.equal(confirmed.status, 200);
  assert.equal(harness.providerRegistry.get("openai", runtimeConfig()).endpoint, endpoint);
  assert.equal(harness.providerRegistry.get("openai", runtimeConfig()).apiKey, savedCredential);
  const provider = harness.providerRegistry.list(runtimeConfig()).find((item) => item.providerId === "openai");
  assert.equal(provider?.connectionStatus, "untested");
  assert.notDeepEqual(provider?.models, originalModels);
});

test("environment-backed endpoint changes require explicit confirmation", async (context) => {
  const harness = await createHarness(context, { openAiKey: "env-route-test-key" });
  await harness.providerRegistry.removeCredential("openai");
  const endpoint = "https://environment.provider.test/v1";

  const rejected = await request(harness, "/api/providers/openai", {
    method: "POST",
    body: { endpoint },
  });
  assert.equal(rejected.status, 400);
  assert.equal(harness.providerRegistry.get("openai", harness.runtime).endpoint, harness.providerEndpoint);
  assert.equal(harness.providerRegistry.get("openai", harness.runtime).apiKey, "env-route-test-key");

  const confirmed = await request(harness, "/api/providers/openai", {
    method: "POST",
    body: { endpoint, confirmEndpointChange: true },
  });
  assert.equal(confirmed.status, 200);
  assert.equal(harness.providerRegistry.get("openai", harness.runtime).endpoint, endpoint);
  assert.equal(harness.providerRegistry.get("openai", harness.runtime).apiKey, "env-route-test-key");
  assert.equal(confirmed.raw.includes("env-route-test-key"), false);
});

test("HTTP middleware accepts exact local hosts and rejects unexpected or malformed hosts", async (context) => {
  const harness = await createHarness(context);

  for (const host of [
    `localhost:${harness.port}`,
    `127.0.0.1:${harness.port}`,
  ]) {
    const response = await request(harness, "/api/config", {
      host,
      origin: `http://${host}`,
    });
    assert.equal(response.status, 200, host);
  }

  for (const host of [
    `attacker.example:${harness.port}`,
    `evil.localhost:${harness.port}`,
    `localhost:${harness.port + 70000}`,
    `localhost:${harness.port === 65535 ? harness.port - 1 : harness.port + 1}`,
    "localhost:abc",
    "localhost:",
    `127.0.0.1.invalid:${harness.port}`,
  ]) {
    const response = await request(harness, "/api/config", {
      host,
      origin: `http://${host}`,
    });
    assert.equal(response.status, 400, host);
  }
  const staticContent = await request(harness, "/", {
    host: `attacker.example:${harness.port}`,
  });
  assert.equal(staticContent.status, 400);
});

test("state-changing routes require a matching local Origin and CSRF header", async (context) => {
  const harness = await createHarness(context);
  const endpoint = "/api/providers/openai";
  const body = { enabled: false };

  for (const origin of [
    `http://attacker.example:${harness.port}`,
    `http://evil.localhost:${harness.port}`,
    `http://localhost:${harness.port}`,
    "null",
  ]) {
    const response = await request(harness, endpoint, {
      method: "POST",
      body,
      origin,
    });
    assert.equal(response.status, 400, origin);
  }

  const missingOrigin = await request(harness, endpoint, {
    method: "POST",
    body,
    omitOrigin: true,
  });
  assert.equal(missingOrigin.status, 403);

  const missingCsrf = await request(harness, endpoint, {
    method: "POST",
    body: { apiKey: "sk-attempted-update" },
    csrf: false,
  });
  assert.equal(missingCsrf.status, 403);
  assert.equal(
    harness.providerRegistry.get("openai", readRuntimeConfig()).apiKey,
    savedCredential,
  );

  const wrongCsrf = await request(harness, endpoint, {
    method: "POST",
    body,
    csrf: "wrong",
  });
  assert.equal(wrongCsrf.status, 400);

  const protectedDelete = await request(
    harness,
    "/api/providers/openai/credential",
    {
      method: "DELETE",
      csrf: false,
    },
  );
  assert.equal(protectedDelete.status, 403);

  const providerTestWithoutCsrf = await request(
    harness,
    "/api/providers/openai/test",
    {
      method: "POST",
      body: {},
      csrf: false,
    },
  );
  assert.equal(providerTestWithoutCsrf.status, 403);
  assert.equal(harness.providerRequests.length, 0);

  const validMutation = await request(harness, endpoint, {
    method: "POST",
    body,
  });
  assert.equal(validMutation.status, 200);
});

test("HTTP rejects duplicate and unexpected security header values", async (context) => {
  const harness = await createHarness(context);
  const origin = `http://127.0.0.1:${harness.port}`;
  const host = `127.0.0.1:${harness.port}`;

  for (const rawHeaders of [
    [`Host: ${host}`, `Host: ${host}`],
    [
      `Host: ${host}`,
      `Origin: ${origin}`,
      `Origin: ${origin}`,
      "X-COE-CSRF: 1",
    ],
    [`Host: ${host}`, `Origin: ${origin}`, "X-COE-CSRF: 1", "X-COE-CSRF: 1"],
    [`Host: ${host}`, `Origin: ${origin}`, "X-COE-CSRF: unexpected"],
  ]) {
    const response = await rawRequest(
      harness.port,
      "/api/providers/openai",
      rawHeaders,
    );
    assert.equal(response.status, 400, rawHeaders.join("\n"));
  }

  const unexpectedCsrfOnRead = await rawRequest(harness.port, "/api/config", [
    `Host: ${host}`,
    "X-COE-CSRF: unexpected",
  ]);
  assert.equal(unexpectedCsrfOnRead.status, 400);
});

test("seat binding updates require the same Origin and CSRF checks", async (context) => {
  const harness = await createHarness(context);
  const bindings = ["gpt", "claude", "grok", "judge"].map((seatId) => ({
    seatId,
    providerId: "openai",
    modelId: "fixture-model",
  }));

  const rejected = await request(harness, "/api/seats", {
    method: "PUT",
    body: { bindings },
    origin: "http://attacker.example",
  });
  assert.equal(rejected.status, 400);
  assert.equal(harness.seatBindings.getBindings().length, 0);

  const accepted = await request(harness, "/api/seats", {
    method: "PUT",
    body: { bindings },
  });
  assert.equal(accepted.status, 200);
  assert.equal(harness.seatBindings.getBindings().length, 4);
});

test("seat binding updates reject a missing or duplicate mandatory Judge", async (context) => {
  const harness = await createHarness(context);
  const threeSeats = ["gpt", "claude", "grok"].map((seatId) => ({ seatId, providerId: "openai", modelId: "fixture-model" }));
  const missing = await request(harness, "/api/seats", { method: "PUT", body: { bindings: threeSeats } });
  assert.equal(missing.status, 400);
  const withJudge = [...threeSeats, { seatId: "judge", providerId: "openai", modelId: "fixture-model" }];
  const duplicate = await request(harness, "/api/seats", { method: "PUT", body: { bindings: [...withJudge, { ...withJudge[3] }] } });
  assert.equal(duplicate.status, 400);
  assert.equal(harness.seatBindings.getBindings().length, 0);
});

test("seat binding save keeps a model that left the catalog and rejects a new unknown model", async (context) => {
  const harness = await createHarness(context);
  const kept = ["gpt", "claude", "grok", "judge"].map((seatId) => ({
    seatId,
    providerId: "openai",
    modelId: "fixture-model",
  }));
  const saved = await request(harness, "/api/seats", { method: "PUT", body: { bindings: kept } });
  assert.equal(saved.status, 200);

  await harness.providerRegistry.updateModels("openai", ["replacement-model"]);
  const moved = kept.map((binding) =>
    binding.seatId === "gpt" ? binding : { ...binding, modelId: "replacement-model" },
  );
  const keptMissing = await request(harness, "/api/seats", { method: "PUT", body: { bindings: moved } });
  assert.equal(keptMissing.status, 200);
  assert.equal(
    harness.seatBindings.getBindings().find((item) => item.seatId === "gpt")?.modelId,
    "fixture-model",
  );

  const rejected = await request(harness, "/api/seats", {
    method: "PUT",
    body: {
      bindings: moved.map((binding) =>
        binding.seatId === "gpt" ? { ...binding, modelId: "not-in-catalog" } : binding,
      ),
    },
  });
  assert.equal(rejected.status, 400);
  assert.match(String(rejected.body.message), /Architect/);
  assert.equal(
    harness.seatBindings.getBindings().find((item) => item.seatId === "gpt")?.modelId,
    "fixture-model",
  );
});

test("live seat binding save permits only explicit OpenRouter free-tier models", async (context) => {
  const harness = await createHarness(context, { providerMode: "live" });
  const models = [
    "nvidia/nemotron-3.5-lightning:free",
    "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
    "nvidia/nemotron-3.5-super-vl:free",
    "recursive/flint-v1.1:free",
  ];
  await harness.providerRegistry.save("openrouter", {
    apiKey: savedCredential,
    endpoint: harness.providerEndpoint,
  });
  await harness.providerRegistry.updateModels("openrouter", models);
  const freeBindings = ["gpt", "claude", "grok", "judge"].map((seatId, index) => ({
    seatId,
    providerId: "openrouter",
    modelId: models[index],
  }));

  const accepted = await request(harness, "/api/seats", {
    method: "PUT",
    body: { bindings: freeBindings },
  });
  assert.equal(accepted.status, 200);
  assert.equal(harness.seatBindings.getBindings().length, 4);

  const rejected = await request(harness, "/api/seats", {
    method: "PUT",
    body: {
      bindings: freeBindings.map((binding) =>
        binding.seatId === "gpt"
          ? { ...binding, providerId: "openai", modelId: "fixture-model" }
          : binding,
      ),
    },
  });
  assert.equal(rejected.status, 400);
  assert.match(String(rejected.body.message), /only permits OpenRouter :free/);
  assert.equal(
    harness.seatBindings.getBindings().find((binding) => binding.seatId === "gpt")?.modelId,
    models[0],
  );
});

test("WebSocket replay and live delivery omit private Council events", async (context) => {
  const harness = await createHarness(context);
  const run = harness.store.createRun({
    question: "Verify websocket private event filtering",
    context: "",
    research: false,
    lens: "general",
    mode: "mock"
  });
  await harness.store.appendEvent(run.runId, {
    type: "collaboration.seat.private.recorded",
    agentId: "gpt",
    payload: { note: { noteId: "private_seat_ws_0001", scopeId: "scope_ws_private_0001", seatId: "gpt", kind: "scratch", body: "PRIVATE_SEAT_WS_SENTINEL", draft: null, createdAt: new Date().toISOString() } }
  });
  await harness.store.appendEvent(run.runId, {
    type: "collaboration.council.judge.private.recorded",
    payload: { note: { noteId: "private_judge_ws_0001", scopeId: "scope_ws_private_0001", kind: "observation", body: "PRIVATE_JUDGE_WS_SENTINEL", createdAt: new Date().toISOString() } }
  });
  await harness.store.appendEvent(run.runId, {
    type: "collaboration.artifact.capture_failed",
    payload: { scopeId: "scope_ws_public_12345678", reason: "Public event fixture." }
  });
  const socket = new WebSocket("ws://127.0.0.1:" + harness.port + "/ws", {
    origin: "http://127.0.0.1:" + harness.port
  });
  await once(socket, "open");
  const received: string[] = [];
  socket.on("message", (raw) => received.push(raw.toString()));
  socket.send(JSON.stringify({ type: "subscribe", runId: run.runId }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(received.some((raw) => raw.includes("PRIVATE_SEAT_WS_SENTINEL")), false);
  assert.equal(received.some((raw) => raw.includes("PRIVATE_JUDGE_WS_SENTINEL")), false);
  assert.equal(received.some((raw) => raw.includes("scope_ws_public_12345678")), true);
  await harness.store.appendEvent(run.runId, {
    type: "collaboration.seat.private.recorded",
    agentId: "claude",
    payload: { note: { noteId: "private_seat_ws_0002", scopeId: "scope_ws_private_0001", seatId: "claude", kind: "scratch", body: "PRIVATE_LIVE_WS_SENTINEL", draft: null, createdAt: new Date().toISOString() } }
  });
  await harness.store.appendEvent(run.runId, {
    type: "collaboration.artifact.capture_failed",
    payload: { scopeId: "scope_ws_live_public_12345678", reason: "Live public event fixture." }
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(received.some((raw) => raw.includes("PRIVATE_LIVE_WS_SENTINEL")), false);
  assert.equal(received.some((raw) => raw.includes("scope_ws_live_public_12345678")), true);
  socket.close();
  await once(socket, "close");
});
test("WebSocket upgrades require a trusted local Origin", async (context) => {
  const harness = await createHarness(context);
  const url = `ws://127.0.0.1:${harness.port}/ws`;

  const valid = new WebSocket(url, {
    origin: `http://127.0.0.1:${harness.port}`,
  });
  await once(valid, "open");
  valid.close();
  await once(valid, "close");

  const localhost = new WebSocket(url, {
    origin: `http://localhost:${harness.port}`,
    headers: { Host: `localhost:${harness.port}` },
  });
  await once(localhost, "open");
  localhost.close();
  await once(localhost, "close");

  for (const origin of [`http://attacker.example:${harness.port}`, undefined]) {
    const socket = new WebSocket(url, origin ? { origin } : {});
    const opened = await new Promise<boolean>((resolve) => {
      socket.once("open", () => resolve(true));
      socket.once("error", () => resolve(false));
      socket.once("close", () => resolve(false));
    });
    if (opened) socket.close();
    assert.equal(opened, false, origin ?? "missing Origin");
  }

  const host = `127.0.0.1:${harness.port}`;
  const origin = `http://${host}`;
  for (const rawHeaders of [
    [`Host: ${host}`, `Host: ${host}`, `Origin: ${origin}`],
    [`Host: ${host}`, `Origin: ${origin}`, `Origin: ${origin}`],
    [`Host: ${host}`, `Origin: ${origin}`, "X-COE-CSRF: 1"],
  ]) {
    assert.equal(await rawWebSocketUpgrade(harness.port, rawHeaders), false);
  }
});

function runtimeConfig() {
  return {
    openAiKey: undefined,
    anthropicKey: undefined,
    xAiKey: undefined,
    ollamaUrl: "http://localhost:11434",
    openAiModel: "gpt-default",
    anthropicModel: "claude-default",
    xAiModel: "grok-default",
  };
}

async function createHarness(
  context: TestContext,
  configOverrides: Partial<ReturnType<typeof readRuntimeConfig>> = {},
  providerSource?: () => CouncilProvider[],
  projectExecutionRuntimeFactory?: (blackboard: RunStoreBlackboardAdapter, store: RunStore) => ReturnType<typeof createProjectExecutionRuntime>,
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-security-http-"));
  const providerRequests: Array<{
    url: string;
    authorization: string | undefined;
  }> = [];
  let providerStatus = 200;
  const providerServer = http.createServer((request, response) => {
    providerRequests.push({
      url: request.url ?? "",
      authorization: request.headers.authorization,
    });
    response.statusCode = providerStatus;
    response.end(
      providerStatus === 200
        ? JSON.stringify({ data: [{ id: "fixture-model" }] })
        : `Rejected request with ${request.headers.authorization ?? "no authorization"}`,
    );
  });
  const providerAddress = await listen(providerServer);
  const providerEndpoint = `http://127.0.0.1:${providerAddress.port}/v1`;

  const store = new RunStore(path.join(directory, "runs"));
  await store.initialize();
  const runtime = readRuntimeConfig();
  const config = {
    ...runtime,
    ...configOverrides,
    providerMode: configOverrides.providerMode ?? "mock",
    includeVoxis: false,
    voxisContext: false,
  };
  const council = new CouncilService(store, config, undefined, undefined, undefined, providerSource);
  const conversationStore = new ConversationStore(
    path.join(directory, "conversations"),
  );
  await conversationStore.initialize();
  const blackboard = new RunStoreBlackboardAdapter(store);
  const projectExecutionRuntime = projectExecutionRuntimeFactory?.(blackboard, store);
  const conversations = new ConversationService(
    conversationStore,
    council,
    createMockConversationCompleter(),
    store,
  );
  const evals = new EvalService(
    council,
    config,
    new EvalStore(path.join(directory, "evals")),
  );
  const providerRegistry = new ProviderRegistry(
    path.join(directory, "providers"),
    encryptionSecret,
  );
  await providerRegistry.initialize();
  await providerRegistry.save("openai", {
    apiKey: savedCredential,
    endpoint: providerEndpoint,
  });
  await providerRegistry.updateModels("openai", ["fixture-model"]);
  const seatBindings = new SeatBindingStore(path.join(directory, "settings"));
  await seatBindings.initialize();
  const server = http.createServer(
    createApp({
      council,
      store,
      config,
      evals,
      conversations,
      providerRegistry,
      seatBindings,
      blackboard,
      sessionBlackboard: blackboard,
      projectExecutionRuntime,
    }),
  );
  attachCouncilWebSocket(server, store);
  const address = await listen(server);

  context.after(async () => {
    await closeServer(server);
    await closeServer(providerServer);
    await rm(directory, { recursive: true, force: true });
  });

  return {
    base: `http://127.0.0.1:${address.port}`,
    port: address.port,
    providerRequests,
    providerRegistry,
    providerEndpoint,
    runtime: config,
    store,
    seatBindings,
    set providerStatus(status: number) {
      providerStatus = status;
    },
  };
}

async function request(
  harness: { base: string; port: number },
  pathname: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
    host?: string;
    origin?: string;
    omitOrigin?: boolean;
    csrf?: boolean | string;
    authorization?: string;
  } = {},
) {
  const host = options.host ?? `127.0.0.1:${harness.port}`;
  const headers: Record<string, string> = { Host: host };
  if (!options.omitOrigin) headers.Origin = options.origin ?? `http://${host}`;
  if (options.csrf !== false)
    headers["X-COE-CSRF"] =
      typeof options.csrf === "string" ? options.csrf : "1";
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.authorization) headers.Authorization = options.authorization;
  if (options.cookie) headers.Cookie = options.cookie;
  const url = new URL(pathname, harness.base);
  const result = await new Promise<{ status: number; raw: string; setCookie?: string }>(
    (resolve, reject) => {
      const request = http.request(
        {
          hostname: "127.0.0.1",
          port: url.port,
          path: `${url.pathname}${url.search}`,
          method: options.method ?? "GET",
          headers,
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () =>
            resolve({
              status: response.statusCode ?? 0,
              raw: Buffer.concat(chunks).toString("utf8"),
              setCookie: response.headers["set-cookie"]?.[0],
            }),
          );
        },
      );
      request.on("error", reject);
      if (options.body !== undefined)
        request.write(JSON.stringify(options.body));
      request.end();
    },
  );
  let body: Record<string, unknown> = {};
  if (result.raw.startsWith("{"))
    body = JSON.parse(result.raw) as Record<string, unknown>;
  return { ...result, body };
}

async function rawRequest(
  port: number,
  pathname: string,
  headers: string[],
): Promise<{ status: number; raw: string }> {
  const response = await rawHttpExchange(
    port,
    [
      `POST ${pathname} HTTP/1.1`,
      ...headers,
      "Content-Type: application/json",
      "Content-Length: 2",
      "Connection: close",
      "",
      "{}",
    ].join("\r\n"),
  );
  const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(response)?.[1] ?? 0);
  return { status, raw: response };
}

async function rawWebSocketUpgrade(
  port: number,
  headers: string[],
): Promise<boolean> {
  const response = await rawHttpExchange(
    port,
    [
      "GET /ws HTTP/1.1",
      ...headers,
      "Upgrade: websocket",
      "Connection: Upgrade",
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
      "Sec-WebSocket-Version: 13",
      "",
      "",
    ].join("\r\n"),
  );
  return response.startsWith("HTTP/1.1 101");
}

function rawHttpExchange(port: number, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = net.connect(port, "127.0.0.1", () => socket.write(request));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    socket.on("close", () => {
      if (!chunks.length) resolve("");
    });
    socket.on("error", reject);
  });
}

async function listen(
  server: http.Server,
): Promise<{ server: http.Server; port: number }> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing test server address.");
  return { server, port: address.port };
}

async function closeServer(server: http.Server): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}