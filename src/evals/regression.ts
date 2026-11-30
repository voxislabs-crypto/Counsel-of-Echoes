import type { EvalSuiteResult } from "./schemas.js";

export type SuiteRegression = {
  previousEvalId: string;
  councilScoreDelta: number;
  baselineScoreDelta: number;
  councilWinDelta: number;
  caseDeltas: Array<{
    caseId: string;
    councilDelta: number;
    baselineDelta: number;
    winnerChanged: boolean;
  }>;
};

export function compareSuites(current: EvalSuiteResult, previous: EvalSuiteResult): SuiteRegression {
  const previousById = new Map(previous.results.map((result) => [result.case.id, result]));
  const caseDeltas = current.results.flatMap((result) => {
    const earlier = previousById.get(result.case.id);
    if (!earlier) return [];
    return [{
      caseId: result.case.id,
      councilDelta: round(result.councilScore.total - earlier.councilScore.total),
      baselineDelta: round(result.baselineScore.total - earlier.baselineScore.total),
      winnerChanged: result.winner !== earlier.winner
    }];
  });

  return {
    previousEvalId: previous.evalId,
    councilScoreDelta: round(current.summary.averageCouncilScore - previous.summary.averageCouncilScore),
    baselineScoreDelta: round(current.summary.averageBaselineScore - previous.summary.averageBaselineScore),
    councilWinDelta: current.summary.councilWins - previous.summary.councilWins,
    caseDeltas
  };
}

function round(value: number): number {
  return Number(value.toFixed(2));
}
