import { mean, roundMetric } from "./text.js";
import {
  ARM_IDS,
  RELIABILITY_CATEGORIES,
  type ArmId,
  type ArmScore,
  type CaseEvaluation,
  type CritiqueEffect,
  type ReliabilityRegression,
  type ReliabilitySuite,
  type ReliabilitySummary
} from "./types.js";

const TIE_MARGIN = 0.02;

export function pickWinner(arms: Record<ArmId, ArmScore>): CaseEvaluation["winner"] {
  const scored = ARM_IDS.flatMap((arm) => {
    const value = arms[arm].objectiveMean;
    return value === null ? [] : [{ arm, value }];
  });
  if (scored.length === 0) return "unscored";
  const best = Math.max(...scored.map((item) => item.value));
  const leaders = scored.filter((item) => best - item.value <= TIE_MARGIN);
  return leaders.length === 1 ? leaders[0].arm : "tie";
}

export function caseStatus(arms: Record<ArmId, ArmScore>): CaseEvaluation["status"] {
  const statuses = ARM_IDS.map((arm) => arms[arm].status);
  if (statuses.every((status) => status === "completed")) return "completed";
  if (statuses.some((status) => status === "completed")) return "partial";
  return "failed";
}

export function summarize(results: readonly CaseEvaluation[]): ReliabilitySummary {
  const byArm = {
    baseline: armRollup(results, "baseline"),
    council: armRollup(results, "council"),
    "council-research": armRollup(results, "council-research")
  };

  return {
    casesRun: results.length,
    completedCases: results.filter((result) => result.status === "completed").length,
    partialCases: results.filter((result) => result.status === "partial").length,
    failedCases: results.filter((result) => result.status === "failed").length,
    byArm,
    byCategory: RELIABILITY_CATEGORIES.flatMap((category) => {
      const rows = results.filter((result) => result.category === category);
      if (rows.length === 0) return [];
      return [{
        category,
        cases: rows.length,
        byArm: {
          baseline: categoryMeans(rows, "baseline"),
          council: categoryMeans(rows, "council"),
          "council-research": categoryMeans(rows, "council-research")
        }
      }];
    }),
    researchContrast: researchContrast(results),
    critique: critiqueCounts(results)
  };
}

export function compareReliability(current: ReliabilitySuite, previous: ReliabilitySuite): ReliabilityRegression {
  const previousIds = new Set(previous.results.map((result) => result.caseId));
  const currentIds = new Set(current.results.map((result) => result.caseId));
  const disappearedCaseIds = [...previousIds].filter((id) => !currentIds.has(id)).sort();
  const versionMatches = current.benchmarkVersion === previous.benchmarkVersion;
  const fingerprintMatches = current.criteriaFingerprint === previous.criteriaFingerprint;
  const comparable = versionMatches && fingerprintMatches;

  if (!comparable) {
    return {
      previousEvalId: previous.evalId,
      previousBenchmarkVersion: previous.benchmarkVersion,
      comparable: false,
      reason: versionMatches
        ? "Scoring criteria changed without a matching fingerprint, so score deltas were not computed."
        : "Benchmark versions differ, so score deltas are not comparable.",
      objectiveDelta: null,
      disappearedCaseIds,
      caseDeltas: []
    };
  }

  const previousById = new Map(previous.results.map((result) => [result.caseId, result]));
  const caseDeltas = current.results.flatMap((result) => {
    const earlier = previousById.get(result.caseId);
    if (!earlier) return [];
    const currentMean = result.arms.council.objectiveMean;
    const previousMean = earlier.arms.council.objectiveMean;
    return [{
      caseId: result.caseId,
      objectiveDelta: currentMean === null || previousMean === null
        ? null
        : roundMetric(currentMean - previousMean),
      winnerChanged: result.winner !== earlier.winner
    }];
  });

  const paired = caseDeltas.flatMap((item) => {
    const result = current.results.find((row) => row.caseId === item.caseId);
    const earlier = previousById.get(item.caseId);
    const currentMean = result?.arms.council.objectiveMean;
    const previousMean = earlier?.arms.council.objectiveMean;
    if (currentMean === null || currentMean === undefined || previousMean === null || previousMean === undefined) {
      return [];
    }
    return [{ currentMean, previousMean }];
  });
  const currentMean = mean(paired.map((item) => item.currentMean));
  const previousMean = mean(paired.map((item) => item.previousMean));

  return {
    previousEvalId: previous.evalId,
    previousBenchmarkVersion: previous.benchmarkVersion,
    comparable: true,
    reason: "Council objective-mean delta on shared cases with a score on both runs.",
    objectiveDelta: currentMean === null || previousMean === null ? null : roundMetric(currentMean - previousMean),
    disappearedCaseIds,
    caseDeltas
  };
}

function armRollup(results: readonly CaseEvaluation[], arm: ArmId): ReliabilitySummary["byArm"][ArmId] {
  const scores = results.map((result) => result.arms[arm]);
  return {
    objectiveMean: mean(scores.flatMap((score) => score.objectiveMean === null ? [] : [score.objectiveMean])),
    heuristicMean: mean(scores.flatMap((score) => score.heuristicMean === null ? [] : [score.heuristicMean])),
    wins: results.filter((result) => result.winner === arm).length,
    latencyMsMean: mean(scores.flatMap((score) => score.latencyMs === null ? [] : [score.latencyMs])),
    tokenCountMean: mean(scores.flatMap((score) => score.tokenCount === null ? [] : [score.tokenCount])),
    estimatedCostUsd: sumMoney(scores.flatMap((score) => score.estimatedCostUsd === null ? [] : [score.estimatedCostUsd]))
  };
}

function sumMoney(values: number[]): number | null {
  if (values.length === 0) return null;
  const total = values.reduce((sum, value) => sum + value, 0);
  return Math.round(total * 10000) / 10000;
}

function categoryMeans(
  results: readonly CaseEvaluation[],
  arm: ArmId
): { objectiveMean: number | null; heuristicMean: number | null } {
  const scores = results.map((result) => result.arms[arm]);
  return {
    objectiveMean: mean(scores.flatMap((score) => score.objectiveMean === null ? [] : [score.objectiveMean])),
    heuristicMean: mean(scores.flatMap((score) => score.heuristicMean === null ? [] : [score.heuristicMean]))
  };
}

function researchContrast(results: readonly CaseEvaluation[]): ReliabilitySummary["researchContrast"] {
  const appropriate = results.filter((result) => result.researchAppropriate);
  let researchHigher = 0;
  let researchLower = 0;
  let researchTied = 0;
  let unscoredAppropriateCases = 0;
  for (const result of appropriate) {
    const council = result.arms.council.objectiveMean;
    const research = result.arms["council-research"].objectiveMean;
    if (council === null || research === null) {
      unscoredAppropriateCases += 1;
      continue;
    }
    const gap = research - council;
    if (Math.abs(gap) <= TIE_MARGIN) researchTied += 1;
    else if (gap > 0) researchHigher += 1;
    else researchLower += 1;
  }
  return {
    appropriateCases: appropriate.length,
    researchHigher,
    researchLower,
    researchTied,
    notAppropriateCases: results.length - appropriate.length,
    unscoredAppropriateCases
  };
}

function critiqueCounts(results: readonly CaseEvaluation[]): ReliabilitySummary["critique"] {
  const merged = results.map((result) => mergeCritique(result));
  const measured = merged.filter((effect) => !effectUnmeasured(effect));
  return {
    measuredCases: measured.length,
    identifiedWeakness: countTrue(merged, "identifiedWeakness"),
    identifiedUnsupportedAssumption: countTrue(merged, "identifiedUnsupportedAssumption"),
    identifiedEvidenceGap: countTrue(merged, "identifiedEvidenceGap"),
    identifiedContradiction: countTrue(merged, "identifiedContradiction"),
    synthesisImproved: countTrue(merged, "synthesisImproved"),
    synthesisNotImproved: merged.filter((effect) => effect.synthesisImproved === false).length,
    introducedError: countTrue(merged, "introducedError"),
    unmeasured: merged.length - measured.length
  };
}

function mergeCritique(result: CaseEvaluation): CritiqueEffect {
  const effects = [result.arms.council.critiqueEffect, result.arms["council-research"].critiqueEffect];
  const pick = (key: keyof CritiqueEffect): boolean | null => {
    const values = effects.map((effect) => effect[key]).filter((value): value is boolean => value !== null);
    if (values.length === 0) return null;
    return values.some((value) => value);
  };
  return {
    identifiedWeakness: pick("identifiedWeakness"),
    identifiedUnsupportedAssumption: pick("identifiedUnsupportedAssumption"),
    identifiedEvidenceGap: pick("identifiedEvidenceGap"),
    identifiedContradiction: pick("identifiedContradiction"),
    synthesisImproved: pick("synthesisImproved"),
    introducedError: pick("introducedError")
  };
}

function effectUnmeasured(effect: CritiqueEffect): boolean {
  return effect.identifiedWeakness === null
    && effect.identifiedUnsupportedAssumption === null
    && effect.identifiedEvidenceGap === null
    && effect.identifiedContradiction === null
    && effect.synthesisImproved === null
    && effect.introducedError === null;
}

function countTrue(effects: CritiqueEffect[], key: keyof CritiqueEffect): number {
  return effects.filter((effect) => effect[key] === true).length;
}
