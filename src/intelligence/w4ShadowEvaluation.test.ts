import test from "node:test";
import assert from "node:assert/strict";
import { runW4ProviderShadowEvaluation } from "./w4ShadowEvaluation.js";
import type { CouncilProvider } from "../providers/types.js";

function fakeProvider(agentId: "gpt" | "claude" | "grok"): CouncilProvider {
  let calls = 0;
  return {
    agentId,
    providerName: "test",
    modelName: `test-${agentId}`,
    endpoint: "test",
    mode: "mock",
    async propose() { throw new Error("not used"); },
    async critique() { throw new Error("not used"); },
    async synthesize() { throw new Error("not used"); },
    async respond(prompt) {
      calls += 1;
      assert.match(prompt, /W4\.6 ISOLATED SHADOW EVALUATION/);
      assert.match(prompt, new RegExp(`Stage: ${calls === 1 ? "independent" : "challenge"}`));
      return JSON.stringify({
        summary: `${agentId} pass ${calls}: bounded analysis`,
        findings: [`${agentId} finding ${calls}`],
        challenges: calls === 2 ? [`${agentId} challenge`] : [],
        uncertainty: ["Needs validation"]
      });
    }
  };
}

test("W4.6 shadow harness executes exactly two bounded stages across three seats", async () => {
  const report = await runW4ProviderShadowEvaluation({
    evaluationId: "w4-shadow-test",
    question: "How should a bounded shadow evaluation be validated?",
    providers: [fakeProvider("gpt"), fakeProvider("claude"), fakeProvider("grok")],
    now: (() => { let value = 1000; return () => value += 10; })()
  });
  assert.equal(report.callsPlanned, 6);
  assert.equal(report.callsCompleted, 6);
  assert.equal(report.metrics.schemaValidCalls, 6);
  assert.equal(report.metrics.completedSeatStages, 6);
  assert.equal(report.metrics.completionRate, 1);
  assert.equal(report.invariants.noFourthSeat, true);
  assert.equal(report.invariants.helperParticipated, false);
  assert.equal(report.invariants.formalVote, false);
  assert.equal(report.invariants.voxisMutation, false);
  assert.equal(report.results.filter((item) => item.stage === "challenge").length, 3);
});

test("W4.6 rejects missing, duplicate, or fourth-seat providers before calling them", async () => {
  const providers = [fakeProvider("gpt"), fakeProvider("claude"), fakeProvider("grok")];
  await assert.rejects(() => runW4ProviderShadowEvaluation({
    evaluationId: "bad-seats",
    question: "How should a bounded shadow evaluation be validated?",
    providers: [providers[0], providers[1], providers[1]]
  }), /exactly one provider/);
});

test("W4.6 treats provider output as untrusted and rejects malformed schema", async () => {
  const providers = [fakeProvider("gpt"), fakeProvider("claude"), fakeProvider("grok")];
  providers[0].respond = async () => "not json";
  await assert.rejects(() => runW4ProviderShadowEvaluation({
    evaluationId: "bad-output",
    question: "How should a bounded shadow evaluation be validated?",
    providers
  }), /strict JSON\/schema validation/);
});

test("W4.6 propagates cancellation before the next provider call", async () => {
  const controller = new AbortController();
  const providers = [fakeProvider("gpt"), fakeProvider("claude"), fakeProvider("grok")];
  providers[0].respond = async (_prompt, signal) => {
    controller.abort();
    assert.ok(signal);
    return JSON.stringify({ summary: "done", findings: ["one"], challenges: [], uncertainty: [] });
  };
  await assert.rejects(() => runW4ProviderShadowEvaluation({
    evaluationId: "cancelled",
    question: "How should a bounded shadow evaluation be validated?",
    providers,
    signal: controller.signal
  }), { name: "AbortError" });
});

test("W4.6 aborts an in-flight provider that does not settle on its own", async () => {
  const controller = new AbortController();
  const providers = [fakeProvider("gpt"), fakeProvider("claude"), fakeProvider("grok")];
  providers[0].respond = async (_prompt, signal) => await new Promise<string>((_resolve, reject) => {
    signal?.addEventListener("abort", () => {
      const error = new Error("provider aborted");
      error.name = "AbortError";
      reject(error);
    }, { once: true });
  });
  const pending = runW4ProviderShadowEvaluation({
    evaluationId: "in-flight-cancel",
    question: "How should a bounded shadow evaluation be validated?",
    providers,
    signal: controller.signal
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort();
  await assert.rejects(() => pending, { name: "AbortError" });
});
