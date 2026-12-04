import assert from "node:assert/strict";
import test from "node:test";
import { scoreCompetence } from "../conversation/competence.js";
import { assignBlindReview, applyBlindScores } from "./review.js";
import { compareSuites } from "./regression.js";
import { auditRouterDecision } from "./routerAudit.js";
import { evalCaseResultSchema, type EvalSuiteResult } from "./schemas.js";

test("blind review hides which answer is the council until the scores are stored by position", () => {
  const review = assignBlindReview("case-a", "Council answer.", "Baseline answer.");
  assert.deepEqual(review.scores, [null, null]);
  assert.deepEqual(new Set(review.texts), new Set(["Council answer.", "Baseline answer."]));
  assert.equal(review.texts[0] === "Council answer.", review.order[0] === "council");

  const scored = applyBlindScores(review, [4, 2], "Left side was clearer.");
  assert.deepEqual(scored.scores, [4, 2]);
  assert.equal(scored.note, "Left side was clearer.");
});

test("router alignment treats an offer as a confirm and a silent council win as a miss", () => {
  const offer = auditRouterDecision(
    "Decide between the event log and a queue for this architecture tradeoff",
    "The choice is uncertain and high-impact.",
    "council"
  );
  assert.equal(offer.action, "offer");
  assert.equal(offer.aligned, true);

  const silent = auditRouterDecision(
    "What color should the status dot be?",
    "A small visual preference.",
    "council"
  );
  assert.equal(silent.action, "converse");
  assert.equal(silent.aligned, false);

  const quietBaseline = auditRouterDecision(
    "What color should the status dot be?",
    "A small visual preference.",
    "baseline"
  );
  assert.equal(quietBaseline.aligned, true);
});

test("factual fixtures research a prefixed lookup and answer a moon landing", () => {
  const context = "Use only the retrieved evidence. Do not invent a measurement, date, or symbol.";
  for (const winner of ["council", "baseline"] as const) {
    const everest = auditRouterDecision(
      "What is the official height of Mount Everest, and which mountain range is it in?",
      context,
      winner
    );
    assert.equal(everest.outcome, "research");
    assert.equal(everest.aligned, scoreCompetence("respond", winner));
  }

  const gold = auditRouterDecision(
    "What is the chemical symbol for gold, and what is its atomic number?",
    context,
    "council"
  );
  assert.equal(gold.outcome, "research");

  const moon = auditRouterDecision(
    "In what year was the first crewed Moon landing, and who was the first person to walk on the Moon?",
    context,
    "council"
  );
  assert.equal(moon.outcome, "respond");
});

test("explicit-only answers a tradeoff instead of offering or researching", () => {
  const decision = auditRouterDecision(
    "Should we keep the queue or switch to a log, and what tradeoffs matter?",
    "",
    "council",
    { COE_CONVERSATION_ROUTER: "explicit-only" }
  );
  assert.equal(decision.outcome, "respond");
  assert.notEqual(decision.outcome, "offer");
  assert.notEqual(decision.outcome, "research");
});

test("an old router audit without an outcome still parses", () => {
  const oldAudit = evalCaseResultSchema.shape.routerAudit.parse({
    action: "converse",
    reason: "Ordinary conversation.",
    aligned: true
  });
  assert.equal(oldAudit?.outcome, undefined);

  const researched = evalCaseResultSchema.shape.routerAudit.parse({
    action: "research",
    reason: "Factual lookup. One evidence bundle, then the conversation model.",
    aligned: false,
    outcome: "research"
  });
  assert.equal(researched?.action, "research");
  assert.equal(researched?.outcome, "research");
});

test("regression compares a new suite with the previous one by case id", () => {
  const previous = suite("old", 10, 8, "council");
  const current = suite("new", 7, 8, "baseline");
  const regression = compareSuites(current, previous);
  assert.equal(regression.previousEvalId, "old");
  assert.equal(regression.councilScoreDelta, -3);
  assert.equal(regression.caseDeltas[0]?.winnerChanged, true);
  assert.equal(regression.caseDeltas[0]?.councilDelta, -3);
});

function suite(evalId: string, council: number, baseline: number, winner: "council" | "baseline" | "tie"): EvalSuiteResult {
  return {
    evalId,
    createdAt: "2026-11-29T00:00:00.000Z",
    mode: "mock",
    baselineAgent: "claude",
    summary: {
      casesRun: 1,
      councilWins: winner === "council" ? 1 : 0,
      baselineWins: winner === "baseline" ? 1 : 0,
      ties: winner === "tie" ? 1 : 0,
      agreementRate: 1,
      voteRequiredFrequency: 0,
      challengeAbsentFrequency: 0,
      minorityOverruledFrequency: 0,
      minorityCorrectnessProxyRate: 0,
      averageCouncilScore: council,
      averageBaselineScore: baseline
    },
    results: [{
      case: {
        id: "case-a",
        title: "Case",
        question: "How should this case be scored against the last suite?",
        context: "",
        tags: ["evaluation"],
        requiredSignals: []
      },
      mode: "mock",
      councilRunId: "run",
      councilStatus: "completed",
      council: {
        finalAnswer: "Keep the previous comparison.",
        supportingClaims: [{ statement: "Compare by case id.", sourceAgents: ["claude"], supportCount: 1, challengeCount: 0, confidence: 0.5 }],
        disagreements: ["None recorded."],
        uncertainties: ["The sample is small."],
        confidenceBand: "medium",
        nextActions: ["Store the delta."],
        resolutionTrace: [{
          claimRef: "claude:c1",
          statement: "Compare by case id.",
          disposition: "accepted",
          sourceAgents: ["claude"],
          challengedBy: [],
          score: 0.5,
          rationale: "The ids match.",
          evidenceStatus: "unchecked"
        }],
        deliberation: {
          agreementState: "full-agreement",
          viewpoints: [
            { agentId: "claude", perspective: "Compare.", primaryClaim: "Compare by case id.", disposition: "accepted" },
            { agentId: "gpt", perspective: "Compare.", primaryClaim: "Compare by case id.", disposition: "accepted" }
          ],
          voteRequired: false,
          votes: [
            { agentId: "claude", ballot: "accepted", reason: "Ids match." },
            { agentId: "gpt", ballot: "accepted", reason: "Ids match." }
          ],
          winningDisposition: "accepted",
          consensusSummary: "Compare by case id."
        },
        decisionRationale: {
          summary: "The comparison is by case id.",
          keyFactors: ["Stable ids.", "Stored scores."]
        }
      },
      baseline: {
        agentId: "claude",
        mode: "mock",
        proposal: {
          agentId: "claude",
          model: "mock",
          stance: "Compare.",
          summary: "Compare the suites.",
          claims: [
            { id: "claude:c1", statement: "Compare by case id.", rationale: "Ids are stable.", confidence: 0.5, risk: "A renamed case is missed.", evidenceIds: [] },
            { id: "claude:c2", statement: "Keep the old suite.", rationale: "History matters.", confidence: 0.4, risk: "The file can be missing.", evidenceIds: [] }
          ],
          assumptions: ["Suites share case ids."],
          risks: ["A renamed case drops out."],
          confidence: 0.5
        },
        answer: "Compare the suites.",
        nextActions: ["Store the delta."]
      },
      councilScore: emptyScore(council),
      baselineScore: emptyScore(baseline),
      deliberationMetrics: {
        agreementState: "full-agreement",
        voteRequired: false,
        challengeAbsent: false,
        minorityOverruled: false,
        minorityAgents: [],
        minorityCorrectnessProxy: "low",
        minoritySignalScore: 0
      },
      winner,
      rationale: "Scores differ."
    }]
  };
}

function emptyScore(total: number) {
  return {
    structure: 0,
    actionability: 0,
    calibration: 0,
    conflictResolution: 0,
    signalCoverage: 0,
    accuracy: 0,
    total,
    notes: ["Fixture."]
  };
}
