import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadReliabilityBenchmark } from "./benchmarkV1.js";
import { runReliabilitySuite } from "./harness.js";
import {
  BLIND_PACKET_INSTRUCTIONS,
  HUMAN_COMPARISON_NOTE,
  blindPacket,
  compareHumanToHeuristic,
  humanReviewFileSchema,
  recordHumanReview,
  renderHumanComparison
} from "./humanReview.js";
import { reliabilityCliAction, reliabilityCliMode, reliabilityScoresPath } from "./mode.js";
import { ReliabilityStore } from "./store.js";
import type { ArmId, ArmObservation, LabelScores } from "./types.js";

test("a blind packet hides the configuration and the heuristic scores", async () => {
  const suite = await storedSuite();
  const packet = blindPacket(suite, loadReliabilityBenchmark());
  assert.equal(packet.instructions, BLIND_PACKET_INSTRUCTIONS);
  assert.equal(packet.cases[0]?.prompt.includes("Mount Everest"), true);
  assert.deepEqual(packet.cases[0]?.scores, { A: null, B: null, C: null });

  const encoded = JSON.stringify(packet);
  const keys = collectKeys(packet);
  for (const hidden of ["baseline", "council", "council-research", "heuristic", "winner", "order", "arm"]) {
    assert.equal(encoded.includes(hidden), false, hidden);
    assert.equal(keys.includes(hidden), false, hidden);
  }
});

test("recording human scores leaves heuristic scores and a missing score null", async () => {
  const suite = await storedSuite();
  const originalHeuristic = suite.results.map((result) => ({ ...result.blind.heuristicScores }));
  const originalMeans = suite.results.map((result) => result.arms.council.objectiveMean);
  const recorded = recordHumanReview(suite, {
    benchmarkVersion: suite.benchmarkVersion,
    evalId: suite.evalId,
    cases: [{
      caseId: suite.results[0]?.caseId ?? "",
      scores: { A: 4 },
      note: "Clearer than the others."
    }]
  });

  assert.deepEqual(recorded.results[0]?.blind.humanScores, { A: 4, B: null, C: null });
  assert.equal(recorded.results[0]?.blind.humanNote, "Clearer than the others.");
  assert.deepEqual(recorded.results[1]?.blind.humanScores, { A: null, B: null, C: null });
  assert.deepEqual(recorded.results.map((result) => result.blind.heuristicScores), originalHeuristic);
  assert.deepEqual(recorded.results.map((result) => result.arms.council.objectiveMean), originalMeans);
  assert.deepEqual(suite.results[0]?.blind.humanScores, { A: null, B: null, C: null });

  const zero = recordHumanReview(recorded, {
    benchmarkVersion: suite.benchmarkVersion,
    evalId: suite.evalId,
    cases: [{ caseId: suite.results[0]?.caseId ?? "", scores: { B: 0 } }]
  });
  assert.deepEqual(zero.results[0]?.blind.humanScores, { A: 4, B: 0, C: null });
  assert.equal(zero.results[0]?.blind.humanNote, "Clearer than the others.");

  const longNote = "n".repeat(600);
  const trimmed = recordHumanReview(zero, {
    benchmarkVersion: suite.benchmarkVersion,
    evalId: suite.evalId,
    cases: [{ caseId: suite.results[0]?.caseId ?? "", scores: {}, note: longNote }]
  });
  assert.equal(trimmed.results[0]?.blind.humanNote.length, 500);
});

test("invalid, duplicate, and foreign reviews are refused", async () => {
  const suite = await storedSuite();
  assert.throws(() => recordHumanReview(suite, {
    benchmarkVersion: suite.benchmarkVersion,
    evalId: suite.evalId,
    cases: [{ caseId: suite.results[0]?.caseId ?? "", scores: { A: 1.5 } }]
  }), /0 to 5/);
  assert.deepEqual(suite.results[0]?.blind.humanScores, { A: null, B: null, C: null });
  assert.throws(() => humanReviewFileSchema.parse({
    benchmarkVersion: suite.benchmarkVersion,
    evalId: suite.evalId,
    cases: [{ caseId: "rel-v1-fact-everest", scores: { A: 6 } }]
  }));
  assert.throws(() => recordHumanReview(suite, {
    benchmarkVersion: suite.benchmarkVersion,
    evalId: suite.evalId,
    cases: [
      { caseId: "rel-v1-fact-everest", scores: { A: 1 } },
      { caseId: "rel-v1-fact-everest", scores: { A: 2 } }
    ]
  }), /Duplicate/);
  assert.throws(() => recordHumanReview(suite, {
    benchmarkVersion: suite.benchmarkVersion,
    evalId: suite.evalId,
    cases: [{ caseId: "rel-v1-not-a-case", scores: { A: 1 } }]
  }), /Unknown/);
  assert.throws(() => recordHumanReview(suite, {
    benchmarkVersion: "reliability-v0",
    evalId: suite.evalId,
    cases: []
  }), /benchmark version/);
});

test("human scores compare with heuristic labels without treating a null as zero", async () => {
  const suite = await storedSuite();
  const result = suite.results[0];
  assert.ok(result);
  const labels = ["A", "B", "C"] as const;
  const heuristic = { A: 0, B: 0, C: 0 } satisfies LabelScores;
  labels.forEach((label, index) => {
    const value = index === 0 ? 1 : index === 1 ? 0.9 : 0.4;
    heuristic[label] = value;
  });
  result.blind.heuristicScores = heuristic;
  const scored = recordHumanReview(suite, {
    benchmarkVersion: suite.benchmarkVersion,
    evalId: suite.evalId,
    cases: [{
      caseId: result.caseId,
      scores: { A: 5, B: 1, C: null }
    }]
  });
  const comparison = compareHumanToHeuristic(scored);
  assert.equal(comparison.labelsCompared, 2);
  assert.equal(comparison.aligned, 1);
  assert.equal(comparison.humanHigher, 0);
  assert.equal(comparison.heuristicHigher, 1);
  assert.equal(comparison.humanUnscored, 4);
  assert.equal(comparison.heuristicMissing, 0);
  assert.equal(comparison.meanAbsoluteDelta, 0.35);
  assert.equal(comparison.byArm[result.blind.order[0]].humanMean, 1);
  assert.equal(comparison.byArm[result.blind.order[1]].heuristicMean, 0.9);
  assert.equal(comparison.byArm[result.blind.order[2]].compared, 0);
  assert.equal(comparison.note, HUMAN_COMPARISON_NOTE);
  assert.deepEqual(comparison, compareHumanToHeuristic(scored));

  const report = renderHumanComparison(scored, comparison);
  assert.match(report, /not a human verification/);
  assert.match(report, /Human scores left null: 4/);
  assert.equal(/human-verified/i.test(report), false);

  const zeros = recordHumanReview(suite, {
    benchmarkVersion: suite.benchmarkVersion,
    evalId: suite.evalId,
    cases: [{ caseId: result.caseId, scores: { A: 0, B: null, C: null } }]
  });
  zeros.results[0]!.blind.heuristicScores = { A: 0, B: 0.5, C: null };
  const zeroComparison = compareHumanToHeuristic(zeros);
  assert.equal(zeroComparison.labelsCompared, 1);
  assert.equal(zeroComparison.aligned, 1);
  assert.equal(zeroComparison.humanUnscored, 5);
  assert.equal(zeroComparison.heuristicMissing, 0);
});

test("stored human scores round-trip apart from the generation file's heuristic", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "coe-human-review-"));
  try {
    const suite = await storedSuite();
    const store = new ReliabilityStore(path.join(dir, "reliability"));
    await store.persist(suite);
    const packet = blindPacket(suite, loadReliabilityBenchmark());
    packet.cases[0]!.scores.A = 3;
    const parsed = humanReviewFileSchema.parse(packet);
    const recorded = recordHumanReview(suite, parsed);
    await store.persist(recorded);
    const loaded = await store.get(suite.evalId);
    assert.ok(loaded);
    assert.equal(loaded.results[0]?.blind.humanScores.A, 3);
    assert.equal(loaded.results[0]?.blind.humanScores.B, null);
    assert.deepEqual(loaded.results[0]?.blind.heuristicScores, suite.results[0]?.blind.heuristicScores);
    const again = blindPacket(loaded, loadReliabilityBenchmark());
    assert.equal(again.cases[0]?.scores.A, 3);
    assert.equal(JSON.stringify(again).includes("heuristic"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("packet and record commands do not select a live run", () => {
  const previous = process.env.COE_PROVIDER_MODE;
  process.env.COE_PROVIDER_MODE = "live";
  try {
    assert.equal(reliabilityCliAction(["node", "cli.ts", "--packet"]), "packet");
    assert.equal(reliabilityCliAction(["node", "cli.ts", "--record"]), "record");
    assert.equal(reliabilityCliAction(["node", "cli.ts"]), "run");
    assert.equal(reliabilityCliMode(["node", "cli.ts", "--packet"]), "mock");
    assert.throws(() => reliabilityCliAction(["node", "cli.ts", "--packet", "--record"]), /either/);
    assert.equal(reliabilityScoresPath(["node", "cli.ts", "--scores", "packets/one.json"]), "packets/one.json");
    assert.throws(() => reliabilityScoresPath(["node", "cli.ts", "--record"]), /--scores/);
  } finally {
    if (previous === undefined) delete process.env.COE_PROVIDER_MODE;
    else process.env.COE_PROVIDER_MODE = previous;
  }
});

async function storedSuite() {
  const everest = loadReliabilityBenchmark().find((item) => item.id === "rel-v1-fact-everest");
  const gap = loadReliabilityBenchmark().find((item) => item.id === "rel-v1-gap-outage");
  assert.ok(everest && gap);
  return runReliabilitySuite({
    cases: [everest, gap],
    mode: "mock",
    providerNote: "fixtures",
    createdAt: "2026-11-30T00:00:00.000Z",
    evalId: "eval-human-01",
    runArm: async (request: { arm: ArmId }) => observation(request.arm)
  });
}

function observation(arm: ArmId): ArmObservation {
  return {
    arm,
    status: "completed",
    answer: "Surveyed height wording for this prompt.",
    proposalText: "",
    latencyMs: 5,
    tokenCount: null,
    researchUsed: false,
    evidenceKinds: [],
    unsupportedClaimCount: null,
    claimCount: null,
    confidence: "medium",
    uncertainties: [],
    disagreements: [],
    critiqueText: "",
  };
}

function collectKeys(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, found);
    return found;
  }
  if (!value || typeof value !== "object") return found;
  for (const [key, child] of Object.entries(value)) {
    found.push(key);
    collectKeys(child, found);
  }
  return found;
}
