import { caseStatus, compareReliability, pickWinner, summarize } from "./aggregate.js";
import { blindOrder, emptyLabelScores, heuristicLabelScores, presentBlind } from "./blind.js";
import { reliabilityCriteriaFingerprint } from "./benchmarkV1.js";
import { scoreArm, type CostRate } from "./score.js";
import {
  RELIABILITY_BENCHMARK_VERSION,
  type ArmId,
  type ArmObservation,
  type ArmScore,
  type CaseEvaluation,
  type ReliabilityCase,
  type ReliabilitySuite
} from "./types.js";

export type ArmRequest = {
  caseId: string;
  arm: ArmId;
  question: string;
  context: string;
  research: boolean;
};

export type ArmRunner = (request: ArmRequest) => Promise<ArmObservation>;

const ARM_PLAN: ReadonlyArray<{ arm: ArmId; research: boolean }> = [
  { arm: "baseline", research: false },
  { arm: "council", research: false },
  { arm: "council-research", research: true }
];

export async function runReliabilitySuite(options: {
  cases: readonly ReliabilityCase[];
  runArm: ArmRunner;
  mode: ReliabilitySuite["mode"];
  providerNote: string | (() => string);
  createdAt: string;
  evalId: string;
  previous?: ReliabilitySuite;
  costRate?: CostRate;
}): Promise<ReliabilitySuite> {
  if (options.cases.length === 0) {
    throw new Error("A reliability suite needs at least one case.");
  }
  if (!options.createdAt) {
    throw new Error("createdAt is required so scoring does not read the clock.");
  }

  const results: CaseEvaluation[] = [];
  for (const caseInput of options.cases) {
    const observations = emptyObservations();
    for (const step of ARM_PLAN) {
      const request: ArmRequest = {
        caseId: caseInput.id,
        arm: step.arm,
        question: caseInput.prompt,
        context: caseInput.context,
        research: step.research
      };
      try {
        const observation = await options.runArm(request);
        observations[step.arm] = { ...observation, arm: step.arm };
      } catch (error) {
        observations[step.arm] = failedObservation(step.arm, error instanceof Error ? error.message : "The arm runner failed.");
      }
    }
    results.push(evaluateCase(caseInput, observations, options.costRate));
  }

  const suite: ReliabilitySuite = {
    benchmarkVersion: RELIABILITY_BENCHMARK_VERSION,
    criteriaFingerprint: reliabilityCriteriaFingerprint(options.cases),
    evalId: options.evalId,
    createdAt: options.createdAt,
    mode: options.mode,
    providerNote: typeof options.providerNote === "function" ? options.providerNote() : options.providerNote,
    summary: summarize(results),
    results
  };
  if (options.previous) {
    suite.regression = compareReliability(suite, options.previous);
  }
  return suite;
}

export function evaluateCase(
  caseInput: ReliabilityCase,
  observations: Record<ArmId, ArmObservation>,
  rate?: CostRate
): CaseEvaluation {
  const arms = {
    baseline: scoreArm(caseInput, observations.baseline, rate),
    council: scoreArm(caseInput, observations.council, rate),
    "council-research": scoreArm(caseInput, observations["council-research"], rate)
  };
  const order = blindOrder(caseInput.id);
  return {
    caseId: caseInput.id,
    category: caseInput.category,
    researchAppropriate: caseInput.research.appropriate,
    status: caseStatus(arms),
    winner: pickWinner(arms),
    arms,
    blind: {
      order,
      presentation: presentBlind(order, observations),
      humanScores: emptyLabelScores(),
      humanNote: "",
      heuristicScores: heuristicLabelScores(order, heuristicMeans(arms)),
      heuristicSource: "phrase-and-trace-check"
    }
  };
}

function heuristicMeans(arms: Record<ArmId, ArmScore>): Record<ArmId, number | null> {
  return {
    baseline: arms.baseline.heuristicMean,
    council: arms.council.heuristicMean,
    "council-research": arms["council-research"].heuristicMean
  };
}

function emptyObservations(): Record<ArmId, ArmObservation> {
  return {
    baseline: failedObservation("baseline", "The arm was not run."),
    council: failedObservation("council", "The arm was not run."),
    "council-research": failedObservation("council-research", "The arm was not run.")
  };
}

function failedObservation(arm: ArmId, error: string): ArmObservation {
  return {
    arm,
    status: "failed",
    answer: "",
    proposalText: "",
    latencyMs: null,
    tokenCount: null,
    researchUsed: false,
    evidenceKinds: [],
    unsupportedClaimCount: null,
    claimCount: null,
    confidence: null,
    uncertainties: [],
    disagreements: [],
    critiqueText: "",
    error
  };
}
