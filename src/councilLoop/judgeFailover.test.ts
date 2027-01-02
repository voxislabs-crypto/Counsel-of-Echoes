import assert from "node:assert/strict";
import test from "node:test";
import type { RuntimeConfig } from "../providers/index.js";
import type { ProviderRegistry } from "../providers/registry.js";
import type { SeatBinding } from "../providers/seatBindings.js";
import { createSeatSpeaker } from "./seatCall.js";
import { CouncilLoop } from "./session.js";
import type { SeatSpeaker } from "./types.js";

const QUESTION = "Choose a safe implementation approach for the shared service.";

const ASK_USER_DECISION = '{"done":false,"inject":"","decision":{"action":"ask_user","reason":"The user should weigh in.","confidence":0.9,"evidence":{"turnIds":[],"providerCallIds":[],"hostFactsUsed":true}}}';
const CONCLUDE_DECISION = '{"done":false,"inject":"","decision":{"action":"conclude","reason":"The bounded test deliberation is complete.","confidence":0.9,"targetSeat":null,"branchObjective":null,"workflow":null,"workflowObjective":null,"requiresUserConfirmation":false,"evidence":{"turnIds":[],"providerCallIds":[],"hostFactsUsed":true}}}';

type JudgeCall = { providerId: string; modelId: string; prompt: string };
type JudgeOutcome =
  | { kind: "response"; content: string }
  | { kind: "status"; status: number; body?: string }
  | { kind: "error"; error: unknown };

function response(content: string): JudgeOutcome {
  return { kind: "response", content };
}

function status(code: number): JudgeOutcome {
  return { kind: "status", status: code, body: "provider request rejected" };
}

function connectionTimeout(): JudgeOutcome {
  const cause = Object.assign(new Error("Connect Timeout Error"), { code: "UND_ERR_CONNECT_TIMEOUT" });
  return { kind: "error", error: new TypeError("fetch failed", { cause }) };
}

function seatReply(prompt: string): string {
  if (prompt.includes("short opening") || prompt.includes("You have the floor.")) {
    return "text: A bounded contribution from this seat.\nstance: hold\nconfidence: 60";
  }
  if (prompt.includes("Submit a bid only.")) {
    return JSON.stringify({ move: "ask_user", replyTo: "question", urgency: 8, why: "The user should decide." });
  }
  return [
    "Points of agreement: The implementation must stay bounded.",
    "Remaining differences: None recorded.",
    "Unresolved objections or open branches: None recorded.",
    "What would be required to settle them: Confirm the approach.",
    "Want to keep going?"
  ].join("\n");
}

function makeHarness(options: {
  fallback?: boolean;
  judge: (call: JudgeCall) => JudgeOutcome | Promise<JudgeOutcome>;
}) {
  const calls: JudgeCall[] = [];
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const judgeBinding: SeatBinding = {
    seatId: "judge",
    providerId: "openai",
    modelId: "primary-model",
    ...(options.fallback
      ? { fallback: { providerId: "openrouter" as const, modelId: "fallback-model" } }
      : {})
  };
  const bindings: SeatBinding[] = [
    { seatId: "gpt", providerId: "openrouter", modelId: "test/architect" },
    { seatId: "claude", providerId: "openrouter", modelId: "test/contrarian" },
    { seatId: "grok", providerId: "openrouter", modelId: "test/catalyst" },
    judgeBinding
  ];
  const registry = {
    get: (providerId: string) => ({
      enabled: true,
      endpoint: `https://${providerId}.test/v1`,
      apiKey: `key-${providerId}`
    })
  } as unknown as ProviderRegistry;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const providerId = ["openai", "openrouter"].find((id) => url.startsWith(`https://${id}.test/v1`)) ?? "unknown";
    const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string; messages?: Array<{ content?: string }> };
    const call: JudgeCall = {
      providerId,
      modelId: body.model ?? "",
      prompt: body.messages?.at(-1)?.content ?? ""
    };
    calls.push(call);
    const outcome = await options.judge(call);
    if (outcome.kind === "error") throw outcome.error;
    if (outcome.kind === "status") {
      return new Response(outcome.body ?? "", { status: outcome.status });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: outcome.content } }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };
  const engine = createSeatSpeaker({} as RuntimeConfig, registry, bindings, fetchImpl);
  const speaker: SeatSpeaker = {
    providerAssignments: engine.providerAssignments,
    async complete(_seat, prompt) {
      return seatReply(prompt);
    },
    async judge(prompt, hooks) {
      return engine.judge!(prompt, hooks);
    }
  };
  const loop = new CouncilLoop(speaker, "judge-failover-test", async (type, payload) => {
    events.push({ type, payload });
  });
  return { loop, calls, events };
}

function judgeTelemetry(loop: CouncilLoop) {
  return (loop.snapshot().providerCallTelemetry ?? []).filter((call) => call.seatId === "judge");
}

function judgeEvents(events: Array<{ type: string; payload: Record<string, unknown> }>) {
  return events
    .filter((event) => event.type === "collaboration.council.provider.call.recorded" && event.payload.seatId === "judge")
    .map((event) => event.payload);
}

function until(check: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    let tries = 0;
    const step = () => {
      if (check()) {
        resolve();
        return;
      }
      if (tries >= 100) {
        reject(new Error("timed out waiting for the council loop"));
        return;
      }
      tries += 1;
      setImmediate(step);
    };
    step();
  });
}

test("Judge failover: primary success never calls the configured fallback", async () => {
  const { loop, calls, events } = makeHarness({
    fallback: true,
    judge: () => response(ASK_USER_DECISION)
  });
  await loop.start(QUESTION);
  assert.equal(loop.status, "paused");
  assert.equal(loop.judgeDecision?.action, "ask_user");
  assert.deepEqual(calls.map((call) => `${call.providerId}/${call.modelId}`), ["openai/primary-model"]);

  const telemetry = judgeTelemetry(loop);
  const completed = telemetry.filter((call) => call.status === "completed");
  assert.equal(completed.length, 1);
  assert.equal(completed[0]?.attempt, 1);
  assert.equal(completed[0]?.providerId, "openai");
  assert.equal(completed[0]?.modelId, "primary-model");
  assert.equal(completed[0]?.retryOfCallId, null);
  assert.equal(telemetry.some((call) => call.modelId === "fallback-model"), false);
  assert.equal(judgeEvents(events).some((event) => event.modelId === "fallback-model"), false);
});

test("Judge failover: retryable HTTP 503 on the primary falls back, succeeds, and records both attempts", async () => {
  const { loop, calls, events } = makeHarness({
    fallback: true,
    judge: (call) => call.providerId === "openai" ? status(503) : response(ASK_USER_DECISION)
  });
  await loop.start(QUESTION);
  assert.equal(loop.status, "paused");
  assert.equal(loop.judgeDecision?.action, "ask_user");
  assert.deepEqual(calls.map((call) => `${call.providerId}/${call.modelId}`), [
    "openai/primary-model",
    "openrouter/fallback-model"
  ]);

  const telemetry = judgeTelemetry(loop);
  const failedPrimary = telemetry.find((call) => call.status === "failed" && call.attempt === 1);
  assert.ok(failedPrimary);
  assert.equal(failedPrimary.providerId, "openai");
  assert.equal(failedPrimary.modelId, "primary-model");
  assert.equal(failedPrimary.errorCode, "HTTP_503");
  assert.equal(failedPrimary.errorName, "Error");
  assert.equal(failedPrimary.retryOfCallId, null);

  const completedFallback = telemetry.find((call) => call.status === "completed" && call.attempt === 2);
  assert.ok(completedFallback);
  assert.equal(completedFallback.providerId, "openrouter");
  assert.equal(completedFallback.modelId, "fallback-model");
  assert.equal(completedFallback.retryOfCallId, failedPrimary.callId);
  assert.equal(telemetry.some((call) => call.attempt === 3), false);

  const recorded = judgeEvents(events);
  const recordedPrimary = recorded.find((event) => event.status === "failed" && event.attempt === 1);
  const recordedFallback = recorded.find((event) => event.status === "completed" && event.attempt === 2);
  assert.ok(recordedPrimary);
  assert.ok(recordedFallback);
  assert.equal(recordedFallback.retryOfCallId, recordedPrimary.callId);
  assert.equal(recordedFallback.providerId, "openrouter");
  assert.equal(recordedFallback.modelId, "fallback-model");
  assert.equal(recordedFallback.errorName, null);
  assert.equal(recordedFallback.errorCode, null);
});

test("Judge failover: a retryable connection failure on the aside path uses the fallback and records both attempts", async () => {
  const { loop, calls, events } = makeHarness({
    fallback: true,
    judge: (call) => {
      if (call.prompt.includes("LATEST USER MESSAGE:")) {
        return call.providerId === "openai" ? connectionTimeout() : response(CONCLUDE_DECISION);
      }
      return response(ASK_USER_DECISION);
    }
  });
  await loop.start(QUESTION);
  assert.equal(loop.status, "paused");
  assert.equal(calls.length, 1);

  loop.receiveUser("What did the Architect mean?");
  await until(() => loop.status === "stopped");
  assert.match(loop.stopReasonText ?? "", /bounded test deliberation is complete/);
  assert.deepEqual(calls.map((call) => `${call.providerId}/${call.modelId}`), [
    "openai/primary-model",
    "openai/primary-model",
    "openrouter/fallback-model"
  ]);

  const telemetry = judgeTelemetry(loop);
  const failedPrimary = telemetry.find((call) => call.status === "failed" && call.providerId === "openai");
  assert.ok(failedPrimary);
  assert.equal(failedPrimary.attempt, 1);
  assert.equal(failedPrimary.errorCode, "UND_ERR_CONNECT_TIMEOUT");
  const fallbackAttempts = telemetry.filter((call) => call.attempt === 2);
  assert.ok(fallbackAttempts.some((call) => call.status === "started"));
  const completedFallback = fallbackAttempts.find((call) => call.status === "completed");
  assert.ok(completedFallback);
  assert.equal(completedFallback.providerId, "openrouter");
  assert.equal(completedFallback.modelId, "fallback-model");
  assert.equal(completedFallback.retryOfCallId, failedPrimary.callId);
  assert.ok(fallbackAttempts.every((call) => call.retryOfCallId === failedPrimary.callId));

  const recorded = judgeEvents(events);
  const recordedFallback = recorded.filter((event) => event.attempt === 2);
  assert.ok(recordedFallback.length >= 2);
  assert.ok(recordedFallback.every((event) => event.retryOfCallId === failedPrimary.callId));
  assert.equal(recordedFallback.some((event) => event.status === "completed" && event.providerId === "openrouter" && event.modelId === "fallback-model"), true);
});

test("Judge failover: HTTP 401 and 403 authentication failures never call the fallback and fail the run", async () => {
  for (const authStatus of [401, 403]) {
    const { loop, calls, events } = makeHarness({
      fallback: true,
      judge: () => status(authStatus)
    });
    await assert.rejects(loop.start(QUESTION), /Mandatory Judge supervisory observation failed/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.providerId, "openai");
    assert.equal(calls[0]?.modelId, "primary-model");

    const telemetry = judgeTelemetry(loop);
    assert.equal(telemetry.some((call) => call.attempt === 2), false);
    const failed = telemetry.find((call) => call.status === "failed");
    assert.ok(failed);
    assert.equal(failed.providerId, "openai");
    assert.equal(failed.modelId, "primary-model");
    assert.equal(failed.errorCode, `HTTP_${authStatus}`);
    assert.equal(judgeEvents(events).some((event) => event.attempt === 2), false);
  }
});

test("Judge failover: when both primary and fallback fail the terminal Judge failure records both attempts", async () => {
  const { loop, calls, events } = makeHarness({
    fallback: true,
    judge: (call) => call.providerId === "openai" ? status(503) : status(502)
  });
  await assert.rejects(loop.start(QUESTION), /Mandatory Judge supervisory observation failed/);
  assert.deepEqual(calls.map((call) => `${call.providerId}/${call.modelId}`), [
    "openai/primary-model",
    "openrouter/fallback-model"
  ]);

  const telemetry = judgeTelemetry(loop);
  const failedPrimary = telemetry.find((call) => call.attempt === 1 && call.status === "failed");
  const failedFallback = telemetry.find((call) => call.attempt === 2 && call.status === "failed");
  assert.ok(failedPrimary);
  assert.ok(failedFallback);
  assert.equal(failedPrimary.providerId, "openai");
  assert.equal(failedPrimary.modelId, "primary-model");
  assert.equal(failedPrimary.errorCode, "HTTP_503");
  assert.equal(failedFallback.providerId, "openrouter");
  assert.equal(failedFallback.modelId, "fallback-model");
  assert.equal(failedFallback.errorCode, "HTTP_502");
  assert.equal(failedFallback.retryOfCallId, failedPrimary.callId);
  assert.equal(telemetry.some((call) => call.attempt === 3), false);

  const recorded = judgeEvents(events);
  const recordedPrimary = recorded.find((event) => event.attempt === 1 && event.status === "failed");
  const recordedFallback = recorded.find((event) => event.attempt === 2 && event.status === "failed");
  assert.ok(recordedPrimary);
  assert.ok(recordedFallback);
  assert.equal(recordedFallback.retryOfCallId, recordedPrimary.callId);
  assert.equal(recordedFallback.providerId, "openrouter");
  assert.equal(recordedFallback.modelId, "fallback-model");
  assert.equal(recordedFallback.errorCode, "HTTP_502");
});

test("Judge failover: without a configured fallback, a primary failure remains a single-shot terminal failure", async () => {
  const { loop, calls, events } = makeHarness({
    judge: () => status(503)
  });
  await assert.rejects(loop.start(QUESTION), /Mandatory Judge supervisory observation failed/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.providerId, "openai");
  assert.equal(calls[0]?.modelId, "primary-model");

  const telemetry = judgeTelemetry(loop);
  const failed = telemetry.filter((call) => call.status === "failed");
  assert.equal(failed.length, 1);
  assert.equal(failed[0]?.attempt, 1);
  assert.equal(failed[0]?.providerId, "openai");
  assert.equal(failed[0]?.modelId, "primary-model");
  assert.equal(failed[0]?.errorCode, "HTTP_503");
  assert.equal(failed[0]?.retryOfCallId, null);
  assert.equal(telemetry.some((call) => call.attempt === 2), false);
  assert.equal(judgeEvents(events).some((event) => event.attempt === 2), false);
});

test("Judge failover: non-Judge bindings ignore their fallback", async () => {
  const calls: string[] = [];
  const bindings: SeatBinding[] = [
    {
      seatId: "gpt",
      providerId: "openai",
      modelId: "architect-primary",
      fallback: { providerId: "openrouter", modelId: "architect-fallback" }
    },
    { seatId: "claude", providerId: "openrouter", modelId: "test/contrarian" },
    { seatId: "grok", providerId: "openrouter", modelId: "test/catalyst" },
    { seatId: "judge", providerId: "openai", modelId: "judge-primary" }
  ];
  const registry = {
    get: (providerId: string) => ({
      enabled: true,
      endpoint: `https://${providerId}.test/v1`,
      apiKey: `key-${providerId}`
    })
  } as unknown as ProviderRegistry;
  const fetchImpl: typeof fetch = async (input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
    calls.push(String(body.model ?? ""));
    return new Response("unavailable", { status: 503 });
  };
  const speaker = createSeatSpeaker({} as RuntimeConfig, registry, bindings, fetchImpl);
  await assert.rejects(speaker.complete("model_a", "Architect task"), /request failed with 503/);
  assert.deepEqual(calls, ["architect-primary"]);
});


test("host boundary finishes before a completely unavailable Judge primary and fallback can fail the run", async () => {
  const { loop, calls, events } = makeHarness({
    fallback: true,
    judge: (call) => call.providerId === "openai" ? status(503) : status(502)
  });
  // Model a restored/continued run whose one permitted non-opening seat turn is
  // already in the authoritative transcript when the next observation is due.
  loop.transcript.push({
    id: "t-boundary-satisfied",
    seat: "model_a",
    text: "The bounded implementation recommendation is complete.",
    stance: "hold",
    confidence: 80,
    move: "extend",
    replyTo: "question",
    urgency: 8
  });

  await loop.start("Stop after one non-opening seat turn.");

  assert.equal(loop.status, "stopped");
  assert.match(loop.stopReasonText ?? "", /Host stopping boundary satisfied/i);
  assert.equal(loop.error, undefined);
  assert.equal(calls.length, 0, "the host must not call either unavailable Judge provider");
  assert.equal(events.some((event) => event.type === "council.loop.failed"), false);
  const boundary = events.find((event) => event.type === "council.loop.boundary.enforced");
  assert.ok(boundary, "the host boundary path must be recorded");
  assert.equal(boundary.payload.stage, "deliberation_observer");
  assert.equal(boundary.payload.judgeAction, null);
  assert.equal(boundary.payload.judgeReason, null);
  assert.equal(events.some((event) => event.type === "council.loop.completed"), true);
});


test("bounded run reaches its one permitted seat turn without waiting on a failed or slow Judge", async () => {
  const { loop, calls, events } = makeHarness({
    fallback: true,
    judge: (call) => call.providerId === "openai" ? status(503) : status(502)
  });

  await loop.start("Stop after one non-opening seat turn.");

  assert.equal(loop.status, "stopped");
  assert.match(loop.stopReasonText ?? "", /Host stopping boundary satisfied/i);
  const nonOpening = loop.transcript.filter(turn => turn.seat !== "user" && turn.move !== "opening");
  assert.equal(nonOpening.length, 1);
  const completedSeatCalls = new Set((loop.snapshot().providerCallTelemetry ?? [])
    .filter(call => call.seatId !== "judge" && call.status === "completed")
    .map(call => call.callId));
  assert.equal(completedSeatCalls.size, 8, "three openings, three initial bids, one speaking turn, and one report; no follow-up bids");
  assert.equal(calls.length, 0, "the bounded host contract must not wait for either Judge provider");
  assert.equal(events.some(event => event.type === "council.loop.failed"), false);
  const boundary = events.find(event => event.type === "council.loop.boundary.enforced");
  assert.ok(boundary);
  assert.equal(boundary.payload.nonOpeningSeatTurns, 1);
  assert.equal(boundary.payload.stage, "deliberation_observer");
});
