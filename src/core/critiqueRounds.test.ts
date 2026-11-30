import assert from "node:assert/strict";
import test from "node:test";
import { bundleHasThreeSources, compareCritiqueRounds } from "./critiqueRounds.js";
import type { Critique } from "./schemas.js";
import type { EvidenceBundle } from "../research/schemas.js";

const bundle: EvidenceBundle = {
  query: "height",
  status: "ok",
  items: [
    item("wikipedia", "wiki:1"),
    item("reddit", "reddit:1"),
    item("scholar", "scholar:1")
  ]
};

test("three live sources are required before a second critique", () => {
  assert.equal(bundleHasThreeSources(bundle), true);
  assert.equal(bundleHasThreeSources({ ...bundle, items: bundle.items.slice(0, 2) }), false);
  assert.equal(bundleHasThreeSources(undefined), false);
});

test("a copied critique is a restatement and a new source mention is a rebuttal", () => {
  const first = [critique("The measurement is unsettled and the first pass should stand.")];
  const copied = [critique("The measurement is unsettled and the first pass should stand.")];
  assert.deepEqual(compareCritiqueRounds(first, copied, bundle), { addedRebuttals: 0, restated: 1 });

  const rebuttal = [critique("Wikipedia and the scholar abstract disagree about the measurement.")];
  assert.deepEqual(compareCritiqueRounds(first, rebuttal, bundle), { addedRebuttals: 1, restated: 0 });
});

function item(sourceKind: "wikipedia" | "reddit" | "scholar", id: string): EvidenceBundle["items"][number] {
  return {
    id,
    sourceKind,
    title: id,
    sourceUrl: "https://example.test/item",
    excerpt: "excerpt",
    retrievedAt: "2026-11-29T00:00:00.000Z"
  };
}

function critique(concern: string): Critique {
  return {
    agentId: "grok",
    targetAgentId: "gpt",
    challengedClaimIds: ["gpt:c1"],
    usefulAgreements: ["The question is real."],
    concerns: [concern],
    recommendation: "Hold the claim.",
    severity: "medium",
    evidenceFindings: []
  };
}
