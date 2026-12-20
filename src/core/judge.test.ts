import assert from "node:assert/strict";
import test from "node:test";
import { buildHeuristicJudgeSynthesis, buildResolutionTrace } from "./judge.js";
import { proposalSchema, critiqueSchema, type Proposal } from "./schemas.js";
import type { EvidenceBundle } from "../research/schemas.js";

function makeProposal(agentId: "gpt" | "claude" | "grok", confidence: number, evidenceIds: string[] = []): Proposal {
  return proposalSchema.parse({
    agentId,
    model: `test-${agentId}`,
    stance: "Test stance",
    summary: `${agentId} test perspective`,
    claims: [1, 2].map((index) => ({
      id: `claim-${index}`,
      statement: `${agentId} claim ${index}`,
      rationale: "Test rationale",
      confidence,
      risk: "Test risk",
      evidenceIds
    })),
    assumptions: ["Test assumption"],
    risks: ["Test risk"],
    confidence
  });
}

const seats = ["gpt", "claude", "grok"] as const;

test("fallback verdict uses each seat's full claim set and requires a 2-of-3 majority", () => {
  const proposals = [
    makeProposal("gpt", 0.9),
    makeProposal("claude", 0.6),
    makeProposal("grok", 0.9)
  ];
  const trace = buildResolutionTrace(proposals, []);
  const synthesis = buildHeuristicJudgeSynthesis("Test question about a decision", proposals, [], trace);

  assert.deepEqual(synthesis.deliberation.votes.map((vote) => vote.ballot), ["accepted", "monitor", "accepted"]);
  assert.equal(synthesis.deliberation.winningDisposition, "accepted");
  assert.match(synthesis.deliberation.votes[0].reason, /2 accepted, 0 monitor, 0 rejected/);
  assert.equal(synthesis.confidenceBand, "low");
  assert.equal(synthesis.supportingClaims[0].supportCount, 0);
  assert.ok(synthesis.nextActions.some((action) => action.includes("unchecked claim")));
  assert.ok(!synthesis.nextActions.some((action) => action.startsWith("Act on this claim:")));
});

test("a 1-1-1 split cannot be promoted to accepted by claim-count tie breaking", () => {
  const proposals = [
    makeProposal("gpt", 0.9),
    makeProposal("claude", 0.6),
    makeProposal("grok", 0.3)
  ];
  const trace = buildResolutionTrace(proposals, []);
  const synthesis = buildHeuristicJudgeSynthesis("Test question about a decision", proposals, [], trace);

  assert.deepEqual(synthesis.deliberation.votes.map((vote) => vote.ballot), ["accepted", "monitor", "rejected"]);
  assert.equal(synthesis.deliberation.winningDisposition, "monitor");
  assert.equal(synthesis.deliberation.voteRequired, true);
});

test("evidence is only counted when a finding links the claim to an item in the evidence bundle", () => {
  const evidence: EvidenceBundle = {
    query: "test",
    status: "ok",
    items: [{
      id: "source-1",
      sourceUrl: "https://example.com/source",
      retrievedAt: "2026-12-14T00:00:00.000Z",
      title: "Test source",
      excerpt: "A test source excerpt.",
      sourceKind: "fixture"
    }]
  };
  const proposals = seats.map((seat) => makeProposal(seat, 0.9, ["source-1"]));
  const validCritique = critiqueSchema.parse({
    agentId: "claude",
    targetAgentId: "gpt",
    challengedClaimIds: [proposals[0].claims[0].id],
    usefulAgreements: ["The claim is relevant."],
    concerns: ["Check the source."],
    recommendation: "Retain the source link.",
    severity: "low",
    evidenceFindings: [{
      claimId: proposals[0].claims[0].id,
      evidenceId: "source-1",
      relation: "supports"
    }]
  });
  const trace = buildResolutionTrace(proposals, [validCritique], evidence);

  assert.equal(trace.find((claim) => claim.claimRef === proposals[0].claims[0].id)?.evidenceStatus, "supported");
  assert.equal(trace.find((claim) => claim.claimRef === proposals[0].claims[1].id)?.evidenceStatus, "unchecked");
});
