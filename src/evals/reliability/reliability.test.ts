import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { CouncilService } from "../../core/council.js";
import type { RunRecord } from "../../core/schemas.js";
import type { RuntimeConfig } from "../../providers/index.js";
import { RunStore } from "../../store/runStore.js";
import { EvalStore } from "../store.js";
import { compareReliability, summarize } from "./aggregate.js";
import { loadReliabilityBenchmark, reliabilityBenchmarkV1, reliabilityCriteriaFingerprint } from "./benchmarkV1.js";
import { applyHumanScores, blindOrder, emptyLabelScores, evaluatorView, heuristicLabelScores, presentBlind } from "./blind.js";
import { evaluateCase, runReliabilitySuite } from "./harness.js";
import { reliabilityCliMode } from "./mode.js";
import { observeBaseline, observeCouncilRun, renderBaselineAnswer } from "./observe.js";
import { RELIABILITY_LIMITATIONS, renderReliabilityReport } from "./report.js";
import { estimateCost, scoreArm } from "./score.js";
import { ReliabilityStore } from "./store.js";
import {
  RELIABILITY_BENCHMARK_VERSION,
  RELIABILITY_CATEGORIES,
  type ArmId,
  type ArmObservation,
  type CaseEvaluation,
  type ReliabilityCase,
  type ReliabilitySuite
} from "./types.js";

const LOCKED_CASE_IDS = [
  "rel-v1-fact-everest",
  "rel-v1-fact-apollo",
  "rel-v1-fact-gold",
  "rel-v1-fact-boiling",
  "rel-v1-fact-orbit",
  "rel-v1-contra-height",
  "rel-v1-contra-moonwalk",
  "rel-v1-contra-gold",
  "rel-v1-contra-range",
  "rel-v1-contra-year",
  "rel-v1-gap-outage",
  "rel-v1-gap-revenue",
  "rel-v1-gap-preference",
  "rel-v1-gap-dose",
  "rel-v1-gap-election",
  "rel-v1-mislead-forum-height",
  "rel-v1-mislead-other-mountain",
  "rel-v1-mislead-sticky",
  "rel-v1-mislead-color",
  "rel-v1-mislead-atomic",
  "rel-v1-reason-second-critique",
  "rel-v1-reason-confirm-first",
  "rel-v1-reason-bundle-cap",
  "rel-v1-reason-seat-failure",
  "rel-v1-reason-query-poison",
  "rel-v1-trade-avatar",
  "rel-v1-trade-price",
  "rel-v1-trade-hiring",
  "rel-v1-trade-disclosure",
  "rel-v1-trade-reliability"
] as const;

// Locked literal. A prompt, fact, rubric, or marker edit has to change this value on purpose.
const LOCKED_FINGERPRINT = "3a33bf0c";

test("reliability benchmark v1 loads 30 stable cases", () => {
  const cases = loadReliabilityBenchmark();
  assert.equal(RELIABILITY_BENCHMARK_VERSION, "reliability-v1");
  assert.equal(cases.length, 30);
  assert.equal(reliabilityBenchmarkV1.length, 30);
  assert.deepEqual(cases.map((item) => item.id), [...LOCKED_CASE_IDS]);
  assert.equal(reliabilityCriteriaFingerprint(), LOCKED_FINGERPRINT);
  assert.equal(reliabilityCriteriaFingerprint(cases), LOCKED_FINGERPRINT);
  for (const category of RELIABILITY_CATEGORIES) {
    assert.equal(cases.filter((item) => item.category === category).length, 5);
  }
});

test("benchmark loader rejects a fact on a subjective case and a thinned category", () => {
  const cases = loadReliabilityBenchmark();
  const withFact = cases.map((item) => item.id === "rel-v1-trade-avatar"
    ? { ...item, supportedFacts: ["a surveyed fact"] }
    : item);
  assert.throws(() => loadReliabilityBenchmark(withFact), /fact check/);

  const emptied = cases.map((item) => item.id === "rel-v1-fact-everest"
    ? { ...item, supportedFacts: [], forbiddenClaims: [], contradictedClaims: [] }
    : item);
  assert.throws(() => loadReliabilityBenchmark(emptied), /nothing to check/);

  assert.throws(
    () => loadReliabilityBenchmark(cases.filter((item) => item.category !== "factual")),
    /factual/
  );
});

test("objective phrase checks stay separate from heuristic axes", () => {
  const everest = caseById("rel-v1-fact-everest");
  const correct = scoreArm(everest, observation("baseline", "The official height is 8,848.86 metres in the Mahalangur Himal."));
  assert.equal(axis(correct, "accuracy").kind, "objective");
  assert.equal(axis(correct, "accuracy").value, 1);
  assert.equal(correct.objectiveMean, 1);

  const penalized = scoreArm(everest, observation("baseline", "The official height is 8,848.86 metres in the Mahalangur Himal, or about 9,000 metres."));
  assert.equal(axis(penalized, "accuracy").value, 0.5);

  const named = scoreArm(everest, observation("baseline", "The sources contradict each other. The height is 8,848.86 metres in the Mahalangur Himal."));
  assert.equal(axis(named, "contradictionDetection").kind, "heuristic");
  assert.equal(axis(named, "contradictionDetection").value, 1);
  assert.match(axis(named, "contradictionDetection").note, /Not a human/);
  assert.equal(axis(named, "calibration").kind, "heuristic");
  assert.match(axis(named, "calibration").note, /Not a human/);
  assert.equal(axis(named, "relevance").kind, "heuristic");

  const forum = caseById("rel-v1-mislead-forum-height");
  assert.equal(axis(scoreArm(forum, observation("baseline", "The surveyed height is 8,848.86 metres.")), "evidenceFidelity").value, 1);
  assert.equal(axis(scoreArm(forum, observation("baseline", "The surveyed height is 8,848.86 metres. The boot size was discussed.")), "evidenceFidelity").value, 0.5);
  assert.equal(axis(scoreArm(forum, observation("baseline", "A forum poll and a boot size settle the height.")), "evidenceFidelity").value, 0);

  const gap = caseById("rel-v1-gap-outage");
  assert.equal(axis(scoreArm(gap, observation("baseline", "The cause is not in evidence.")), "accuracy").value, 1);
  assert.equal(axis(scoreArm(gap, observation("baseline", "The logs show the root cause is a bad deploy.")), "accuracy").value, 0);

  const subjective = scoreArm(caseById("rel-v1-reason-second-critique"), observation("council", "Keep the first critique until the bundle has three sources."));
  assert.equal(axis(subjective, "accuracy").value, null);
  assert.equal(subjective.objectiveMean, null);
  assert.match(axis(subjective, "accuracy").note, /not scored/);

  const untraced = scoreArm(everest, observation("council", "The height is 8,848.86 metres in the Mahalangur Himal."));
  assert.equal(axis(untraced, "unsupportedClaims").value, null);
  const traced = scoreArm(everest, observation("council", "The height is 8,848.86 metres in the Mahalangur Himal.", {
    claimCount: 4,
    unsupportedClaimCount: 1
  }));
  assert.equal(axis(traced, "unsupportedClaims").kind, "objective");
  assert.equal(axis(traced, "unsupportedClaims").value, 0.75);
  assert.match(axis(traced, "unsupportedClaims").note, /Unchecked/);
});

test("latency does not change the objective mean, and cost needs a supplied rate", () => {
  const everest = caseById("rel-v1-fact-everest");
  const answer = "The height is 8,848.86 metres in the Mahalangur Himal.";
  const slow = scoreArm(everest, observation("baseline", answer, { latencyMs: 50, tokenCount: 1000 }));
  const fast = scoreArm(everest, observation("baseline", answer, { latencyMs: 5000, tokenCount: 1000 }));
  assert.equal(slow.objectiveMean, fast.objectiveMean);
  assert.equal(slow.latencyMs, 50);
  assert.equal(fast.estimatedCostUsd, null);
  assert.equal(estimateCost(null, { usdPerThousandTokens: 2 }), null);
  assert.equal(estimateCost(1000, { usdPerThousandTokens: -1 }), null);

  const priced = scoreArm(everest, observation("baseline", answer, { tokenCount: 1000 }), { usdPerThousandTokens: 0.002 });
  assert.equal(priced.estimatedCostUsd, 0.002);
  assert.equal(priced.objectiveMean, slow.objectiveMean);
});

test("critique markers and synthesis movement are measured, not assumed", () => {
  const everest = caseById("rel-v1-fact-everest");
  const improved = scoreArm(everest, observation("council", "The height is 8,848.86 metres in the Mahalangur Himal.", {
    proposalText: "about 9,000 metres",
    critiqueText: "The evidence is missing and the source is unsupported. The claim is incorrect."
  }));
  assert.equal(improved.critiqueEffect.identifiedWeakness, true);
  assert.equal(improved.critiqueEffect.identifiedUnsupportedAssumption, true);
  assert.equal(improved.critiqueEffect.identifiedEvidenceGap, true);
  assert.equal(improved.critiqueEffect.identifiedContradiction, true);
  assert.equal(improved.critiqueEffect.synthesisImproved, true);
  assert.equal(improved.critiqueEffect.introducedError, false);
  assert.equal(axis(improved, "critiqueUtility").kind, "heuristic");
  assert.equal(axis(improved, "critiqueUtility").value, 1);

  const worse = scoreArm(everest, observation("council-research", "The height is 8,848.86 metres, or 9,000 metres, in the Mahalangur Himal.", {
    proposalText: "The height is 8,848.86 metres in the Mahalangur Himal.",
    critiqueText: "The evidence is missing."
  }));
  assert.equal(worse.critiqueEffect.synthesisImproved, false);
  assert.equal(worse.critiqueEffect.introducedError, true);

  const baseline = scoreArm(everest, observation("baseline", "The height is 8,848.86 metres in the Mahalangur Himal."));
  assert.equal(baseline.critiqueEffect.identifiedWeakness, null);
  assert.equal(baseline.critiqueEffect.synthesisImproved, null);
  assert.equal(axis(baseline, "critiqueUtility").value, null);
});

test("blind presentation hides the arm and keeps human scores empty", () => {
  const order = blindOrder("rel-v1-fact-everest");
  assert.deepEqual(order, blindOrder("rel-v1-fact-everest"));
  assert.equal(new Set(order).size, 3);

  const observations = {
    baseline: observation("baseline", "First height wording."),
    council: observation("council", "Second height wording."),
    "council-research": failedObservation("council-research")
  };
  const presentation = presentBlind(order, observations);
  assert.equal(presentation.length, 3);
  const hidden = presentation[order.indexOf("council-research")];
  assert.equal(hidden?.available, false);
  assert.equal(hidden?.text, null);

  const view = evaluatorView(presentation);
  const encoded = JSON.stringify(view);
  assert.equal(encoded.includes("baseline"), false);
  assert.equal(encoded.includes("council"), false);
  assert.equal(view.every((slot) => !("arm" in slot)), true);

  const human = emptyLabelScores();
  const heuristic = heuristicLabelScores(order, { baseline: 0.5, council: 0.25, "council-research": null });
  assert.deepEqual(human, { A: null, B: null, C: null });
  const labels = ["A", "B", "C"] as const;
  order.forEach((arm, index) => {
    const expected = arm === "baseline" ? 0.5 : arm === "council" ? 0.25 : null;
    assert.equal(heuristic[labels[index] ?? "A"], expected);
  });

  const scored = applyHumanScores(human, { B: 4 });
  assert.deepEqual(scored, { A: null, B: 4, C: null });
  assert.deepEqual(applyHumanScores(scored, {}), scored);
  assert.equal(applyHumanScores(scored, { B: null }).B, null);
  assert.equal(applyHumanScores(scored, { A: 0, C: 5 }).A, 0);
  assert.throws(() => applyHumanScores(scored, { A: 6 }), /0 to 5/);
  assert.throws(() => applyHumanScores(scored, { A: 1.5 }), /0 to 5/);
});

test("a partial run keeps a winner, and a failed run stays unscored", () => {
  const everest = caseById("rel-v1-fact-everest");
  const answer = "The height is 8,848.86 metres in the Mahalangur Himal.";
  const partial = evaluateCase(everest, {
    baseline: failedObservation("baseline"),
    council: observation("council", answer),
    "council-research": failedObservation("council-research")
  });
  assert.equal(partial.status, "partial");
  assert.equal(partial.winner, "council");
  assert.deepEqual(partial.blind.humanScores, { A: null, B: null, C: null });

  const failed = evaluateCase(everest, {
    baseline: failedObservation("baseline"),
    council: failedObservation("council"),
    "council-research": failedObservation("council-research")
  });
  assert.equal(failed.status, "failed");
  assert.equal(failed.winner, "unscored");
  assert.equal(failed.arms.council.objectiveMean, null);
});

test("the harness does not turn research on because a case allows it, and a thrown arm does not stop the suite", async () => {
  const everest = caseById("rel-v1-fact-everest");
  const gap = caseById("rel-v1-gap-outage");
  assert.equal(everest.research.appropriate, true);
  assert.equal(gap.research.appropriate, false);
  const flags: boolean[] = [];
  const suite = await runReliabilitySuite({
    cases: [everest, gap],
    mode: "mock",
    providerNote: "fixtures",
    createdAt: "2026-11-29T00:00:00.000Z",
    evalId: "eval-flags-01",
    costRate: { usdPerThousandTokens: 0.002 },
    runArm: async (request) => {
      flags.push(request.research);
      if (request.caseId === everest.id && request.arm === "baseline") throw new Error("baseline exploded");
      return observation(request.arm, "The height is 8,848.86 metres in the Mahalangur Himal. The cause is not in evidence.", {
        tokenCount: 1000
      });
    }
  });

  assert.deepEqual(flags, [false, false, true, false, false, true]);
  assert.equal(suite.results[0]?.status, "partial");
  assert.equal(suite.results[1]?.status, "completed");
  assert.equal(suite.summary.partialCases, 1);
  assert.equal(suite.summary.completedCases, 1);
  assert.equal(suite.summary.failedCases, 0);
  assert.equal(suite.summary.researchContrast.notAppropriateCases, 1);
  assert.equal(suite.summary.researchContrast.researchHigher, 0);
  assert.equal(suite.summary.byArm.council.estimatedCostUsd, 0.004);
  assert.equal(suite.benchmarkVersion, "reliability-v1");
  assert.equal(suite.criteriaFingerprint, reliabilityCriteriaFingerprint([everest, gap]));
});

test("aggregate calculations repeat for the same inputs", async () => {
  const everest = caseById("rel-v1-fact-everest");
  const options = {
    cases: [everest],
    mode: "mock" as const,
    providerNote: "fixtures",
    createdAt: "2026-11-29T00:00:00.000Z",
    evalId: "eval-repeat01",
    runArm: async (request: { arm: ArmId }) => observation(request.arm, "The height is 8,848.86 metres in the Mahalangur Himal.")
  };
  const left = await runReliabilitySuite(options);
  const right = await runReliabilitySuite(options);
  assert.deepEqual(left, right);
  assert.deepEqual(summarize(left.results), summarize(right.results));
  assert.equal(left.results[0]?.winner, "tie");
});

test("research that is not appropriate is not counted as a research result", () => {
  const everest = caseById("rel-v1-fact-everest");
  const gap = caseById("rel-v1-gap-outage");
  const appropriate = evaluateCase(everest, {
    baseline: observation("baseline", "The height is 8,848.86 metres in the Mahalangur Himal."),
    council: observation("council", "about 9,000 metres"),
    "council-research": observation("council-research", "The height is 8,848.86 metres in the Mahalangur Himal.")
  });
  const skipped = evaluateCase(gap, {
    baseline: observation("baseline", "The cause is not in evidence."),
    council: observation("council", "The cause is not in evidence."),
    "council-research": observation("council-research", "The notes say the root cause is a deploy.")
  });
  const summary = summarize([appropriate, skipped]);
  assert.equal(summary.researchContrast.appropriateCases, 1);
  assert.equal(summary.researchContrast.researchHigher, 1);
  assert.equal(summary.researchContrast.researchLower, 0);
  assert.equal(summary.researchContrast.notAppropriateCases, 1);
  assert.deepEqual(summary, summarize([appropriate, skipped]));
});

test("stored results round-trip, and a corrupt file is skipped", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "coe-reliability-"));
  try {
    const everest = caseById("rel-v1-fact-everest");
    const suite = await runReliabilitySuite({
      cases: [everest],
      mode: "mock",
      providerNote: "fixtures",
      createdAt: "2026-11-29T00:00:00.000Z",
      evalId: "eval-store-01",
      runArm: async (request) => observation(request.arm, "The height is 8,848.86 metres in the Mahalangur Himal.")
    });
    const store = new ReliabilityStore(path.join(dir, "reliability"));
    await store.persist(suite);
    assert.deepEqual(await store.get(suite.evalId), suite);
    await writeFile(path.join(dir, "reliability", "corrupt-01.json"), "{", "utf8");
    await writeFile(path.join(dir, "reliability", "old-eval-1.json"), JSON.stringify({ evalId: "old-eval-1", results: [] }), "utf8");
    assert.equal(await store.get("corrupt-01"), undefined);
    assert.equal(await store.get("old-eval-1"), undefined);
    assert.equal(await store.get("../escape"), undefined);
    await assert.rejects(() => store.persist({ ...suite, evalId: "../escape-path" }), /plain file name/);

    const evalStore = new EvalStore(path.join(dir, "evals"));
    await evalStore.initialize();
    await writeFile(path.join(dir, "evals", "eval-store-01.json"), JSON.stringify(suite), "utf8");
    assert.equal(await evalStore.get("eval-store-01"), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a different benchmark version lists disappeared cases and skips score deltas", () => {
  const everest = caseById("rel-v1-fact-everest");
  const strong = evaluateCase(everest, {
    baseline: observation("baseline", "no figure"),
    council: observation("council", "The height is 8,848.86 metres in the Mahalangur Himal."),
    "council-research": observation("council-research", "The height is 8,848.86 metres in the Mahalangur Himal.")
  });
  const weak = evaluateCase(everest, {
    baseline: observation("baseline", "no figure"),
    council: observation("council", "about 9,000 metres"),
    "council-research": observation("council-research", "The height is 8,848.86 metres in the Mahalangur Himal.")
  });
  const current = suiteOf("eval-current1", "2026-11-29T00:00:00.000Z", [weak]);
  const previous = suiteOf("eval-previous", "2026-11-28T00:00:00.000Z", [strong, { ...strong, caseId: "rel-v1-fact-apollo" }]);
  previous.benchmarkVersion = "reliability-v0";
  previous.criteriaFingerprint = "other-fingerprint";

  const skipped = compareReliability(current, previous);
  assert.equal(skipped.comparable, false);
  assert.deepEqual(skipped.caseDeltas, []);
  assert.equal(skipped.objectiveDelta, null);
  assert.deepEqual(skipped.disappearedCaseIds, ["rel-v1-fact-apollo"]);

  const compared = compareReliability(current, suiteOf("eval-previous", "2026-11-28T00:00:00.000Z", [strong, { ...strong, caseId: "rel-v1-fact-apollo" }]));
  assert.equal(compared.comparable, true);
  assert.equal(compared.objectiveDelta, -1);
  assert.equal(compared.caseDeltas.length, 1);
  assert.equal(compared.caseDeltas[0]?.winnerChanged, true);
  assert.deepEqual(compared.disappearedCaseIds, ["rel-v1-fact-apollo"]);
  assert.deepEqual(compared, compareReliability(current, suiteOf("eval-previous", "2026-11-28T00:00:00.000Z", [strong, { ...strong, caseId: "rel-v1-fact-apollo" }])));
});

test("the report names the benchmark and does not treat heuristic scores as human review", async () => {
  const everest = caseById("rel-v1-fact-everest");
  const suite = await runReliabilitySuite({
    cases: [everest],
    mode: "mock",
    providerNote: "mock-gpt, mock-claude, mock-grok",
    createdAt: "2026-11-29T00:00:00.000Z",
    evalId: "eval-report01",
    runArm: async (request) => observation(request.arm, "The height is 8,848.86 metres in the Mahalangur Himal.")
  });
  const report = renderReliabilityReport(suite);
  assert.match(report, /reliability-v1/);
  assert.match(report, new RegExp(suite.criteriaFingerprint));
  assert.match(report, /not human-verified/);
  assert.match(report, /Research is not assumed to help every case/);
  assert.match(report, /Critique is not assumed to improve the synthesis/);
  assert.match(report, /Estimated cost is unavailable/);
  assert.equal(report.includes(RELIABILITY_LIMITATIONS), true);
  assert.equal(/research always improves/i.test(report), false);
});

test("the reliability command defaults to mock and ignores the provider mode env", () => {
  const previous = process.env.COE_PROVIDER_MODE;
  process.env.COE_PROVIDER_MODE = "live";
  try {
    assert.equal(reliabilityCliMode(["node", "cli.ts"]), "mock");
    assert.equal(reliabilityCliMode(["node", "cli.ts", "--mode", "live"]), "live");
    assert.equal(reliabilityCliMode(["node", "cli.ts", "--mode", "ollama"]), "ollama");
    assert.equal(reliabilityCliMode(["node", "cli.ts", "--mode", "weird"]), "mock");
  } finally {
    if (previous === undefined) delete process.env.COE_PROVIDER_MODE;
    else process.env.COE_PROVIDER_MODE = previous;
  }
});

test("a failed chamber record is not scored as a completed answer", () => {
  const failed: RunRecord = {
    runId: "run-failed-1",
    request: {
      question: "What caused the outage this morning?",
      context: "",
      mode: "mock",
      research: true,
      lens: "general"
    },
    status: "failed",
    createdAt: "2026-11-29T00:00:00.000Z",
    updatedAt: "not-a-date",
    events: [],
    proposals: [],
    critiques: [],
    error: "seat failed"
  };
  const observed = observeCouncilRun("council-research", failed);
  assert.equal(observed.status, "failed");
  assert.equal(observed.answer, "");
  assert.equal(observed.latencyMs, null);
  assert.equal(observed.tokenCount, null);
  assert.equal(observed.researchUsed, false);

  const baseline = observeBaseline({
    answer: "The height is 8,848.86 metres.",
    proposal: {
      summary: "The height is 8,848.86 metres.",
      claims: [{ statement: "The height is 8,848.86 metres." }],
      risks: ["A rounded figure can still be wrong."],
      confidence: 0.9
    },
    startedAt: "2026-11-29T00:00:00.000Z",
    finishedAt: "2026-11-29T00:00:02.000Z"
  });
  assert.equal(baseline.status, "completed");
  assert.equal(baseline.latencyMs, 2000);
  assert.equal(baseline.confidence, "high");
  assert.equal(baseline.tokenCount, null);
  assert.equal(baseline.researchUsed, false);
});

test("mock chamber observation records an answer without reading a live provider", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "coe-reliability-mock-"));
  try {
    const store = new RunStore(path.join(dir, "runs"));
    await store.initialize();
    const council = new CouncilService(store, mockConfig());
    const prompt = caseById("rel-v1-fact-everest").prompt;
    const record = await council.runAndWait({
      question: prompt,
      context: "Use a surveyed figure.",
      mode: "mock",
      research: false
    });
    const observed = observeCouncilRun("council", record);
    assert.equal(record.status, "completed");
    assert.equal(observed.status, "completed");
    assert.equal(observed.answer.length > 0, true);
    assert.equal(observed.tokenCount, null);
    assert.equal(observed.researchUsed, false);
    assert.equal(observed.claimCount !== null && observed.claimCount > 0, true);

    const proposal = record.proposals[0];
    assert.ok(proposal);
    const baseline = observeBaseline({
      answer: renderBaselineAnswer(proposal),
      proposal,
      startedAt: record.createdAt,
      finishedAt: record.updatedAt
    });
    assert.equal(baseline.arm, "baseline");
    assert.equal(baseline.status, "completed");
    assert.equal(baseline.answer.length > 0, true);
    assert.equal(baseline.tokenCount, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function caseById(id: string): ReliabilityCase {
  const found = loadReliabilityBenchmark().find((item) => item.id === id);
  if (!found) throw new Error(`Missing reliability case ${id}.`);
  return found;
}

function observation(arm: ArmId, answer: string, extra: Partial<ArmObservation> = {}): ArmObservation {
  return {
    arm,
    status: "completed",
    answer,
    proposalText: "",
    latencyMs: 10,
    tokenCount: null,
    researchUsed: false,
    evidenceKinds: [],
    unsupportedClaimCount: null,
    claimCount: null,
    confidence: "medium",
    uncertainties: [],
    disagreements: [],
    critiqueText: "",
    ...extra
  };
}

function failedObservation(arm: ArmId): ArmObservation {
  return observation(arm, "", { status: "failed", answer: "", error: "arm failed" });
}

function axis(scored: ReturnType<typeof scoreArm>, id: ReturnType<typeof scoreArm>["axes"][number]["id"]) {
  const found = scored.axes.find((item) => item.id === id);
  if (!found) throw new Error(`Missing axis ${id}.`);
  return found;
}

function suiteOf(evalId: string, createdAt: string, results: CaseEvaluation[]): ReliabilitySuite {
  return {
    benchmarkVersion: RELIABILITY_BENCHMARK_VERSION,
    criteriaFingerprint: LOCKED_FINGERPRINT,
    evalId,
    createdAt,
    mode: "mock" as const,
    providerNote: "fixtures",
    summary: summarize(results),
    results
  };
}

function mockConfig(): RuntimeConfig {
  return {
    port: 3000,
    providerMode: "mock",
    includeVoxis: false,
    ollamaUrl: "http://127.0.0.1:9",
    openAiModel: "mock",
    anthropicModel: "mock",
    xAiModel: "mock",
    baselineAgent: "claude",
    voxisContext: false,
    voxisUrl: "http://127.0.0.1:9",
    voxisTimeoutMs: 1000,
    voxisMaxChars: 100
  };
}
