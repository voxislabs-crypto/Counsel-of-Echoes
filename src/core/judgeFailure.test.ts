import assert from "node:assert/strict";
import test from "node:test";
import { ZodError } from "zod";
import {
  acceptJudgeSynthesis,
  describeJudgeFailure,
  JudgeSchemaError,
  judgeFailureEventPayload
} from "./judgeFailure.js";

test("a schema failure keeps the issue paths and the raw judge body", () => {
  const raw = {
    supportingClaims: ["preferences vary"],
    resolutionTrace: [{ claimRef: "gpt:c1" }],
    deliberation: "the seats disagreed"
  };
  let caught: unknown;
  try {
    acceptJudgeSynthesis(raw, { judgeAgentId: "claude", modelName: "mistral:7b" });
  } catch (error) {
    caught = error;
  }

  assert.ok(caught instanceof JudgeSchemaError);
  const failure = caught.failure;
  assert.equal(failure.reason, "schema");
  assert.equal(failure.judgeAgentId, "claude");
  assert.equal(failure.modelName, "mistral:7b");
  assert.equal(failure.issues.some((issue) => issue.path === "finalAnswer" && issue.received === "undefined"), true);
  assert.equal(failure.issues.some((issue) => issue.path === "supportingClaims.0" && issue.received === "string"), true);
  assert.deepEqual(failure.raw, raw);

  const payload = judgeFailureEventPayload(failure);
  assert.equal(payload.source, "heuristic");
  assert.equal(payload.reason, "schema");
  assert.equal(Array.isArray(payload.issues), true);
  assert.equal(JSON.stringify(payload.raw).includes("preferences vary"), true);
});

test("a request failure with no body stays a request failure", () => {
  const failure = describeJudgeFailure({
    judgeAgentId: "claude",
    modelName: "mistral:7b",
    error: new Error("fetch timed out after 600s")
  });
  assert.equal(failure.reason, "request");
  assert.equal(failure.raw, null);
  assert.deepEqual(failure.issues, []);
  assert.match(failure.message, /fetch timed out after 600s/);
});

test("an oversized raw body is truncated instead of dropped", () => {
  const raw = { finalAnswer: "x".repeat(5000) };
  const failure = describeJudgeFailure({
    judgeAgentId: "gpt",
    modelName: "llama3.1:8b",
    error: new ZodError([]),
    raw
  });
  assert.equal(failure.reason, "schema");
  assert.equal(typeof failure.raw, "object");
  assert.equal((failure.raw as { truncated?: boolean }).truncated, true);
  assert.equal(String((failure.raw as { preview?: string }).preview).length, 4000);
});

test("a schema-valid judge result is marked as the model", () => {
  const synthesis = acceptJudgeSynthesis({
    finalAnswer: "Viewpoints: one\nAgreement Check: disagreement\nVote: 2-1-0\nFinal Decision: accepted.",
    supportingClaims: [{
      statement: "Pineapple balances the flavors.",
      sourceAgents: ["grok"],
      supportCount: 1,
      challengeCount: 1,
      confidence: 0.8
    }],
    disagreements: ["The seats named different claims."],
    uncertainties: ["No evidence was gathered."],
    confidenceBand: "low",
    nextActions: ["Keep grok:c1 accepted."],
    resolutionTrace: [{
      claimRef: "grok:c1",
      statement: "Pineapple balances the flavors.",
      disposition: "accepted",
      sourceAgents: ["grok"],
      challengedBy: ["claude"],
      score: 0.8,
      rationale: "Addressed.",
      evidenceStatus: "unchecked"
    }],
    deliberation: {
      agreementState: "disagreement",
      viewpoints: [{
        agentId: "grok",
        perspective: "Yes.",
        primaryClaim: "Pineapple balances the flavors.",
        disposition: "accepted"
      }, {
        agentId: "gpt",
        perspective: "No.",
        primaryClaim: "Pineapple does not belong.",
        disposition: "monitor"
      }],
      voteRequired: true,
      votes: [
        { agentId: "grok", ballot: "accepted", reason: "flavor" },
        { agentId: "gpt", ballot: "monitor", reason: "belong" }
      ],
      winningDisposition: "accepted",
      consensusSummary: "Majority accepted."
    },
    decisionRationale: {
      summary: "The label won.",
      keyFactors: ["Two ballots.", "No evidence."]
    }
  }, { judgeAgentId: "claude", modelName: "mistral:7b" });

  assert.equal(synthesis.provenance?.source, "model");
  assert.equal(synthesis.provenance?.warning, undefined);
});
