const SEARCH_TEXT_LIMIT = 300;

// Question-only text stays a plain prefix. When a claim is present, both
// pieces stay inside the search limit so the claim is not sliced away.
export function buildSourceQuery(question: string, claim?: string, limit = SEARCH_TEXT_LIMIT): string {
  const asked = question.trim();
  const extra = claim?.trim() ?? "";
  if (!extra || extra.toLowerCase() === asked.toLowerCase()) {
    return asked.slice(0, limit);
  }

  const claimText = extra.slice(0, Math.floor(limit / 2));
  const questionText = asked.slice(0, Math.max(limit - claimText.length - 1, 0));
  return [questionText, claimText].filter(Boolean).join(" ").slice(0, limit);
}

export type ResearchSeat = "gpt" | "claude" | "grok";

const DECISION = /\b(?:should|versus|vs\.?|between)\b/i;

// Strategist and Analyst queries stay the subject. Extra keywords drown
// encyclopedic and paper search. A decision question asks Reddit for objections.
export function shapeSeatQuery(
  seat: ResearchSeat,
  question: string,
  claim?: string,
  limit = SEARCH_TEXT_LIMIT
): string {
  const base = buildSourceQuery(question, claim, limit);
  if (!base || seat !== "grok" || !DECISION.test(question)) return base;
  const cue = "objections";
  const room = limit - cue.length - 1;
  if (room < 24) return base.slice(0, limit);
  return `${base.slice(0, room)} ${cue}`;
}

export function seatClaimText(statements: string[]): string | undefined {
  const parts: string[] = [];
  for (const statement of statements) {
    const text = statement.trim();
    if (!text) continue;
    if (parts.some((part) => part.toLowerCase() === text.toLowerCase())) continue;
    parts.push(text);
  }
  return parts.join(" ") || undefined;
}
