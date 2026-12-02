import { genericStems, stems } from "./claimLinkage.js";
import type { ResolutionTraceItem } from "./schemas.js";

export type OverlapRelation = "contradiction" | "entailment" | "near-duplicate" | "related";

export type ClaimOverlap = {
  leftRef: string;
  rightRef: string;
  relation: OverlapRelation;
  leftDisposition: ResolutionTraceItem["disposition"];
  rightDisposition: ResolutionTraceItem["disposition"];
  shared: string[];
};

type OverlapClaim = {
  claimRef: string;
  statement: string;
  disposition: ResolutionTraceItem["disposition"];
};

const NEGATION = /\b(not|no|never|isn't|aren't|doesn't|don't|cannot|can't)\b/i;

// Entailment is lexical coverage: the narrower claim's content stems all sit inside the broader one.
// Contradiction is an accepted/rejected split, or opposite negation, on stems that are not just the topic.
export function findClaimOverlaps(claims: OverlapClaim[]): ClaimOverlap[] {
  const specificSets = claims.map((claim) => new Set(stems(claim.statement)));
  const generic = genericStems(specificSets);
  const notes: ClaimOverlap[] = [];

  for (let left = 0; left < claims.length; left += 1) {
    for (let right = left + 1; right < claims.length; right += 1) {
      const note = classifyPair(claims[left], claims[right], specificSets[left], specificSets[right], generic);
      if (note) notes.push(note);
    }
  }

  return notes
    .sort((left, right) => overlapRank(right) - overlapRank(left))
    .slice(0, 8);
}

function classifyPair(
  left: OverlapClaim,
  right: OverlapClaim,
  leftStems: Set<string>,
  rightStems: Set<string>,
  generic: Set<string>
): ClaimOverlap | null {
  const shared = [...leftStems].filter((stem) => !generic.has(stem) && rightStems.has(stem));
  const opposite = opposed(left.disposition, right.disposition);
  const polarityClash = negated(left.statement) !== negated(right.statement);
  if (shared.length >= 1 && (opposite || (polarityClash && shared.length >= 2))) {
    return pair(left, right, "contradiction", shared);
  }

  const coverage = containedSide(leftStems, rightStems);
  if (coverage === "left") return pair(left, right, "entailment", [...leftStems].filter((stem) => rightStems.has(stem)).slice(0, 8));
  if (coverage === "right") return pair(right, left, "entailment", [...rightStems].filter((stem) => leftStems.has(stem)).slice(0, 8));

  if (shared.length === 0) return null;
  const leftSpecific = [...leftStems].filter((stem) => !generic.has(stem)).length;
  const rightSpecific = [...rightStems].filter((stem) => !generic.has(stem)).length;
  const ratio = shared.length / Math.max(1, Math.min(leftSpecific, rightSpecific));
  if (shared.length >= 2 && ratio >= 0.5) return pair(left, right, "near-duplicate", shared);
  if (left.disposition !== right.disposition) return pair(left, right, "related", shared);
  return null;
}

function containedSide(left: Set<string>, right: Set<string>): "left" | "right" | null {
  if (left.size >= 2 && left.size < right.size && [...left].every((stem) => right.has(stem))) return "left";
  if (right.size >= 2 && right.size < left.size && [...right].every((stem) => left.has(stem))) return "right";
  return null;
}

function opposed(
  left: ResolutionTraceItem["disposition"],
  right: ResolutionTraceItem["disposition"]
): boolean {
  return (left === "accepted" && right === "rejected") || (left === "rejected" && right === "accepted");
}

function negated(statement: string): boolean {
  return NEGATION.test(statement);
}

function pair(
  left: OverlapClaim,
  right: OverlapClaim,
  relation: OverlapRelation,
  shared: string[]
): ClaimOverlap {
  return {
    leftRef: left.claimRef,
    rightRef: right.claimRef,
    relation,
    leftDisposition: left.disposition,
    rightDisposition: right.disposition,
    shared: shared.slice(0, 8)
  };
}

function overlapRank(note: ClaimOverlap): number {
  const relationRank = { contradiction: 4, entailment: 3, "near-duplicate": 2, related: 1 }[note.relation];
  const mismatch = note.leftDisposition === note.rightDisposition ? 0 : 1;
  return relationRank + mismatch + note.shared.length / 10;
}
