import assert from "node:assert/strict";
import test from "node:test";
import { assembleDeliberationInput, classifyDeliberation } from "./deliberation.js";

test("deliberation context is bounded and does not enable research", () => {
  const input = assembleDeliberationInput({
    question: "Should the event log be the source of truth for this conversation?",
    summary: "s".repeat(5000),
    recent: Array.from({ length: 20 }, (_item, index) => ({
      role: index % 2 === 0 ? "user" as const : "assistant" as const,
      content: `turn ${index} ${"c".repeat(1000)}`
    })),
    mode: "mock"
  });

  assert.equal(input.research, false);
  assert.equal(input.lens, "general");
  assert.ok(input.context.length <= 12000);
  assert.match(input.context, /Folded summary/);
});

test("a missing run or a verdict-less completion is a failure", () => {
  const missing = classifyDeliberation(undefined, { type: "run.completed" });
  assert.equal(missing.status, "failed");
  if (missing.status !== "failed") return;
  assert.match(missing.content, /not a successful deliberation/);
  assert.equal(missing.event, "deliberation.unavailable");

  const empty = classifyDeliberation(
    { runId: "run", status: "completed" },
    { type: "run.completed" }
  );
  assert.equal(empty.status, "failed");
  if (empty.status !== "failed") return;
  assert.match(empty.content, /without a verdict/);
  assert.doesNotMatch(empty.content, /Verdict:/);

  const failed = classifyDeliberation(
    { runId: "run", status: "running", error: "seat timed out" },
    { type: "run.failed", message: "seat timed out" }
  );
  assert.equal(failed.status, "failed");
  if (failed.status !== "failed") return;
  assert.match(failed.content, /seat timed out/);
  assert.match(failed.content, /still open/);

  const traced = classifyDeliberation({
    runId: "run",
    status: "completed",
    synthesis: {
      finalAnswer: "Keep the event log.",
      confidenceBand: "medium",
      disagreements: [],
      uncertainties: [],
      resolutionTrace: [{
        claimRef: "gpt:c1",
        statement: "The event log is the source of truth.",
        disposition: "accepted",
        sourceAgents: ["gpt"],
        challengedBy: [],
        score: 0.8,
        rationale: "The seats agreed.",
        evidenceStatus: "unchecked"
      }]
    }
  }, { type: "run.completed" });
  assert.equal(traced.status, "completed");
  if (traced.status !== "completed") return;
  assert.match(traced.content, /Confidence: medium/);
  assert.match(traced.content, /Resolution trace:/);

  const detailed = classifyDeliberation({
    runId: "run",
    status: "completed",
    synthesis: {
      finalAnswer: "Keep the event log.",
      confidenceBand: "low",
      confidenceDetail: {
        consensus: "medium",
        evidence: "low",
        claimScore: "low",
        note: "Three signals."
      },
      disagreements: [],
      uncertainties: [],
      resolutionTrace: []
    }
  }, { type: "run.completed" });
  assert.equal(detailed.status, "completed");
  if (detailed.status !== "completed") return;
  assert.match(detailed.content, /consensus medium; evidence low; claim score low/);
  assert.match(traced.content, /accepted \(unchecked\): The event log is the source of truth/);
});
