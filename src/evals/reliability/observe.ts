import type { RunRecord } from "../../core/schemas.js";
import type { ArmId, ArmObservation, ArmStatus } from "./types.js";

type BaselineProposal = {
  summary: string;
  claims: ReadonlyArray<{ statement: string }>;
  risks: ReadonlyArray<string>;
  confidence: number;
};

export type BaselineObservationInput = {
  answer: string;
  proposal: BaselineProposal;
  startedAt: string;
  finishedAt: string;
  error?: string;
};

export function observeCouncilRun(arm: ArmId, record: RunRecord): ArmObservation {
  const synthesis = record.synthesis;
  const answer = synthesis?.finalAnswer ?? "";
  const terminal = record.status === "completed" && synthesis !== undefined && answer.trim().length > 0;
  const status: ArmStatus = terminal ? "completed" : record.status === "pending" || record.status === "running" ? "missing" : "failed";
  const trace = synthesis?.resolutionTrace ?? [];

  return {
    arm,
    status,
    answer: status === "completed" ? answer : "",
    proposalText: record.proposals
      .map((proposal) => [proposal.summary, ...proposal.claims.map((claim) => claim.statement)].join(" "))
      .join("\n"),
    latencyMs: clockMs(record.createdAt, record.updatedAt),
    tokenCount: null,
    researchUsed: record.request.research === true && (record.evidence?.items.length ?? 0) > 0,
    evidenceKinds: evidenceKinds(record),
    unsupportedClaimCount: synthesis ? trace.filter((item) => item.evidenceStatus === "unsupported").length : null,
    claimCount: synthesis ? trace.length : null,
    confidence: synthesis?.confidenceBand ?? null,
    uncertainties: [...(synthesis?.uncertainties ?? [])],
    disagreements: [...(synthesis?.disagreements ?? [])],
    critiqueText: record.critiques
      .map((critique) => [...critique.concerns, critique.recommendation].join(" "))
      .join("\n"),
    ...(record.error ? { error: record.error } : {})
  };
}

export function observeBaseline(input: BaselineObservationInput): ArmObservation {
  const answer = input.answer.trim();
  const failed = Boolean(input.error) || answer.length === 0;
  return {
    arm: "baseline",
    status: failed ? "failed" : "completed",
    answer: failed ? "" : input.answer,
    proposalText: [input.proposal.summary, ...input.proposal.claims.map((claim) => claim.statement)].join(" "),
    latencyMs: clockMs(input.startedAt, input.finishedAt),
    tokenCount: null,
    researchUsed: false,
    evidenceKinds: [],
    unsupportedClaimCount: null,
    claimCount: null,
    confidence: baselineConfidence(input.proposal.confidence),
    uncertainties: [],
    disagreements: [],
    critiqueText: "",
    ...(input.error ? { error: input.error } : {})
  };
}

export function renderBaselineAnswer(proposal: Omit<BaselineProposal, "confidence">): string {
  return [
    proposal.summary,
    ...proposal.claims.map((claim) => claim.statement),
    ...proposal.risks
  ].join(" ");
}

function evidenceKinds(record: RunRecord): string[] {
  const kinds: string[] = [];
  for (const item of record.evidence?.items ?? []) {
    if (!kinds.includes(item.sourceKind)) kinds.push(item.sourceKind);
  }
  return kinds;
}

function clockMs(startedAt: string, finishedAt: string): number | null {
  const start = Date.parse(startedAt);
  const end = Date.parse(finishedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return end - start;
}

function baselineConfidence(value: number): "low" | "medium" | "high" {
  // The baseline stores a number. The chamber stores a band. This mapping lets the
  // calibration axis run. It is a heuristic, not a human rating.
  if (value >= 0.85) return "high";
  if (value >= 0.6) return "medium";
  return "low";
}
