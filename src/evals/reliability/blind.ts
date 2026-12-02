import { hashString } from "./text.js";
import type { ArmId, ArmObservation, BlindLabel, BlindSlot, LabelScores } from "./types.js";
import { ARM_IDS } from "./types.js";

const LABELS: readonly BlindLabel[] = ["A", "B", "C"];

export function blindOrder(caseId: string): [ArmId, ArmId, ArmId] {
  const arms = [...ARM_IDS];
  let seed = hashString(`reliability-v1:${caseId}`);
  for (let index = arms.length - 1; index > 0; index -= 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const swap = seed % (index + 1);
    const current = arms[index];
    arms[index] = arms[swap] ?? current;
    arms[swap] = current;
  }
  return [arms[0] ?? "baseline", arms[1] ?? "council", arms[2] ?? "council-research"];
}

export function presentBlind(
  order: [ArmId, ArmId, ArmId],
  observations: Record<ArmId, ArmObservation>
): [BlindSlot, BlindSlot, BlindSlot] {
  return order.map((arm, index) => {
    const observation = observations[arm];
    const available = observation.status === "completed" && observation.answer.trim().length > 0;
    return {
      label: LABELS[index] ?? "A",
      available,
      text: available ? observation.answer : null
    };
  }) as [BlindSlot, BlindSlot, BlindSlot];
}

export function evaluatorView(presentation: readonly BlindSlot[]): Array<{ label: BlindLabel; text: string | null }> {
  return presentation.map((slot) => ({
    label: slot.label,
    text: slot.available ? slot.text : null
  }));
}

export function emptyLabelScores(): LabelScores {
  return { A: null, B: null, C: null };
}

export function applyHumanScores(scores: LabelScores, incoming: Partial<LabelScores>): LabelScores {
  return {
    A: readHumanScore(incoming.A, scores.A),
    B: readHumanScore(incoming.B, scores.B),
    C: readHumanScore(incoming.C, scores.C)
  };
}

function readHumanScore(incoming: number | null | undefined, previous: number | null): number | null {
  if (incoming === undefined) return previous;
  if (incoming === null) return null;
  if (!Number.isInteger(incoming) || incoming < 0 || incoming > 5) {
    throw new Error("A human score is an integer from 0 to 5, or null when it is missing.");
  }
  return incoming;
}

export function heuristicLabelScores(
  order: [ArmId, ArmId, ArmId],
  means: Record<ArmId, number | null>
): LabelScores {
  const scores = emptyLabelScores();
  order.forEach((arm, index) => {
    const label = LABELS[index];
    if (!label) return;
    const mean = means[arm];
    scores[label] = mean === null ? null : Math.round(mean * 100) / 100;
  });
  return scores;
}
