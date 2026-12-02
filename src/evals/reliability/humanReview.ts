import { z } from "zod";
import { mean, roundMetric } from "./text.js";
import { applyHumanScores, evaluatorView } from "./blind.js";
import { ARM_IDS, type ArmId, type BlindLabel, type LabelScores, type ReliabilityCase, type ReliabilitySuite } from "./types.js";

export const HUMAN_HEURISTIC_MARGIN = 0.2;

export const BLIND_PACKET_INSTRUCTIONS = "Score each available answer from 0 to 5. Leave a score null when you have not scored it. The letters are not the names of the configurations.";

export const HUMAN_COMPARISON_NOTE = "Human scores and heuristic scores use different scales. Dividing a human score by 5 puts it on the same 0 to 1 range for this comparison. A gap of 0.2 or less counts as aligned. Alignment is not a human verification of the heuristic score.";

const LABELS: readonly BlindLabel[] = ["A", "B", "C"];

const scoreSchema = z.number().int().min(0).max(5).nullable().optional();

export const humanReviewFileSchema = z.object({
  benchmarkVersion: z.string().min(1),
  evalId: z.string().regex(/^[A-Za-z0-9-]{8,80}$/),
  cases: z.array(z.object({
    caseId: z.string().min(1),
    scores: z.object({
      A: scoreSchema,
      B: scoreSchema,
      C: scoreSchema
    }),
    note: z.string().optional()
  }))
});

export type HumanReviewFile = z.infer<typeof humanReviewFileSchema>;

export type ReliabilityBlindPacket = HumanReviewFile & {
  instructions: string;
  cases: Array<HumanReviewFile["cases"][number] & {
    prompt: string;
    context: string;
    answers: Array<{ label: BlindLabel; text: string | null }>;
  }>;
};

export type HumanHeuristicComparison = {
  labelsCompared: number;
  aligned: number;
  humanHigher: number;
  heuristicHigher: number;
  humanUnscored: number;
  heuristicMissing: number;
  meanAbsoluteDelta: number | null;
  byArm: Record<ArmId, { compared: number; humanMean: number | null; heuristicMean: number | null }>;
  gaps: Array<{
    caseId: string;
    label: BlindLabel;
    arm: ArmId;
    human: number;
    heuristic: number;
    delta: number;
  }>;
  note: string;
};

export function blindPacket(
  suite: ReliabilitySuite,
  cases: readonly Pick<ReliabilityCase, "id" | "prompt" | "context">[]
): ReliabilityBlindPacket {
  const byId = new Map(cases.map((item) => [item.id, item]));
  return {
    benchmarkVersion: suite.benchmarkVersion,
    evalId: suite.evalId,
    instructions: BLIND_PACKET_INSTRUCTIONS,
    cases: suite.results.map((result) => {
      const source = byId.get(result.caseId);
      if (!source) throw new Error(`No prompt is stored for ${result.caseId}.`);
      return {
        caseId: result.caseId,
        prompt: source.prompt,
        context: source.context,
        answers: evaluatorView(result.blind.presentation),
        scores: { ...result.blind.humanScores },
        note: result.blind.humanNote
      };
    })
  };
}

export function recordHumanReview(suite: ReliabilitySuite, review: HumanReviewFile): ReliabilitySuite {
  if (review.benchmarkVersion !== suite.benchmarkVersion) {
    throw new Error("The review file is for a different benchmark version.");
  }
  if (review.evalId !== suite.evalId) {
    throw new Error("The review file names a different reliability suite.");
  }

  const seen = new Set<string>();
  const known = new Set(suite.results.map((result) => result.caseId));
  for (const item of review.cases) {
    if (seen.has(item.caseId)) throw new Error(`Duplicate review for ${item.caseId}.`);
    seen.add(item.caseId);
    if (!known.has(item.caseId)) throw new Error(`Unknown reliability case ${item.caseId}.`);
  }

  const incoming = new Map(review.cases.map((item) => [item.caseId, item]));
  return {
    ...suite,
    results: suite.results.map((result) => {
      const item = incoming.get(result.caseId);
      if (!item) return result;
      return {
        ...result,
        blind: {
          ...result.blind,
          humanScores: applyHumanScores(result.blind.humanScores, item.scores),
          humanNote: item.note === undefined ? result.blind.humanNote : item.note.slice(0, 500)
        }
      };
    })
  };
}

export function compareHumanToHeuristic(suite: ReliabilitySuite): HumanHeuristicComparison {
  let labelsCompared = 0;
  let aligned = 0;
  let humanHigher = 0;
  let heuristicHigher = 0;
  let humanUnscored = 0;
  let heuristicMissing = 0;
  const deltas: number[] = [];
  const gaps: HumanHeuristicComparison["gaps"] = [];
  const perArm: Record<ArmId, { human: number[]; heuristic: number[] }> = {
    baseline: { human: [], heuristic: [] },
    council: { human: [], heuristic: [] },
    "council-research": { human: [], heuristic: [] }
  };

  for (const result of suite.results) {
    LABELS.forEach((label, index) => {
      const human = result.blind.humanScores[label];
      const heuristic = result.blind.heuristicScores[label];
      if (human === null) {
        humanUnscored += 1;
        return;
      }
      if (heuristic === null) {
        heuristicMissing += 1;
        return;
      }
      const humanUnit = human / 5;
      const delta = humanUnit - heuristic;
      labelsCompared += 1;
      deltas.push(Math.abs(delta));
      const arm = result.blind.order[index] ?? "baseline";
      perArm[arm].human.push(humanUnit);
      perArm[arm].heuristic.push(heuristic);
      if (Math.abs(delta) <= HUMAN_HEURISTIC_MARGIN) {
        aligned += 1;
        return;
      }
      if (delta > 0) humanHigher += 1;
      else heuristicHigher += 1;
      gaps.push({
        caseId: result.caseId,
        label,
        arm,
        human,
        heuristic,
        delta: roundMetric(delta)
      });
    });
  }

  return {
    labelsCompared,
    aligned,
    humanHigher,
    heuristicHigher,
    humanUnscored,
    heuristicMissing,
    meanAbsoluteDelta: mean(deltas),
    byArm: {
      baseline: armMeans(perArm.baseline),
      council: armMeans(perArm.council),
      "council-research": armMeans(perArm["council-research"])
    },
    gaps,
    note: HUMAN_COMPARISON_NOTE
  };
}

export function renderHumanComparison(suite: ReliabilitySuite, comparison: HumanHeuristicComparison): string {
  const lines = [
    "Human scores compared with heuristic labels",
    `Eval ${suite.evalId}`,
    `Labels compared: ${comparison.labelsCompared}`,
    `Aligned within ${HUMAN_HEURISTIC_MARGIN}: ${comparison.aligned}`,
    `Human higher: ${comparison.humanHigher}`,
    `Heuristic higher: ${comparison.heuristicHigher}`,
    `Human scores left null: ${comparison.humanUnscored}`,
    `Human scores with no heuristic: ${comparison.heuristicMissing}`,
    `Mean absolute difference on a 0 to 1 scale: ${comparison.meanAbsoluteDelta === null ? "unavailable" : comparison.meanAbsoluteDelta}`,
    comparison.note,
    "",
    "By configuration, using the stored label key:",
    ...ARM_IDS.map((arm) => {
      const row = comparison.byArm[arm];
      return `${arm}: compared ${row.compared}, human mean ${metric(row.humanMean)}, heuristic mean ${metric(row.heuristicMean)}`;
    }),
    "",
    "Gaps larger than the alignment margin:"
  ];
  if (comparison.gaps.length === 0) {
    lines.push("None.");
  } else {
    for (const gap of comparison.gaps.slice(0, 15)) {
      lines.push(`${gap.caseId} ${gap.label} (${gap.arm}) human ${gap.human} heuristic ${gap.heuristic} delta ${gap.delta}`);
    }
    if (comparison.gaps.length > 15) {
      lines.push(`${comparison.gaps.length - 15} more gaps are stored with the suite's human scores.`);
    }
  }
  return lines.join("\n");
}

function armMeans(values: { human: number[]; heuristic: number[] }): HumanHeuristicComparison["byArm"][ArmId] {
  return {
    compared: values.human.length,
    humanMean: mean(values.human),
    heuristicMean: mean(values.heuristic)
  };
}

function metric(value: number | null): string {
  return value === null ? "unavailable" : String(value);
}
