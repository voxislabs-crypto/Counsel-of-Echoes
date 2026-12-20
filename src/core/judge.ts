import { agentProfiles } from "./agents.js";
import {
  synthesisSchema,
  type Critique,
  type Proposal,
  type ResolutionTraceItem,
  type Synthesis
} from "./schemas.js";
import type { EvidenceBundle, EvidenceStatus } from "../research/schemas.js";

type ResolvedClaim = ResolutionTraceItem & {
  supportCount: number;
  challengeCount: number;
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
  evidence?: EvidenceBundle
): Synthesis {
  const resolvedClaims = hydrateResolvedClaims(proposals, critiques, resolutionTraceInput, evidence);
  const acceptedClaims = resolvedClaims.filter((claim) => claim.disposition === "accepted").slice(0, 5);
  const monitoredClaims = resolvedClaims.filter((claim) => claim.disposition === "monitor").slice(0, 5);

  const supportingClaims = (acceptedClaims.length > 0 ? acceptedClaims : monitoredClaims.length > 0 ? monitoredClaims.slice(0, 5) : resolvedClaims.slice(0, 5)).map((claim) => ({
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

  const nextActions = buildNextActions(resolvedClaims, critiques);






  const viewpoints = proposals.map((proposal) => {
    const seatClaims = resolvedClaims.filter((claim) => claim.sourceAgents.includes(proposal.agentId));
    const strongestClaim = seatClaims[0] ?? resolvedClaims[0];
    return {
      agentId: proposal.agentId,
      perspective: proposal.summary,
      primaryClaim: strongestClaim?.statement ?? proposal.claims[0]?.statement ?? proposal.summary,
      disposition: dispositionForSeat(seatClaims)
    };
  });

  const votes = viewpoints.map((viewpoint) => ({
    agentId: viewpoint.agentId,
    ballot: viewpoint.disposition,
    reason: seatVoteReason(viewpoint.agentId, resolvedClaims.filter((claim) => claim.sourceAgents.includes(viewpoint.agentId)))
  }));

  const voteCounts = tallyVotes(votes);
  const winningDisposition = pickWinningDisposition(voteCounts);
  const agreementState = Object.values(voteCounts).filter((count) => count > 0).length === 1 ? "full-agreement" : "disagreement";
  const voteRequired = agreementState === "disagreement";

  const consensusSummary = voteRequired
    ? `Disagreement remained after critique, so the chamber used a majority vote and selected ${winningDisposition} (${voteCounts.accepted}-${voteCounts.monitor}-${voteCounts.rejected}).`
    : `All seats converged on ${winningDisposition}, so no tie-break vote was required.`;

  const decisionRationale = {
    summary: voteRequired
      ? `Fallback ballot: ${winningDisposition} was selected by aggregating each seat’s claim dispositions after critique. These are derived seat positions, not separately elicited model votes. Claim-level acceptance does not override the chamber-wide result.`
      : `The council selected ${winningDisposition} because every seat converged after critique and no escalation vote was needed.`,
    keyFactors: unique([
      `Vote distribution was ${voteCounts.accepted} accepted, ${voteCounts.monitor} monitor, and ${voteCounts.rejected} rejected.`,
      `Claims retained for deliberation (not necessarily evidence-verified): ${acceptedClaims.slice(0, 2).map((claim) => `${claim.statement} [${claim.evidenceStatus}]`).join("; ") || "none"}.`,
      `Highest remaining tension: ${disagreements[0] ?? "none surfaced"}.`,
      `Confidence band calibrated to ${determineConfidenceBand(resolvedClaims, disagreements.length, uncertainties.length)}; unchecked claims are not treated as verified evidence.`
    ]).slice(0, 4)
  };

  const confidenceBand = determineConfidenceBand(resolvedClaims, disagreements.length, uncertainties.length);
  const resolutionTrace = resolvedClaims.slice(0, 8).map((claim) => ({
    claimRef: claim.claimRef,
    statement: claim.statement,
    disposition: claim.disposition,
    sourceAgents: claim.sourceAgents,
    challengedBy: claim.challengedBy,
    score: claim.score,
    rationale: claim.rationale,
    evidenceStatus: claim.evidenceStatus
  }));

  const viewpointSummary = viewpoints
    .map((viewpoint) => `${agentProfiles[viewpoint.agentId].label}: ${viewpoint.primaryClaim}`)
    .join(" | ");

  const finalAnswer = [
    `Viewpoints: ${viewpointSummary}`,
    `Agreement Check: ${agreementState === "full-agreement" ? "full-agreement" : "disagreement"}`,
    voteRequired
      ? `Vote: required (2-of-3 rule), result ${voteCounts.accepted}-${voteCounts.monitor}-${voteCounts.rejected}`
      : "Vote: not required",
    `Final Decision: ${winningDisposition}. ${consensusSummary}`
  ].join("\n");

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
    decisionRationale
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
      supportCount: 0,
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
  const relatedCritiques = critiques.filter(
    (critique) => critique.targetAgentId === proposal.agentId && critique.challengedClaimIds.includes(claim.id)
  );
  const challengePenalty = relatedCritiques.reduce((sum, critique) => sum + severityPenalty(critique.severity), 0);
  const evidenceStatus = classifyEvidence(claim, critiques, evidence);
  const evidencePenalty = evidenceStatus === "contradicted" ? 0.3 : 0;
  const supportCount = 0;
  const challengeCount = relatedCritiques.length;
  const score = clamp01(claim.confidence - challengePenalty - evidencePenalty);
  let disposition: ResolutionTraceItem["disposition"] = score >= 0.78 && challengeCount <= 1
    ? "accepted"
    : score >= 0.58
      ? "monitor"
      : "rejected";

  if ((evidenceStatus === "contradicted" || evidenceStatus === "unsupported") && disposition === "accepted") {
    disposition = "monitor";
  }

  const challengedBy = relatedCritiques.map((critique) => critique.agentId);
  const rationale = [
    relatedCritiques.length
      ? `${proposal.agentId} proposed this claim, but ${challengedBy.join(", ")} challenged it during critique.`
      : `${proposal.agentId} proposed this claim and no critique directly displaced it.`,
    `Evidence status: ${evidenceStatus}. This disposition reflects deliberative assessment, not independent factual verification. The score is a heuristic adjustment of proposer confidence, not a calibrated probability.`
  ].join(" ");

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
  const evidenceIds = new Set(evidence?.items.map((item) => item.id) ?? []);
  const findings = critiques.flatMap((critique) => critique.evidenceFindings).filter((finding) => finding.claimId === claim.id && claim.evidenceIds.includes(finding.evidenceId) && evidenceIds.has(finding.evidenceId));
  if (findings.some((finding) => finding.relation === "contradicts")) {
    return "contradicted";
  }
  if (findings.some((finding) => finding.relation === "supports")) {
    return "supported";
  }
  if (findings.some((finding) => finding.relation === "unrelated")) {
    return "unsupported";
  }
  return "unchecked";
}

function determineConfidenceBand(
  resolvedClaims: Array<{ disposition: ResolutionTraceItem["disposition"]; score: number; challengeCount: number; evidenceStatus: EvidenceStatus }>,
  disagreementCount: number,
  uncertaintyCount: number
): Synthesis["confidenceBand"] {
  const acceptedClaims = resolvedClaims.filter((claim) => claim.disposition === "accepted");

  if (acceptedClaims.length === 0 || acceptedClaims.some((claim) => claim.evidenceStatus !== "supported")) {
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

function dispositionForSeat(claims: ResolvedClaim[]): ResolutionTraceItem["disposition"] {
  if (claims.length === 0) return "monitor";
  const counts = tallyVotes(claims.map((claim) => ({ ballot: claim.disposition })));
  const max = Math.max(counts.accepted, counts.monitor, counts.rejected);
  const leaders = (Object.keys(counts) as Array<keyof typeof counts>).filter((key) => counts[key] === max);
  return leaders.length === 1 ? leaders[0] : "monitor";
}

function seatVoteReason(agentId: keyof typeof agentProfiles, claims: ResolvedClaim[]): string {
  const counts = tallyVotes(claims.map((claim) => ({ ballot: claim.disposition })));
  return `${agentProfiles[agentId].label} fallback ballot derived from its full claim set: ${counts.accepted} accepted, ${counts.monitor} monitor, ${counts.rejected} rejected; ties resolve to monitor.`;
}

function pickWinningDisposition(voteCounts: Record<ResolutionTraceItem["disposition"], number>): ResolutionTraceItem["disposition"] {
  // The council has three fixed voting seats. A disposition needs at least two votes.
  if (voteCounts.accepted >= 2) return "accepted";
  if (voteCounts.monitor >= 2) return "monitor";
  if (voteCounts.rejected >= 2) return "rejected";
  return "monitor";
}

function buildNextActions(claims: ResolvedClaim[], critiques: Critique[]): string[] {
  const unresolved = claims.filter((claim) => claim.disposition !== "accepted" || claim.evidenceStatus !== "supported");
  const unresolvedRefs = new Set(unresolved.map((claim) => claim.claimRef));
  const uncheckedCount = unresolved.filter((claim) => claim.evidenceStatus === "unchecked").length;
  const actions = [
    ...(uncheckedCount > 0 ? [`Verify ${uncheckedCount} unchecked claim${uncheckedCount === 1 ? "" : "s"} with reliable sources before presenting them as factual; enable research or attach evidence.`] : []),
    ...unresolved.filter((claim) => claim.evidenceStatus === "unsupported").slice(0, 2).map((claim) => `Find relevant evidence or downgrade this unsupported claim: ${claim.statement}`),
    ...unresolved.filter((claim) => claim.evidenceStatus === "contradicted").slice(0, 2).map((claim) => `Resolve contradictory evidence before retaining this claim: ${claim.statement}`),
    ...critiques.filter((critique) => critique.challengedClaimIds.some((id) => unresolvedRefs.has(id))).slice(0, 1).map((critique) => `Address ${agentProfiles[critique.agentId].label}\u2019s critique: ${critique.concerns[0]}`)
  ];
  return unique(actions.length ? actions : ["Review the accepted findings and decision before acting."]).slice(0, 5);
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number(value.toFixed(2))));
}

function unique(values: Array<string | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

function toAction(statement: string): string {
  return /^(run|add|keep|measure|compare|replace|ship|test|build)\b/i.test(statement.trim())
    ? statement.endsWith(".") ? statement : `${statement}.`
    : `Act on this claim: ${statement.toLowerCase()}.`;
}
