import { ARM_IDS, type ArmId, type ReliabilitySuite } from "./types.js";

export const RELIABILITY_LIMITATIONS = [
  "Objective accuracy is a phrase check against the case's known facts and forbidden claims.",
  "Relevance, calibration, contradiction detection, and critique utility are heuristic.",
  "Heuristic label scores come from phrase and trace checks. They are not human-verified scores.",
  "Latency is the run clock. This chamber record has no token count, so token totals stay empty until a provider reports usage.",
  "Estimated cost is computed only when a token count and an explicit USD-per-thousand-tokens rate are both supplied. Vendor prices are not invented. The estimate is rounded to four decimal places.",
  "Research is not assumed to help every case. The research contrast counts only cases marked research-appropriate, and only when both council arms have an objective mean.",
  "Critique is not assumed to improve the synthesis. Identification counts record marker phrases. A higher or lower accuracy after the proposal is the synthesis check.",
  "The winner uses objective means only. A gap of 0.02 or less is a tie. A subjective case stays unscored unless an objective axis has a value.",
  "Scores are stored for comparison. They do not change later chamber runs.",
  "Blind labels hide which configuration wrote an answer. The stored suite keeps the label key so a later comparison can still tell the arms apart."
].join(" ");

export function renderReliabilityReport(suite: ReliabilitySuite): string {
  const lines = [
    `Reliability benchmark ${suite.benchmarkVersion}`,
    `Criteria fingerprint ${suite.criteriaFingerprint}`,
    `Eval ${suite.evalId}`,
    `Created ${suite.createdAt}`,
    `Mode ${suite.mode}`,
    `Providers ${suite.providerNote}`,
    "",
    `Cases ${suite.summary.casesRun}: completed ${suite.summary.completedCases}, partial ${suite.summary.partialCases}, failed ${suite.summary.failedCases}`,
    "",
    "By arm",
    ...ARM_IDS.map((arm) => formatArm(arm, suite)),
    "",
    "By category",
    ...suite.summary.byCategory.flatMap((row) => [
      `${row.category} (${row.cases})`,
      ...ARM_IDS.map((arm) => `  ${arm}: objective ${metric(row.byArm[arm].objectiveMean)}, heuristic ${metric(row.byArm[arm].heuristicMean)}`)
    ]),
    "",
    "Baseline versus council",
    `Council objective mean ${metric(suite.summary.byArm.council.objectiveMean)}; baseline objective mean ${metric(suite.summary.byArm.baseline.objectiveMean)}.`,
    `Wins: baseline ${suite.summary.byArm.baseline.wins}, council ${suite.summary.byArm.council.wins}, council with research ${suite.summary.byArm["council-research"].wins}. Ties and unscored cases are not wins.`,
    "",
    "Research on versus off",
    `Research-appropriate cases: ${suite.summary.researchContrast.appropriateCases}.`,
    `Higher with research: ${suite.summary.researchContrast.researchHigher}. Lower with research: ${suite.summary.researchContrast.researchLower}. Tied: ${suite.summary.researchContrast.researchTied}.`,
    `Appropriate but unscored: ${suite.summary.researchContrast.unscoredAppropriateCases}.`,
    `Not appropriate, and not counted as a research result: ${suite.summary.researchContrast.notAppropriateCases}.`,
    "Research is not assumed to help every case.",
    "",
    "Critique",
    `Measured cases ${suite.summary.critique.measuredCases}; unmeasured ${suite.summary.critique.unmeasured}.`,
    `Weakness ${suite.summary.critique.identifiedWeakness}; unsupported assumption ${suite.summary.critique.identifiedUnsupportedAssumption}; evidence gap ${suite.summary.critique.identifiedEvidenceGap}; contradiction ${suite.summary.critique.identifiedContradiction}.`,
    `Synthesis improved ${suite.summary.critique.synthesisImproved}; synthesis not improved ${suite.summary.critique.synthesisNotImproved}; introduced an error ${suite.summary.critique.introducedError}.`,
    "Critique is not assumed to improve the synthesis.",
    "",
    "Cases",
    ...suite.results.flatMap((result) => [
      `${result.caseId} ${result.category} ${result.status} winner ${result.winner} research-appropriate ${result.researchAppropriate ? "yes" : "no"}`,
      ...ARM_IDS.map((arm) => {
        const score = result.arms[arm];
        return `  ${arm}: ${score.status} objective ${metric(score.objectiveMean)} heuristic ${metric(score.heuristicMean)} latency ${metric(score.latencyMs)} tokens ${metric(score.tokenCount)} cost ${metric(score.estimatedCostUsd)}`;
      })
    ]),
    "",
    "Failures",
    ...failureLines(suite),
    "",
    "Latency and cost",
    ...ARM_IDS.map((arm) => {
      const row = suite.summary.byArm[arm];
      return `${arm}: mean latency ${metric(row.latencyMsMean)} ms; mean tokens ${metric(row.tokenCountMean)}; estimated cost USD ${metric(row.estimatedCostUsd)}`;
    }),
    "Estimated cost is unavailable unless a token count and an explicit rate were supplied.",
    "",
    "Limitations",
    RELIABILITY_LIMITATIONS
  ];

  if (suite.regression) {
    lines.push(
      "",
      "Regression",
      `Previous ${suite.regression.previousEvalId} (${suite.regression.previousBenchmarkVersion}), comparable ${suite.regression.comparable ? "yes" : "no"}.`,
      suite.regression.reason,
      `Council objective delta ${metric(suite.regression.objectiveDelta)}.`,
      `Disappeared cases: ${suite.regression.disappearedCaseIds.length === 0 ? "none" : suite.regression.disappearedCaseIds.join(", ")}.`
    );
    const changed = suite.regression.caseDeltas.filter((item) => item.winnerChanged || (item.objectiveDelta !== null && item.objectiveDelta < 0));
    lines.push(changed.length === 0
      ? "No scored regressions on shared cases."
      : `Regressions: ${changed.map((item) => `${item.caseId} delta ${metric(item.objectiveDelta)} winner-changed ${item.winnerChanged ? "yes" : "no"}`).join("; ")}.`);
  }

  return lines.join("\n");
}

function formatArm(arm: ArmId, suite: ReliabilitySuite): string {
  const row = suite.summary.byArm[arm];
  return `${arm}: objective ${metric(row.objectiveMean)}, heuristic ${metric(row.heuristicMean)}, wins ${row.wins}, latency ${metric(row.latencyMsMean)}`;
}

function failureLines(suite: ReliabilitySuite): string[] {
  const rows = suite.results.flatMap((result) => {
    const failedArms = ARM_IDS.filter((arm) => result.arms[arm].status !== "completed");
    if (result.status === "completed" && failedArms.length === 0) return [];
    const detail = failedArms.length === 0 ? "no arm completed" : failedArms.join(", ");
    return [`${result.caseId}: ${result.status} (${detail})`];
  });
  return rows.length === 0 ? ["None."] : rows;
}

function metric(value: number | null): string {
  return value === null ? "unavailable" : String(value);
}
