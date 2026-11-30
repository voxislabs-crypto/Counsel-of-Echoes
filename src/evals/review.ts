export type BlindSide = "council" | "baseline";

export type BlindReview = {
  order: [BlindSide, BlindSide];
  texts: [string, string];
  scores: [number | null, number | null];
  note: string;
};

export function assignBlindReview(seed: string, councilText: string, baselineText: string): BlindReview {
  const order: [BlindSide, BlindSide] = hash(seed) % 2 === 0
    ? ["council", "baseline"]
    : ["baseline", "council"];
  const bySide = { council: councilText, baseline: baselineText };
  return {
    order,
    texts: [bySide[order[0]], bySide[order[1]]],
    scores: [null, null],
    note: ""
  };
}

export function applyBlindScores(
  review: BlindReview,
  scores: [number | null, number | null],
  note: string
): BlindReview {
  return {
    ...review,
    scores,
    note: note.slice(0, 500)
  };
}

function hash(seed: string): number {
  let value = 0;
  for (const char of seed) value = (Math.imul(value, 33) + char.charCodeAt(0)) >>> 0;
  return value;
}
