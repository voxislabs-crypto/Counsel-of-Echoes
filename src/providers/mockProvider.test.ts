import assert from "node:assert/strict";
import test from "node:test";
import { MockProvider } from "./mockProvider.js";
import { projectExecutionGraphDraftSchema } from "../intelligence/projectExecutionGraphDraft.js";

test("mock planner returns a deterministic bounded graph draft", async () => {
  const provider = new MockProvider("claude");
  const objective = "Build a small runnable project review workflow.";
  const prompt = [
    "Task: convert the completed three-seat Council planning session into a proposed Project Execution Graph draft.",
    "Council planning evidence:",
    JSON.stringify({ objective })
  ].join("\n\n");

  const raw = await provider.respond(prompt);
  const draft = projectExecutionGraphDraftSchema.parse(JSON.parse(raw));

  assert.equal(draft.objective, objective);
  assert.equal(draft.phases.length, 1);
  assert.equal(draft.tasks.length, 1);
  assert.equal(draft.tasks[0]?.recommendedTarget, "council");
  assert.deepEqual(draft.blockingClarifications, []);
});

test("mock provider does not turn ordinary raw-text requests into graph drafts", async () => {
  const provider = new MockProvider("gpt");
  assert.equal(
    await provider.respond("Write a normal response."),
    "Mock seats do not produce Council seat findings."
  );
});

test("mock planner honors cancellation", async () => {
  const provider = new MockProvider("grok");
  const controller = new AbortController();
  controller.abort(new Error("cancelled"));
  await assert.rejects(
    provider.respond("convert the completed three-seat Council planning session", controller.signal),
    /cancelled/
  );
});
