import type { EvidenceBundle, EvidenceStatus } from "../research/schemas.js";
import { agentProfiles } from "./agents.js";
import { linkClaimChallenges, type ClaimChallengeLink } from "./claimLinkage.js";
import { findClaimOverlaps, type ClaimOverlap } from "./claimOverlap.js";
import type { JudgeSchemaFailure } from "./judgeFailure.js";
import {
  synthesisSchema,
  type Critique,
  type Proposal,
  type ResolutionTraceItem,
  type Synthesis
} from "./schemas.js";

type ResolvedClaim = ResolutionTraceItem & {
  supportCount: number;
  challengeCount: number;
};

export type HeuristicJudgeOptions = {
  failure?: JudgeSchemaFailure;
};

export function buildResolutionTrace(
  proposals: Proposal[],
  critiques: Critique[],
  evidence?: EvidenceBundle
): ResolutionTraceItem[] {
  return resolveClaims(proposals, critiques, evidence)
    .slice(0, 12)
    .map((claim) => ({
      claimRef: claim.claimRef,
      statement: claim.statement,
      disposition: claim.disposition,
      sourceAgents: claim.sourceAgents,
      challengedBy: claim.challengedBy,
      score: claim.score,
      rationale: claim.rationale,
      evidenceStatus: claim.evidenceStatus
    }));
}

export function buildHeuristicJudgeSynthesis(
  question: string,
  proposals: Proposal[],
  critiques: Critique[],
  resolutionTraceInput?: ResolutionTraceItem[],
  evidence?: EvidenceBundle,
  options?: HeuristicJudgeOptions
): Synthesis {
  const resolvedClaims = hydrateResolvedClaims(proposals, critiques, resolutionTraceInput, evidence);
  const acceptedClaims = resolvedClaims.filter((claim) => claim.disposition === "accepted").slice(0, 5);
  const monitoredClaims = resolvedClaims.filter((claim) => claim.disposition === "monitor").slice(0, 5);

  const supportingClaims = (acceptedClaims.length > 0 ? acceptedClaims : resolvedClaims.slice(0, 5)).map((claim) => ({
    statement: claim.statement,
    sourceAgents: claim.sourceAgents,
    supportCount: claim.supportCount,
    challengeCount: claim.challengeCount,
    confidence: claim.score
  }));

  const disagreements = [
    ...critiques
      .filter((critique) => critique.severity !== "low")
      .map((critique) => {
        const critic = agentProfiles[critique.agentId].label;
        const target = agentProfiles[critique.targetAgentId].label;
        return `${critic} challenges ${target}: ${critique.concerns[0]}`;
      }),
    ...monitoredClaims.map((claim) => `The chamber is still monitoring: ${claim.statement}. ${claim.rationale}`)
  ].slice(0, 6);

  const uncertainties = [
    ...monitoredClaims.map((claim) => claim.statement),
    ...new Set([
      ...proposals.flatMap((proposal) => proposal.assumptions),
      ...proposals.flatMap((proposal) => proposal.risks)
    ])
  ].slice(0, 6);

  const viewpoints = proposals.map((proposal) => {
    const strongestClaim = resolvedClaims.find((claim) => claim.sourceAgents.includes(proposal.agentId)) ?? resolvedClaims[0];
    return {
      agentId: proposal.agentId,
      perspective: proposal.summary,
      primaryClaim: strongestClaim?.statement ?? proposal.claims[0]?.statement ?? proposal.summary,
      disposition: strongestClaim?.disposition ?? "monitor"
    };
  });

  const votes = viewpoints.map((viewpoint) => ({
    agentId: viewpoint.agentId,
    ballot: viewpoint.disposition,
    reason: `${agentProfiles[viewpoint.agentId].label} ballots ${viewpoint.disposition} on its highest-scoring claim only: ${viewpoint.primaryClaim}`
  }));

  const voteCounts = tallyVotes(votes);
  const winningDisposition = pickWinningDisposition(voteCounts, acceptedClaims.length, monitoredClaims.length);
  const agreementState = Object.values(voteCounts).filter((count) => count > 0).length === 1 ? "full-agreement" : "disagreement";
  const voteRequired = agreementState === "disagreement";
  const confidenceDetail = describeConfidence(resolvedClaims, voteCounts, disagreements.length, uncertainties.length, evidence);
  const confidenceBand = confidenceDetail.claimScore;
  const overlaps = findClaimOverlaps(resolvedClaims);
  const nextActions = withOverlapAction(claimScopedActions(acceptedClaims, monitoredClaims), overlaps);
  const evidenceSummary = describeEvidence(resolvedClaims, evidence);

  const consensusSummary = voteRequired
    ? `The chamber disposition is ${winningDisposition} by majority of seat ballots (${voteCounts.accepted}-${voteCounts.monitor}-${voteCounts.rejected}). Each ballot is that seat's highest-scoring claim, not a shared answer to the question.`
    : `Every seat's highest-scoring claim landed on ${winningDisposition}, so no tie-break was required. Those ballots still do not establish evidence.`;

  const decisionRationale = {
    summary: `The chamber disposition is ${winningDisposition} because that label won the seat ballot. The ballot does not create evidence.`,
    keyFactors: [
      `Vote distribution was ${voteCounts.accepted} accepted, ${voteCounts.monitor} monitor, and ${voteCounts.rejected} rejected. Each ballot names one claim.`,
      `Top accepted claims: ${acceptedClaims.slice(0, 2).map((claim) => claim.statement).join("; ") || "none"}.`,
      evidenceSummary,
      confidenceDetail.note
    ]
  };
  const resolutionTrace = annotateTrace(resolvedClaims.slice(0, 8).map((claim) => ({
    claimRef: claim.claimRef,
    statement: claim.statement,
    disposition: claim.disposition,
    sourceAgents: claim.sourceAgents,
    challengedBy: claim.challengedBy,
    score: claim.score,
    rationale: claim.rationale,
    evidenceStatus: claim.evidenceStatus
  })), overlaps);

  const viewpointSummary = viewpoints
    .map((viewpoint) => `${agentProfiles[viewpoint.agentId].label}: ${viewpoint.primaryClaim}`)
    .join(" | ");

  const finalAnswer = [
    judgeLine(options?.failure),
    evidenceSummary,
    `Confidence: consensus ${confidenceDetail.consensus}; evidence ${confidenceDetail.evidence}; claim score ${confidenceDetail.claimScore}.`,
    `Viewpoints: ${viewpointSummary}`,
    `Agreement Check: ${agreementState === "full-agreement" ? "full-agreement" : "disagreement"}`,
    `Vote: each ballot is that seat's highest-scoring claim, not one shared proposition. Result ${voteCounts.accepted}-${voteCounts.monitor}-${voteCounts.rejected}.`,
    `Chamber disposition: ${winningDisposition}. ${consensusSummary}`,
    overlapSummary(overlaps)
  ].filter((line): line is string => Boolean(line)).join("\n");

  return synthesisSchema.parse({
    finalAnswer,
    supportingClaims,
    disagreements,
    uncertainties,
    confidenceBand,
    nextActions,
    resolutionTrace,
    deliberation: {
      agreementState,
      viewpoints,
      voteRequired,
      votes,
      winningDisposition,
      consensusSummary
    },
    decisionRationale,
    provenance: {
      source: "heuristic",
      warning: judgeLine(options?.failure)
    },
    confidenceDetail,
    ...(overlaps.length > 0 ? { overlaps } : {})
  });
}

function hydrateResolvedClaims(
  proposals: Proposal[],
  critiques: Critique[],
  resolutionTraceInput?: ResolutionTraceItem[],
  evidence?: EvidenceBundle
): ResolvedClaim[] {
  if (!resolutionTraceInput || resolutionTraceInput.length === 0) {
    return resolveClaims(proposals, critiques, evidence);
  }

  return resolutionTraceInput
    .map((item) => ({
      ...item,
      supportCount: Math.max(1, item.sourceAgents.length),
      challengeCount: item.challengedBy.length
    }))
    .sort((left, right) => right.score - left.score);
}

function resolveClaims(proposals: Proposal[], critiques: Critique[], evidence?: EvidenceBundle): ResolvedClaim[] {
  return proposals
    .flatMap((proposal) => proposal.claims.map((claim) => buildResolvedClaim(proposal, claim, critiques, evidence)))
    .sort((left, right) => right.score - left.score);
}

function buildResolvedClaim(
  proposal: Proposal,
  claim: Proposal["claims"][number],
  critiques: Critique[],
  evidence?: EvidenceBundle
): ResolvedClaim {
  const link = linkClaimChallenges(proposal, critiques).get(claim.id) ?? { applied: [], addedBy: [], droppedBy: [] };
  const relatedCritiques = link.applied;
  const challengePenalty = relatedCritiques.reduce((sum, critique) => sum + severityPenalty(critique.severity), 0);
  const evidenceStatus = classifyEvidence(claim, critiques, evidence);
  const evidencePenalty = evidenceStatus === "contradicted" ? 0.3 : 0;
  const supportCount = 1;
  const challengeCount = relatedCritiques.length;
  const score = clamp01(claim.confidence + supportCount * 0.05 - challengePenalty - evidencePenalty);
  let disposition: ResolutionTraceItem["disposition"] = score >= 0.78 && challengeCount <= 1
    ? "accepted"
    : score >= 0.58
      ? "monitor"
      : "rejected";

  if ((evidenceStatus === "contradicted" || evidenceStatus === "unsupported") && disposition === "accepted") {
    disposition = "monitor";
  }

  const challengedBy = relatedCritiques.map((critique) => critique.agentId);
  const rationale = claimRationale(proposal.agentId, claim.id, link, evidenceStatus);

  return {
    claimRef: claim.id,
    statement: claim.statement,
    sourceAgents: [proposal.agentId],
    supportCount,
    challengeCount,
    score,
    disposition,
    challengedBy,
    rationale,
    evidenceStatus
  };
}

function classifyEvidence(
  claim: Proposal["claims"][number],
  critiques: Critique[],
  evidence?: EvidenceBundle
): EvidenceStatus {
  const findings = critiques.flatMap((critique) => critique.evidenceFindings).filter((finding) => finding.claimId === claim.id);
  if (findings.some((finding) => finding.relation === "contradicts")) {
    return "contradicted";
  }
  if (findings.some((finding) => finding.relation === "supports")) {
    return "supported";
  }
  if (evidence && evidence.items.length > 0) {
    return "unsupported";
  }
  return "unchecked";
}

function determineConfidenceBand(
  resolvedClaims: Array<{ disposition: ResolutionTraceItem["disposition"]; score: number; challengeCount: number }>,
  disagreementCount: number,
  uncertaintyCount: number
): Synthesis["confidenceBand"] {
  const acceptedClaims = resolvedClaims.filter((claim) => claim.disposition === "accepted");

  if (acceptedClaims.length === 0) {
    return "low";
  }

  const averageAcceptedScore = acceptedClaims.reduce((sum, claim) => sum + claim.score, 0) / acceptedClaims.length;
  const pressure = disagreementCount * 0.04 + uncertaintyCount * 0.03 + acceptedClaims.reduce((sum, claim) => sum + claim.challengeCount * 0.03, 0);
  const calibratedScore = averageAcceptedScore - pressure;

  if (calibratedScore >= 0.8) {
    return "high";
  }
  if (calibratedScore >= 0.64) {
    return "medium";
  }
  return "low";
}

function severityPenalty(severity: Critique["severity"]): number {
  switch (severity) {
    case "high":
      return 0.17;
    case "medium":
      return 0.1;
    case "low":
      return 0.04;
  }
}

function tallyVotes(votes: Array<{ ballot: ResolutionTraceItem["disposition"] }>): Record<ResolutionTraceItem["disposition"], number> {
  return votes.reduce(
    (counts, vote) => {
      counts[vote.ballot] += 1;
      return counts;
    },
    {
      accepted: 0,
      monitor: 0,
      rejected: 0
    } satisfies Record<ResolutionTraceItem["disposition"], number>
  );
}

function pickWinningDisposition(
  voteCounts: Record<ResolutionTraceItem["disposition"], number>,
  acceptedClaims: number,
  monitoredClaims: number
): ResolutionTraceItem["disposition"] {
  const ranked = Object.entries(voteCounts).sort((left, right) => right[1] - left[1]);
  const topCount = ranked[0][1];
  const tied = ranked.filter((entry) => entry[1] === topCount);

  if (tied.length === 1) {
    return tied[0][0] as ResolutionTraceItem["disposition"];
  }

  if (acceptedClaims > monitoredClaims) {
    return "accepted";
  }

  if (monitoredClaims > 0) {
    return "monitor";
  }

  return "rejected";
}

function claimRationale(
  agentId: Proposal["agentId"],
  claimId: string,
  link: ClaimChallengeLink,
  evidenceStatus: EvidenceStatus
): string {
  const challengedBy = link.applied.map((critique) => critique.agentId);
  const lines = [
    link.applied.length
      ? `${agentId} proposed this claim, and ${challengedBy.join(", ")} addressed it.`
      : `${agentId} proposed this claim and no critique addressed it.`
  ];
  if (link.addedBy.length > 0) {
    lines.push(`${link.addedBy.join(", ")} did not list ${claimId}, but a concern addresses this claim, so the challenge counts.`);
  }
  if (link.droppedBy.length > 0) {
    lines.push(`${link.droppedBy.join(", ")} listed ${claimId}, but no concern addresses it, so that listing does not count.`);
  }
  lines.push(`Evidence status: ${evidenceStatus}.`);
  return lines.join(" ");
}

function annotateTrace(trace: ResolutionTraceItem[], overlaps: ClaimOverlap[]): ResolutionTraceItem[] {
  return trace.map((item) => {
    const notes = overlaps.filter((note) =>
      (note.relation === "contradiction" || note.relation === "entailment")
      && (note.leftRef === item.claimRef || note.rightRef === item.claimRef)
    ).slice(0, 2);
    if (notes.length === 0) return item;
    return {
      ...item,
      rationale: `${item.rationale} ${notes.map(overlapClause).join(" ")}`
    };
  });
}

function overlapClause(note: ClaimOverlap): string {
  if (note.relation === "entailment") {
    return `Entailment: ${note.leftRef} is covered by ${note.rightRef}.`;
  }
  return `Contradiction: ${note.leftRef} and ${note.rightRef} were scored separately on ${note.shared.join(", ")}.`;
}

function overlapSummary(overlaps: ClaimOverlap[]): string | undefined {
  if (overlaps.length === 0) return undefined;
  const lines = overlaps.slice(0, 3).map((note) => {
    if (note.relation === "contradiction") {
      return `contradiction ${note.leftRef} (${note.leftDisposition}) vs ${note.rightRef} (${note.rightDisposition})`;
    }
    if (note.relation === "entailment") {
      return `entailment ${note.leftRef} covered by ${note.rightRef}`;
    }
    return `${note.relation} ${note.leftRef} and ${note.rightRef}`;
  });
  return `Overlap: ${lines.join("; ")}. Scores were not changed.`;
}

function withOverlapAction(actions: string[], overlaps: ClaimOverlap[]): string[] {
  const note = overlaps.find((item) => item.relation === "contradiction")
    ?? overlaps.find((item) => item.relation === "entailment");
  if (!note) return actions;
  const action = note.relation === "contradiction"
    ? `Compare ${note.leftRef} and ${note.rightRef}: contradiction on ${note.shared.join(", ")}.`
    : `Compare ${note.leftRef} and ${note.rightRef}: ${note.leftRef} is covered by ${note.rightRef}.`;
  const next = actions.filter((item) => item !== action);
  if (next.length >= 5) next[4] = action;
  else next.push(action);
  return next.slice(0, 5);
}

function claimScopedActions(accepted: ResolvedClaim[], monitored: ResolvedClaim[]): string[] {
  const challengedMonitored = monitored.filter((claim) => claim.challengeCount > 0);
  const actions = unique([
    ...accepted.slice(0, 2).map((claim) => actionForClaim(claim)),
    ...challengedMonitored.slice(0, 2).map((claim) => actionForClaim(claim)),
    ...(accepted.length + challengedMonitored.length === 0 ? [actionForClaim(monitored[0])] : [])
  ]).slice(0, 5);
  return actions.length > 0 ? actions : ["Keep the trace: no adjudicated claim produced an action."];
}

function actionForClaim(claim: ResolvedClaim | undefined): string | undefined {
  if (!claim) return undefined;
  const evidence = claim.evidenceStatus === "unchecked"
    ? "Evidence was not checked."
    : `Evidence status: ${claim.evidenceStatus}.`;
  return `Keep ${claim.claimRef} ${claim.disposition}: ${claim.statement} ${evidence}`;
}

function describeEvidence(claims: ResolvedClaim[], evidence?: EvidenceBundle): string {
  const items = evidence?.items.length ?? 0;
  const counts = countStatuses(claims);
  if (items === 0) {
    return "Evidence: none gathered. A chamber disposition does not make an unchecked claim supported.";
  }
  return `Evidence: ${items} item(s) gathered (${counts}). The chamber disposition does not change these statuses.`;
}

function countStatuses(claims: ResolvedClaim[]): string {
  const counts = { supported: 0, contradicted: 0, unsupported: 0, unchecked: 0 };
  for (const claim of claims) counts[claim.evidenceStatus] += 1;
  return `supported ${counts.supported}, contradicted ${counts.contradicted}, unsupported ${counts.unsupported}, unchecked ${counts.unchecked}`;
}

function describeConfidence(
  resolvedClaims: ResolvedClaim[],
  voteCounts: Record<ResolutionTraceItem["disposition"], number>,
  disagreementCount: number,
  uncertaintyCount: number,
  evidence?: EvidenceBundle
): Synthesis["confidenceDetail"] & object {
  const claimScore = determineConfidenceBand(resolvedClaims, disagreementCount, uncertaintyCount);
  const consensus = consensusBand(voteCounts);
  const evidenceBand = evidenceConfidence(resolvedClaims, evidence);
  return {
    consensus,
    evidence: evidenceBand,
    claimScore,
    note: `Confidence is three signals: consensus ${consensus}, evidence ${evidenceBand}, and claim score ${claimScore}. The stored band is the claim score.`
  };
}

function consensusBand(
  voteCounts: Record<ResolutionTraceItem["disposition"], number>
): Synthesis["confidenceBand"] {
  const counts = Object.values(voteCounts);
  const seats = counts.reduce((sum, count) => sum + count, 0);
  const labels = counts.filter((count) => count > 0).length;
  const top = Math.max(...counts);
  if (seats > 0 && labels === 1) return "high";
  if (top > seats / 2) return "medium";
  return "low";
}

function evidenceConfidence(claims: ResolvedClaim[], evidence?: EvidenceBundle): Synthesis["confidenceBand"] {
  if (!evidence || evidence.items.length === 0) return "low";
  const accepted = claims.filter((claim) => claim.disposition === "accepted");
  if (accepted.some((claim) => claim.evidenceStatus === "contradicted")) return "low";
  if (accepted.length > 0 && accepted.every((claim) => claim.evidenceStatus === "supported")) return "high";
  if (claims.some((claim) => claim.evidenceStatus === "supported")) return "medium";
  return "low";
}

function judgeLine(failure?: JudgeSchemaFailure): string {
  if (!failure) {
    return "Judge: heuristic. This verdict scores seat claims. It is not a model decision.";
  }
  const paths = failure.issues.slice(0, 4).map((issue) => issue.path).filter(Boolean);
  const detail = paths.length > 0 ? ` Schema failure at ${paths.join(", ")}.` : ` ${failure.message}`;
  return `Judge: heuristic fallback. The model judge (${failure.judgeAgentId}/${failure.modelName}) did not return a valid verdict.${detail}`;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number(value.toFixed(2))));
}

function unique(values: Array<string | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}


