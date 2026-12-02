import assert from "node:assert/strict";
import test from "node:test";
import { buildHeuristicJudgeSynthesis, buildResolutionTrace } from "./judge.js";
import type { Critique, Proposal } from "./schemas.js";
import type { JudgeSchemaFailure } from "./judgeFailure.js";

test("pineapple challenges follow the concern text, and the vote still tallies ballots", () => {
  const synthesis = buildHeuristicJudgeSynthesis(
    "Should pineapple be on pizza?",
    pineappleProposals(),
    pineappleCritiques()
  );
  const trace = Object.fromEntries(synthesis.resolutionTrace.map((item) => [item.claimRef, item]));

  assert.equal(trace["claude:c3"].disposition, "rejected");
  assert.match(trace["claude:c3"].rationale, /did not list claude:c3/);
  assert.match(trace["gpt:c1"].rationale, /listed gpt:c1, but no concern addresses it/);
  assert.equal(trace["grok:c1"].disposition, "accepted");
  assert.equal(trace["claude:c4"].disposition, "accepted");

  const ballots = Object.fromEntries(synthesis.deliberation.votes.map((vote) => [vote.agentId, vote.ballot]));
  assert.deepEqual(ballots, { gpt: "monitor", claude: "accepted", grok: "accepted" });
  assert.equal(synthesis.deliberation.winningDisposition, "accepted");
  assert.match(synthesis.deliberation.votes[0].reason, /highest-scoring claim only/);
  assert.match(synthesis.finalAnswer, /not one shared proposition/);
  assert.doesNotMatch(synthesis.finalAnswer, /Final Decision/);
});

test("heuristic output is labeled, evidence stays separate, and actions stay on adjudicated claims", () => {
  const failure: JudgeSchemaFailure = {
    judgeAgentId: "claude",
    modelName: "mistral:7b",
    reason: "schema",
    message: "schema validation failed for claude (mistral:7b): finalAnswer expected string, received undefined",
    issues: [{ path: "finalAnswer", code: "invalid_type", expected: "string", received: "undefined", message: "Required" }],
    raw: { supportingClaims: ["preferences vary"] }
  };
  const synthesis = buildHeuristicJudgeSynthesis(
    "Should pineapple be on pizza?",
    pineappleProposals(),
    pineappleCritiques(),
    undefined,
    undefined,
    { failure }
  );

  assert.equal(synthesis.provenance?.source, "heuristic");
  assert.match(synthesis.provenance?.warning ?? "", /heuristic fallback/);
  assert.match(synthesis.finalAnswer, /Schema failure at finalAnswer/);
  assert.match(synthesis.finalAnswer, /Evidence: none gathered/);
  assert.equal(synthesis.confidenceDetail?.evidence, "low");
  assert.equal(synthesis.confidenceDetail?.consensus, "medium");
  assert.equal(synthesis.confidenceBand, synthesis.confidenceDetail?.claimScore);
  assert.match(synthesis.finalAnswer, /Confidence: consensus medium; evidence low; claim score/);
  assert.equal(synthesis.nextActions.some((action) => action.startsWith("Keep ")), true);
  assert.equal(synthesis.nextActions.some((action) => action.startsWith("Compare ") && action.includes("contradiction")), true);
  assert.equal(synthesis.nextActions.some((action) => action.includes("belongs on pizza")), false);
  assert.equal(synthesis.nextActions.some((action) => action.includes("Reject the proposal")), false);
  assert.match(synthesis.decisionRationale.summary, /does not create evidence/);
});

test("near-duplicate flavor claims with different dispositions are reported and not rescored", () => {
  const trace = buildResolutionTrace(pineappleProposals(), pineappleCritiques());
  const synthesis = buildHeuristicJudgeSynthesis(
    "Should pineapple be on pizza?",
    pineappleProposals(),
    pineappleCritiques(),
    trace
  );
  const flavor = synthesis.overlaps?.find((note) => note.relation === "contradiction" && note.shared.includes("flavo"));
  assert.ok(flavor);
  assert.equal(trace.find((item) => item.claimRef === "grok:c1")?.disposition, "accepted");
  const stored = synthesis.resolutionTrace.find((item) => item.claimRef === "grok:c1");
  assert.equal(stored?.disposition, "accepted");
  assert.match(stored?.rationale ?? "", /Contradiction:/);
  assert.match(synthesis.finalAnswer, /Scores were not changed/);
});

function pineappleProposals(): Proposal[] {
  return [
    proposal("gpt", 0.5, "Undecided", "There is insufficient evidence to support or refute the claim that pineapple belongs on pizza.", [
      claim("gpt:c1", "Pineapple has a unique flavor profile that complements the savory flavors of cheese and tomato sauce.", 0.4),
      claim("gpt:c2", "Pineapple does not belong on pizza due to its strong flavor and texture.", 0.6)
    ]),
    proposal("claude", 0.7, "Neutral", "Evaluating whether pineapple belongs on pizza.", [
      claim("claude:c1", "Pineapple has a sweet taste that complements the savory flavors of pizza.", 0.7),
      claim("claude:c2", "Some argue that pineapple does not traditionally belong on pizza, as it is not a common topping in the origin of pizza.", 0.8),
      claim("claude:c3", "Pineapple provides a unique texture contrast to other pizza toppings.", 0.6),
      claim("claude:c4", "The addition of pineapple to pizza may not be universally accepted due to cultural and personal preferences.", 0.9)
    ]),
    proposal("grok", 0.85, "Yes, it should be on pizza.", "Pineapple adds a sweet and tangy flavor.", [
      claim("grok:c1", "Pineapple balances the flavors on pizza.", 0.9),
      claim("grok:c2", "Pineapple is a popular topping choice.", 0.8)
    ])
  ];
}

function pineappleCritiques(): Critique[] {
  return [
    critique("gpt", "claude", ["claude:c1", "claude:c2"], "medium", [
      "The preference for sweet and savory combinations may vary among individuals.",
      "The definition of tradition may be subjective and open to interpretation.",
      "The preference for textural contrast in pizza may vary among individuals."
    ], "More evidence is needed to support the claim that pineapple belongs on pizza."),
    critique("claude", "grok", ["grok:c1", "grok:c2"], "medium", [
      "The claim does not consider potential dislikes for the combination of sweet and savory flavors.",
      "The claim does not address the impact on the perception of traditional pizza for purists."
    ], "The proposal could be strengthened by providing evidence that pineapple balances the flavors on pizza."),
    critique("grok", "gpt", ["gpt:c1", "gpt:c2"], "low", [
      "This proposal is based on subjective preferences and lacks concrete evidence."
    ], "Reject the proposal. The evidence is insufficient to support or refute the claim.")
  ];
}

function proposal(
  agentId: Proposal["agentId"],
  confidence: number,
  stance: string,
  summary: string,
  claims: Proposal["claims"]
): Proposal {
  return {
    agentId,
    model: "test",
    stance,
    summary,
    claims,
    assumptions: ["Taste varies."],
    risks: ["The claim may be subjective."],
    confidence
  };
}

function claim(id: string, statement: string, confidence: number): Proposal["claims"][number] {
  return {
    id,
    statement,
    rationale: statement,
    confidence,
    risk: "The reading may be too broad.",
    evidenceIds: []
  };
}

function critique(
  agentId: Critique["agentId"],
  targetAgentId: Critique["targetAgentId"],
  challengedClaimIds: string[],
  severity: Critique["severity"],
  concerns: string[],
  recommendation: string
): Critique {
  return {
    agentId,
    targetAgentId,
    challengedClaimIds,
    usefulAgreements: ["Taste is subjective."],
    concerns,
    recommendation,
    severity,
    evidenceFindings: []
  };
}
