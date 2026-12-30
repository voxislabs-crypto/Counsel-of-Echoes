import assert from "node:assert/strict";
import test from "node:test";
import { blackboardObjective, blackboardSummary } from "./orchestration.js";

test("the blackboard seed keeps a short excerpt and drops the rest of the thread", () => {
  const question = "a read-only plan for the harbor vote";
  const folded = `User: UNIQUE_EARLY_TOKEN ${"x".repeat(2000)} UNIQUE_TAIL_TOKEN`;
  const objective = blackboardObjective(question, folded);
  assert.match(objective, /harbor vote/);
  assert.match(objective, /Thread excerpt:/);
  assert.match(objective, /UNIQUE_EARLY_TOKEN/);
  assert.doesNotMatch(objective, /UNIQUE_TAIL_TOKEN/);
  assert.ok(objective.length <= 4000);
  assert.equal(blackboardObjective(question, ""), question);
});

test("the blackboard summary names the claim score and says Forge stayed idle", () => {
  const summary = blackboardSummary({
    runId: "run-1",
    plan: "Keep the work on the shared workspace.",
    nextActions: ["Record the dissent."],
    dissent: ["The scope is still open."],
    confidence: {
      confidenceBand: "low",
      claimScore: 0.45,
      consensus: "disagreement",
      evidence: "unchecked 2"
    },
    tool: "live-research-sources",
    researchWarnings: [],
    resolutionTrace: [{
      claimRef: "gpt:c1",
      statement: "The workspace holds the plan.",
      disposition: "monitor",
      sourceAgents: ["gpt"],
      challengedBy: ["grok"],
      score: 0.45,
      rationale: "Unchecked.",
      evidenceStatus: "unchecked"
    }]
  });
  assert.match(summary, /run-1/);
  assert.match(summary, /claim score 0\.45 \(low\)/);
  assert.match(summary, /Forge was not invoked/);
  assert.match(summary, /not a chamber verdict/);
  assert.match(summary, /The scope is still open/);
  assert.match(summary, /Nothing was written to a repository/);
});
