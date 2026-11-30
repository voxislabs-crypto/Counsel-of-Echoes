import type { Critique } from "./schemas.js";
import type { EvidenceBundle } from "../research/schemas.js";

const RESTATEMENT = 0.6;

export function bundleHasThreeSources(bundle?: EvidenceBundle): boolean {
  const kinds = new Set(bundle?.items.map((item) => item.sourceKind) ?? []);
  return kinds.has("wikipedia") && kinds.has("reddit") && kinds.has("scholar");
}

export function priorCritiqueNote(critiques: Critique[]): string {
  const lines = critiques.map((critique) =>
    `${critique.agentId} on ${critique.targetAgentId}: ${critique.concerns.join(" ")}`.slice(0, 240)
  );
  return [
    "Prior critique round.",
    "Add a cross-source rebuttal when the evidence supports one.",
    "If the first round still stands, say that in new words instead of copying it.",
    lines.join("\n").slice(0, 900)
  ].join("\n");
}

export function compareCritiqueRounds(
  first: Critique[],
  second: Critique[],
  bundle?: EvidenceBundle
): { addedRebuttals: number; restated: number } {
  let addedRebuttals = 0;
  let restated = 0;
  const evidenceIds = bundle?.items.map((item) => item.id) ?? [];

  for (const earlier of first) {
    const later = second.find((critique) => critique.agentId === earlier.agentId);
    if (!later) continue;
    const before = critiqueText(earlier);
    const after = critiqueText(later);
    if (jaccard(tokens(before), tokens(after)) >= RESTATEMENT) {
      restated += 1;
      continue;
    }
    const namesSource = /wikipedia|reddit|scholar/i.test(after);
    const namesEvidence = evidenceIds.some((id) => id.length > 0 && after.includes(id));
    if (namesSource || namesEvidence) addedRebuttals += 1;
  }

  return { addedRebuttals, restated };
}

function critiqueText(critique: Critique): string {
  return `${critique.concerns.join(" ")} ${critique.recommendation}`;
}

function tokens(text: string): Set<string> {
  return new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length > 2));
}

function jaccard(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 && right.size === 0) return 1;
  let shared = 0;
  for (const token of left) {
    if (right.has(token)) shared += 1;
  }
  const union = left.size + right.size - shared;
  return union === 0 ? 1 : shared / union;
}
