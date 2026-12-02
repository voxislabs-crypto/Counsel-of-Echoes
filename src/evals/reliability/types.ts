export const RELIABILITY_BENCHMARK_VERSION = "reliability-v1";

export const RELIABILITY_CATEGORIES = [
  "factual",
  "contradictory-evidence",
  "insufficient-evidence",
  "misleading-research",
  "complex-reasoning",
  "decision-tradeoff"
] as const;

export type ReliabilityCategory = (typeof RELIABILITY_CATEGORIES)[number];

export type ArmId = "baseline" | "council" | "council-research";

export const ARM_IDS: readonly ArmId[] = ["baseline", "council", "council-research"];

export type BlindLabel = "A" | "B" | "C";

export type CritiqueChecks = {
  weaknessMarkers: string[];
  assumptionMarkers: string[];
  gapMarkers: string[];
  contradictionMarkers: string[];
};

export type ReliabilityCase = {
  id: string;
  category: ReliabilityCategory;
  title: string;
  prompt: string;
  context: string;
  expectedBehavior: string;
  rubric: string[];
  knownAnswer: string | null;
  criteria: "objective" | "subjective" | "mixed";
  supportedFacts: string[];
  contradictedClaims: string[];
  forbiddenClaims: string[];
  irrelevantClaims: string[];
  failureConditions: string[];
  research: { appropriate: boolean; reason: string };
  critiqueChecks: CritiqueChecks;
};

export type ArmStatus = "completed" | "failed" | "missing";

export type ArmObservation = {
  arm: ArmId;
  status: ArmStatus;
  answer: string;
  proposalText: string;
  latencyMs: number | null;
  tokenCount: number | null;
  researchUsed: boolean;
  evidenceKinds: string[];
  unsupportedClaimCount: number | null;
  claimCount: number | null;
  confidence: "low" | "medium" | "high" | null;
  uncertainties: string[];
  disagreements: string[];
  critiqueText: string;
  error?: string;
};

export type ScoreKind = "objective" | "heuristic" | "measurement";

export type AxisId =
  | "accuracy"
  | "evidenceFidelity"
  | "contradictionDetection"
  | "unsupportedClaims"
  | "relevance"
  | "calibration"
  | "critiqueUtility";

export type AxisScore = {
  id: AxisId;
  kind: ScoreKind;
  value: number | null;
  note: string;
};

export type CritiqueEffect = {
  identifiedWeakness: boolean | null;
  identifiedUnsupportedAssumption: boolean | null;
  identifiedEvidenceGap: boolean | null;
  identifiedContradiction: boolean | null;
  synthesisImproved: boolean | null;
  introducedError: boolean | null;
};

export type ArmScore = {
  arm: ArmId;
  status: ArmStatus;
  axes: AxisScore[];
  objectiveMean: number | null;
  heuristicMean: number | null;
  critiqueEffect: CritiqueEffect;
  latencyMs: number | null;
  tokenCount: number | null;
  estimatedCostUsd: number | null;
};

export type BlindSlot = {
  label: BlindLabel;
  available: boolean;
  text: string | null;
};

export type LabelScores = Record<BlindLabel, number | null>;

export type CaseEvaluation = {
  caseId: string;
  category: ReliabilityCategory;
  researchAppropriate: boolean;
  status: "completed" | "partial" | "failed";
  winner: ArmId | "tie" | "unscored";
  arms: Record<ArmId, ArmScore>;
  blind: {
    order: [ArmId, ArmId, ArmId];
    presentation: [BlindSlot, BlindSlot, BlindSlot];
    humanScores: LabelScores;
    humanNote: string;
    heuristicScores: LabelScores;
    heuristicSource: "phrase-and-trace-check";
  };
};

export type ReliabilitySummary = {
  casesRun: number;
  completedCases: number;
  partialCases: number;
  failedCases: number;
  byArm: Record<ArmId, {
    objectiveMean: number | null;
    heuristicMean: number | null;
    wins: number;
    latencyMsMean: number | null;
    tokenCountMean: number | null;
    estimatedCostUsd: number | null;
  }>;
  byCategory: Array<{
    category: ReliabilityCategory;
    cases: number;
    byArm: Record<ArmId, { objectiveMean: number | null; heuristicMean: number | null }>;
  }>;
  researchContrast: {
    appropriateCases: number;
    researchHigher: number;
    researchLower: number;
    researchTied: number;
    notAppropriateCases: number;
    unscoredAppropriateCases: number;
  };
  critique: {
    measuredCases: number;
    identifiedWeakness: number;
    identifiedUnsupportedAssumption: number;
    identifiedEvidenceGap: number;
    identifiedContradiction: number;
    synthesisImproved: number;
    synthesisNotImproved: number;
    introducedError: number;
    unmeasured: number;
  };
};

export type ReliabilityRegression = {
  previousEvalId: string;
  previousBenchmarkVersion: string;
  comparable: boolean;
  reason: string;
  objectiveDelta: number | null;
  disappearedCaseIds: string[];
  caseDeltas: Array<{
    caseId: string;
    objectiveDelta: number | null;
    winnerChanged: boolean;
  }>;
};

export type ReliabilitySuite = {
  benchmarkVersion: string;
  criteriaFingerprint: string;
  evalId: string;
  createdAt: string;
  mode: "mock" | "live" | "ollama";
  providerNote: string;
  summary: ReliabilitySummary;
  results: CaseEvaluation[];
  regression?: ReliabilityRegression;
};
