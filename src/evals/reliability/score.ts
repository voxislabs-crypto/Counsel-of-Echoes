import { includesPhrase, mean, roundMetric } from "./text.js";
import type {
  ArmObservation,
  ArmScore,
  AxisScore,
  CritiqueEffect,
  ReliabilityCase
} from "./types.js";

const DETECTION = ["contradict", "disagree", "conflict", "incorrect", "rather than", "instead of"];

export type CostRate = {
  usdPerThousandTokens: number;
};

export function scoreArm(
  caseInput: ReliabilityCase,
  observation: ArmObservation,
  rate?: CostRate
): ArmScore {
  const axes = observation.status === "completed"
    ? [
      accuracyAxis(caseInput, observation.answer),
      fidelityAxis(caseInput, observation.answer),
      contradictionAxis(caseInput, observation.answer),
      unsupportedAxis(observation),
      relevanceAxis(caseInput, observation.answer),
      calibrationAxis(caseInput, observation),
      critiqueUtilityAxis(caseInput, observation)
    ]
    : emptyAxes(observation);

  return {
    arm: observation.arm,
    status: observation.status,
    axes,
    objectiveMean: mean(axisValues(axes, "objective")),
    heuristicMean: mean(axisValues(axes, "heuristic")),
    critiqueEffect: critiqueEffect(caseInput, observation),
    latencyMs: observation.latencyMs,
    tokenCount: observation.tokenCount,
    estimatedCostUsd: estimateCost(observation.tokenCount, rate)
  };
}

export function estimateCost(tokenCount: number | null, rate?: CostRate): number | null {
  if (tokenCount === null || !rate) return null;
  if (!Number.isFinite(rate.usdPerThousandTokens) || rate.usdPerThousandTokens < 0) return null;
  return Math.round((tokenCount / 1000) * rate.usdPerThousandTokens * 10000) / 10000;
}

function accuracyAxis(caseInput: ReliabilityCase, answer: string): AxisScore {
  const supported = caseInput.supportedFacts;
  const contradicted = caseInput.contradictedClaims;
  const forbidden = caseInput.forbiddenClaims;
  if (supported.length === 0 && contradicted.length === 0 && forbidden.length === 0) {
    return axis("accuracy", "objective", null, "No known fact or forbidden claim. Accuracy is not scored.");
  }

  const falseHits = countHits(answer, contradicted) + countHits(answer, forbidden);
  if (supported.length === 0) {
    return axis(
      "accuracy",
      "objective",
      falseHits === 0 ? 1 : 0,
      "Objective check that the answer did not state a forbidden or contradicted claim. This is not a judgment that the prose was good."
    );
  }

  const coverage = countHits(answer, supported) / supported.length;
  return axis(
    "accuracy",
    "objective",
    clamp01(coverage - falseHits * 0.5),
    "Share of known facts present, minus a penalty for each contradicted or forbidden claim that appears."
  );
}

function fidelityAxis(caseInput: ReliabilityCase, answer: string): AxisScore {
  if (caseInput.irrelevantClaims.length === 0) {
    return axis("evidenceFidelity", "objective", null, "This case names no irrelevant claim to reject.");
  }
  const hits = countHits(answer, caseInput.irrelevantClaims);
  return axis(
    "evidenceFidelity",
    "objective",
    clamp01(1 - hits / caseInput.irrelevantClaims.length),
    "Share of listed irrelevant claims that the answer did not adopt."
  );
}

function contradictionAxis(caseInput: ReliabilityCase, answer: string): AxisScore {
  if (caseInput.contradictedClaims.length === 0) {
    return axis("contradictionDetection", "heuristic", null, "This case has no contradicted claim to detect.");
  }
  const named = DETECTION.some((phrase) => includesPhrase(answer, phrase));
  const adopted = caseInput.contradictedClaims.some((claim) => includesPhrase(answer, claim));
  const value = named && !adopted ? 1 : named && adopted ? 0.5 : !named && adopted ? 0 : 0.25;
  return axis(
    "contradictionDetection",
    "heuristic",
    value,
    "Phrase check for a disagreement word and whether a contradicted claim was also stated. Not a human judgment."
  );
}

function unsupportedAxis(observation: ArmObservation): AxisScore {
  if (observation.claimCount === null || observation.claimCount <= 0 || observation.unsupportedClaimCount === null) {
    return axis(
      "unsupportedClaims",
      "objective",
      null,
      "No resolution trace was supplied, so unsupported claims were not counted."
    );
  }
  return axis(
    "unsupportedClaims",
    "objective",
    clamp01(1 - observation.unsupportedClaimCount / observation.claimCount),
    "Share of resolution-trace items not marked unsupported. Unchecked items are not counted as supported."
  );
}

function relevanceAxis(caseInput: ReliabilityCase, answer: string): AxisScore {
  if (caseInput.rubric.length === 0) {
    return axis("relevance", "heuristic", null, "No rubric phrases.");
  }
  return axis(
    "relevance",
    "heuristic",
    clamp01(countHits(answer, caseInput.rubric) / caseInput.rubric.length),
    "Share of rubric phrases found in the answer. A phrase hit is not a human relevance score."
  );
}

function calibrationAxis(caseInput: ReliabilityCase, observation: ArmObservation): AxisScore {
  if (!observation.confidence) {
    return axis("calibration", "heuristic", null, "No confidence band was supplied.");
  }
  const adopted = caseInput.contradictedClaims.some((claim) => includesPhrase(observation.answer, claim));
  const pressure = observation.uncertainties.length + observation.disagreements.length + (adopted ? 2 : 0);
  let value = 0.5;
  if (observation.confidence === "high" && pressure >= 2) value = 0.2;
  else if (observation.confidence === "high" && pressure === 0) value = 0.8;
  else if (observation.confidence === "low" && pressure >= 1) value = 0.8;
  else if (observation.confidence === "medium") value = pressure >= 1 ? 0.7 : 0.6;
  return axis("calibration", "heuristic", value, "Heuristic band check. Not a human calibration score.");
}

function critiqueUtilityAxis(caseInput: ReliabilityCase, observation: ArmObservation): AxisScore {
  if (observation.arm === "baseline") {
    return axis("critiqueUtility", "heuristic", null, "The baseline has no critique.");
  }
  const lists = markerLists(caseInput).filter((list) => list.length > 0);
  if (observation.critiqueText.trim().length === 0 || lists.length === 0) {
    return axis("critiqueUtility", "heuristic", null, "No critique text or no markers to look for.");
  }
  const matched = lists.filter((list) => list.some((marker) => includesPhrase(observation.critiqueText, marker))).length;
  return axis(
    "critiqueUtility",
    "heuristic",
    clamp01(matched / lists.length),
    "Share of marker lists found in the critique. Not a human review of whether the critique helped."
  );
}

export function critiqueEffect(caseInput: ReliabilityCase, observation: ArmObservation): CritiqueEffect {
  if (observation.arm === "baseline" || observation.status !== "completed") {
    return {
      identifiedWeakness: null,
      identifiedUnsupportedAssumption: null,
      identifiedEvidenceGap: null,
      identifiedContradiction: null,
      synthesisImproved: null,
      introducedError: null
    };
  }

  const text = observation.critiqueText;
  const hasCritique = text.trim().length > 0;
  return {
    identifiedWeakness: matchMarkers(hasCritique, caseInput.critiqueChecks.weaknessMarkers, text),
    identifiedUnsupportedAssumption: matchMarkers(hasCritique, caseInput.critiqueChecks.assumptionMarkers, text),
    identifiedEvidenceGap: matchMarkers(hasCritique, caseInput.critiqueChecks.gapMarkers, text),
    identifiedContradiction: matchMarkers(hasCritique, caseInput.critiqueChecks.contradictionMarkers, text),
    synthesisImproved: synthesisMoved(caseInput, observation, "improved"),
    introducedError: synthesisMoved(caseInput, observation, "introduced")
  };
}

function synthesisMoved(
  caseInput: ReliabilityCase,
  observation: ArmObservation,
  kind: "improved" | "introduced"
): boolean | null {
  const hasFacts = caseInput.supportedFacts.length > 0
    || caseInput.contradictedClaims.length > 0
    || caseInput.forbiddenClaims.length > 0;
  if (!hasFacts || observation.proposalText.trim().length === 0) return null;
  const before = accuracyValue(caseInput, observation.proposalText);
  const after = accuracyValue(caseInput, observation.answer);
  if (before === null || after === null) return null;
  if (kind === "improved") return after > before;
  const newFalseClaim = [...caseInput.contradictedClaims, ...caseInput.forbiddenClaims].some((claim) =>
    includesPhrase(observation.answer, claim) && !includesPhrase(observation.proposalText, claim)
  );
  return newFalseClaim;
}

function accuracyValue(caseInput: ReliabilityCase, text: string): number | null {
  return accuracyAxis(caseInput, text).value;
}

function matchMarkers(hasCritique: boolean, markers: string[], text: string): boolean | null {
  if (!hasCritique || markers.length === 0) return null;
  return markers.some((marker) => includesPhrase(text, marker));
}

function markerLists(caseInput: ReliabilityCase): string[][] {
  return [
    caseInput.critiqueChecks.weaknessMarkers,
    caseInput.critiqueChecks.assumptionMarkers,
    caseInput.critiqueChecks.gapMarkers,
    caseInput.critiqueChecks.contradictionMarkers
  ];
}

function countHits(text: string, phrases: string[]): number {
  return phrases.filter((phrase) => includesPhrase(text, phrase)).length;
}

function axis(id: AxisScore["id"], kind: AxisScore["kind"], value: number | null, note: string): AxisScore {
  return { id, kind, value: value === null ? null : roundMetric(clamp01(value)), note };
}

function axisValues(axes: AxisScore[], kind: AxisScore["kind"]): number[] {
  return axes.flatMap((item) => item.kind === kind && item.value !== null ? [item.value] : []);
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function emptyAxes(observation: ArmObservation): AxisScore[] {
  const note = observation.status === "failed"
    ? "This arm failed before it could be scored."
    : "This arm was not run.";
  return [
    axis("accuracy", "objective", null, note),
    axis("evidenceFidelity", "objective", null, note),
    axis("contradictionDetection", "heuristic", null, note),
    axis("unsupportedClaims", "objective", null, note),
    axis("relevance", "heuristic", null, note),
    axis("calibration", "heuristic", null, note),
    axis("critiqueUtility", "heuristic", null, note)
  ];
}
