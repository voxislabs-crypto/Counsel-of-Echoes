import assert from "node:assert/strict";
import testCase from "node:test";
import {
  HelperCapabilityRegistry,
  createApprovedHelperCapabilityRegistry,
  approvedHelperBenchmarkEvidence,
  generateEdgeCaseTests,
  type HelperInferencePort,
  type HelperBenchmarkEvidence
} from "./helperCapabilities.js";

const evidence: HelperBenchmarkEvidence = approvedHelperBenchmarkEvidence;

testCase("helper registry admits only explicitly approved, human-reviewed evidence", () => {
  const registry = new HelperCapabilityRegistry();
  assert.throws(() => registry.admit({ ...evidence, approved: false }), /human-reviewed approval/);
  assert.throws(() => registry.admit({ ...evidence, reviewedByHuman: false }), /human review/);
  assert.throws(() => registry.admit({ ...evidence, tasksPassed: 0 }), /80%/);
  registry.admit(evidence);
  const copy = registry.get(evidence.modelId)!;
  copy.capabilities.splice(0);
  assert.equal(registry.get(evidence.modelId)?.capabilities.length, 1);
});

testCase("owner-approved registry admits only Qwen test_generation", () => {
  const registry = createApprovedHelperCapabilityRegistry();
  assert.deepEqual(registry.list().map((entry) => ({
    modelId: entry.modelId,
    capabilities: entry.capabilities,
    tasksRun: entry.tasksRun,
    tasksPassed: entry.tasksPassed,
    approved: entry.approved,
    reviewedByHuman: entry.reviewedByHuman
  })), [{
    modelId: "qwen2.5-coder:1.5b",
    capabilities: ["test_generation"],
    tasksRun: 1,
    tasksPassed: 1,
    approved: true,
    reviewedByHuman: true
  }]);
  assert.equal(registry.get("granite3.1-moe:1b"), null);
  assert.equal(registry.get("deepseek-coder:1.3b"), null);
});

testCase("helper adapter runs one bounded operation and returns no seat or vote", async () => {
  const registry = new HelperCapabilityRegistry();
  registry.admit(evidence);
  let calls = 0;
  const inference: HelperInferencePort = {
    async generate(input) {
      calls++;
      assert.equal(input.modelId, evidence.modelId);
      assert.equal(input.maxOutputTokens, 500);
      assert.equal(input.format, "json");
      return JSON.stringify({ cases: [
        { n: 0, arrayLength: 4, expectedOutputLength: 0 },
        { n: 2, arrayLength: 4, expectedOutputLength: 2 },
        { n: 8, arrayLength: 4, expectedOutputLength: 4 },
        { n: -1, arrayLength: 4, expectedOutputLength: 0 }
      ] });
    }
  };
  const result = await generateEdgeCaseTests({
    modelId: evidence.modelId,
    prompt: "Generate edge cases.",
    registry,
    inference
  });
  assert.equal(calls, 1);
  assert.equal(result.cases.length, 4);
  assert.equal(result.nonVoting, true);
  assert.equal(result.seatId, null);
  assert.equal(result.usedForSynthesis, false);
});

testCase("helper adapter refuses unverified models, malformed output, and invalid semantics", async () => {
  const registry = new HelperCapabilityRegistry();
  const inference: HelperInferencePort = { async generate() { return "not-json"; } };
  await assert.rejects(generateEdgeCaseTests({
    modelId: evidence.modelId,
    prompt: "Generate tests.",
    registry,
    inference
  }), /no admitted/);
  registry.admit(evidence);
  await assert.rejects(generateEdgeCaseTests({
    modelId: evidence.modelId,
    prompt: "Generate tests.",
    registry,
    inference
  }), /valid JSON/);
  await assert.rejects(generateEdgeCaseTests({
    modelId: evidence.modelId,
    prompt: "Generate tests.",
    registry,
    inference: { async generate() {
      return JSON.stringify({ cases: [{ n: 5, arrayLength: 3, expectedOutputLength: 1 }] });
    } }
  }), /first-N array semantics/);
});

testCase("helper adapter honors cancellation and enforces hard timeout bounds", async () => {
  const registry = new HelperCapabilityRegistry();
  registry.admit(evidence);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(generateEdgeCaseTests({
    modelId: evidence.modelId,
    prompt: "Generate tests.",
    registry,
    signal: controller.signal,
    inference: { async generate() { throw new Error("must not run"); } }
  }), { name: "AbortError" });
  await assert.rejects(generateEdgeCaseTests({
    modelId: evidence.modelId,
    prompt: "Generate tests.",
    registry,
    timeoutMs: 99999,
    inference: { async generate() { return ""; } }
  }), /timeout/);
});
