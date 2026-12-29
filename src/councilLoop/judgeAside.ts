import { parseJudgeDecision, type JudgeDecision } from "./judgeDecision.js";

export const JUDGE_EXCHANGE_CAP = 3;
export const JUDGE_SILENCE_MS = 45_000;

export type JudgeAsideKind = "converse" | "address" | "release";

export type JudgeHandoff = {
  speech: string;
  done: boolean;
  inject: string;
  decision: JudgeDecision | null;
};

const RELEASE_WORD = "(?:ok|okay|got it|continue|thanks|thank you)";

export function classifyJudgeAside(text: string, mode: "observing" | "conversing"): JudgeAsideKind {
  if (isCouncilAddress(text)) return "address";
  if (mode === "conversing" && isReleasePhrase(text)) return "release";
  return "converse";
}

export function parseJudgeHandoff(raw: string): JudgeHandoff {
  const cleaned = raw.replace(/```json|```/gi, "").trim();
  const candidates = extractJsonObjects(cleaned);
  for (const candidate of candidates.reverse()) {
    try {
      const parsed = JSON.parse(candidate) as { done?: unknown; inject?: unknown; decision?: unknown };
      if (typeof parsed.done !== "boolean") continue;
      const speech = cleaned.replace(candidate, "").replace(/\n{3,}/g, "\n\n").trim();
      const inject = typeof parsed.inject === "string" ? parsed.inject.trim() : "";
      return { speech, done: parsed.done, inject, decision: parseJudgeDecision(parsed.decision) };
    } catch {
      // Keep looking for a structured hand-off.
    }
  }
  return { speech: cleaned, done: false, inject: "", decision: null };
}

function extractJsonObjects(text: string): string[] {
  const objects: string[] = [];
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char.charCodeAt(0) === 92) escaped = true;
      else if (char.charCodeAt(0) === 34) inString = false;
      continue;
    }
    if (char.charCodeAt(0) === 34) { inString = true; continue; }
    if (char === "{") {
      if (depth === 0) start = index;
      depth += 1;
    } else if (char === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) { objects.push(text.slice(start, index + 1)); start = -1; }
    }
  }
  return objects;
}
function isCouncilAddress(text: string): boolean {
  return (
    /\baddress the (full )?council\b/i.test(text) ||
    /\b(tell|ask|have|get)\s+the\s+(architect|contrarian|catalyst|council|full council)\b/i.test(text) ||
    /\b(architect|contrarian|catalyst)\b[^.?\n]{0,48}\b(challenge|extend|branch|concede|respond|answer|speak)\b/i.test(text)
  );
}

function isReleasePhrase(text: string): boolean {
  const normalized = text.trim().replace(/[.!]+$/g, "").trim();
  if (new RegExp(`^${RELEASE_WORD}(?:[, ]+${RELEASE_WORD})?$`, "i").test(normalized)) return true;
  return /\b(back to the debate|back to the council|continue the debate)\b/i.test(normalized) && normalized.length < 80;
}
