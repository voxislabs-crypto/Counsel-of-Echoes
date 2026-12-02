import type { AgentId } from "./agents.js";
import type { Claim, Critique, Proposal } from "./schemas.js";

const STOP = new Set([
  "that", "this", "with", "from", "have", "has", "been", "were", "they",
  "them", "their", "there", "about", "after", "before", "would", "could",
  "should", "some", "such", "only", "also", "very", "when", "what", "which",
  "while", "where", "your", "because", "without", "within", "across",
  "these", "those", "into", "over", "than", "then", "does", "being",
  "claim", "claims", "proposal", "evidence", "preference", "preferences",
  "individual", "individuals", "among", "other", "more", "most", "many"
]);

export type ClaimChallengeLink = {
  applied: Critique[];
  addedBy: AgentId[];
  droppedBy: AgentId[];
};

// Five-letter stems let texture/textural and tradition/traditionally meet.
// A stem shared by more than half the claims in the set is the topic, not a link.
export function stems(text: string): string[] {
  const found: string[] = [];
  for (const token of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    if (token.length < 4 || STOP.has(token)) continue;
    found.push(token.length >= 5 ? token.slice(0, 5) : token);
  }
  return found;
}

export function genericStems(stemSets: Array<Set<string>>): Set<string> {
  const counts = new Map<string, number>();
  for (const set of stemSets) {
    for (const stem of set) counts.set(stem, (counts.get(stem) ?? 0) + 1);
  }
  const generic = new Set<string>();
  if (stemSets.length < 2) return generic;
  for (const [stem, count] of counts) {
    if (count > stemSets.length / 2) generic.add(stem);
  }
  return generic;
}

export function linkClaimChallenges(proposal: Proposal, critiques: Critique[]): Map<string, ClaimChallengeLink> {
  const targeted = critiques.filter((critique) => critique.targetAgentId === proposal.agentId);
  const links = new Map<string, ClaimChallengeLink>();
  for (const claim of proposal.claims) {
    links.set(claim.id, { applied: [], addedBy: [], droppedBy: [] });
  }

  for (const critique of targeted) {
    const matched = new Set(matchConcerns(proposal.claims, critique.concerns));
    const listed = new Set(
      critique.challengedClaimIds.filter((claimId) => links.has(claimId))
    );

    for (const claim of proposal.claims) {
      const link = links.get(claim.id);
      if (!link) continue;
      const wasListed = listed.has(claim.id);
      const isMatched = matched.has(claim.id);
      if (isMatched) {
        link.applied.push(critique);
        if (!wasListed) link.addedBy.push(critique.agentId);
      } else if (wasListed) {
        link.droppedBy.push(critique.agentId);
      }
    }
  }

  return links;
}

function matchConcerns(claims: Claim[], concerns: string[]): string[] {
  const stemSets = claims.map((claim) => new Set(stems(claim.statement)));
  const generic = genericStems(stemSets);
  const ids = new Set<string>();

  for (const concern of concerns) {
    const words = new Set(stems(concern).filter((stem) => !generic.has(stem)));
    let bestScore = 0;
    let bestIds: string[] = [];
    claims.forEach((claim, index) => {
      const score = [...stemSets[index]].filter((stem) => !generic.has(stem) && words.has(stem)).length;
      if (score > bestScore) {
        bestScore = score;
        bestIds = [claim.id];
      } else if (score > 0 && score === bestScore) {
        bestIds.push(claim.id);
      }
    });
    if (bestScore > 0) {
      for (const claimId of bestIds) ids.add(claimId);
    }
  }

  return [...ids];
}
