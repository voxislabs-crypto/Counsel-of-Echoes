import type { ResolutionTraceItem } from "../core/schemas.js";

const EXCERPT_CHARS = 600;
const OBJECTIVE_CHARS = 4000;

export type BlackboardSummaryInput = {
  runId: string;
  plan: string;
  nextActions: string[];
  dissent: string[];
  confidence: {
    confidenceBand: string;
    claimScore: number;
    consensus: string;
    evidence: string;
  };
  resolutionTrace: ResolutionTraceItem[];
  tool: string;
  researchWarnings: string[];
};

/**
 * The blackboard receives the ask plus a short folded excerpt.
 * It does not receive the conversation transcript.
 */
export function blackboardObjective(question: string, foldedSummary: string): string {
  const ask = question.trim().slice(0, 3200);
  const seed = foldedSummary.trim().replace(/\s+/g, " ").slice(0, EXCERPT_CHARS);
  if (!seed || ask.includes(seed)) return ask.slice(0, OBJECTIVE_CHARS);
  return `${ask}\n\nThread excerpt: ${seed}`.slice(0, OBJECTIVE_CHARS);
}

export function blackboardOfferSuffix(reason: string): string {
  return `\n\nThis could use the blackboard: ${reason} Reply yes to have the seats coordinate, or keep going here. Nothing will run until you confirm. Forge will not be invoked.`;
}

export function blackboardNeedsObjectiveCopy(): string {
  return "Name the objective the seats should coordinate on, or keep talking here. No blackboard session has started, and Forge has not been asked.";
}

export function blackboardSummary(result: BlackboardSummaryInput): string {
  const actions = result.nextActions
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 4)
    .map((line) => `- ${line.slice(0, 240)}`);
  const dissent = result.dissent
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 4)
    .map((line) => `- ${line.slice(0, 240)}`);
  const trace = result.resolutionTrace.slice(0, 6).map((item) => {
    const statement = item.statement.trim().slice(0, 160);
    return `- ${item.disposition} (${item.evidenceStatus}): ${statement}`;
  });
  const score = Number.isFinite(result.confidence.claimScore)
    ? result.confidence.claimScore.toFixed(2)
    : "unknown";
  return [
    `Blackboard session ${result.runId} finished.`,
    `The three Council seats researched in parallel using ${result.tool}, challenged each other on the shared workspace, and left a plan. Forge was not invoked. This is not a chamber verdict.`,
    ...(result.researchWarnings.length > 0 ? [`Live research warnings: ${result.researchWarnings.join("; ")}`] : ["Research status: no live source failures were reported."]),
    "",
    result.plan.trim(),
    "",
    "Next actions:",
    actions.length > 0 ? actions.join("\n") : "- none recorded",
    "",
    `Confidence: claim score ${score} (${result.confidence.confidenceBand}). Consensus: ${result.confidence.consensus}. Evidence: ${result.confidence.evidence}.`,
    trace.length > 0 ? `\nResolution trace:\n${trace.join("\n")}` : "",
    dissent.length > 0 ? `\nDissent kept:\n${dissent.join("\n")}` : "",
    "",
    "Nothing was written to a repository."
  ].join("\n").trim();
}
