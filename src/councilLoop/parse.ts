import { bidMoves, type Bid, type BidMove, type CouncilLoopSeat } from "./types.js";

export type StanceReply = {
  text: string;
  stance: string;
  confidence: number;
  branchObjective?: string;
};

export function parseStance(raw: string): StanceReply {
  const json = extractJson(raw);
  if (json && typeof json.text === "string") {
    const branchObjective = normalizeBranchObjective(json.branchObjective ?? json.branch_objective);
    return {
      ...normalizeStance(json.text, json.stance, json.confidence),
      ...(branchObjective ? { branchObjective } : {})
    };
  }
  const labeled = labeledFields(raw);
  if (!labeled.text || !labeled.stance || !labeled.confidence) {
    throw new Error("The seat reply did not include text, stance, and confidence.");
  }
  const branchObjective = normalizeBranchObjective(labeled.branchObjective);
  return {
    ...normalizeStance(labeled.text, labeled.stance, labeled.confidence),
    ...(branchObjective ? { branchObjective } : {})
  };
}

export function parseBid(raw: string, seat: CouncilLoopSeat): Bid {
  const json = extractJson(raw);
  if (!json) throw new Error("The bid was not JSON.");
  const move = String(json.move ?? "").trim().toLowerCase();
  if (!bidMoves.includes(move as BidMove)) throw new Error("The bid move is not one of the six allowed moves.");
  const urgency = Number(json.urgency);
  if (!Number.isFinite(urgency)) throw new Error("The bid urgency was not a number.");
  const why = oneSentence(typeof json.why === "string" ? json.why : "");
  if (!why) throw new Error("The bid needs one sentence in why.");
  const replyTo = typeof json.replyTo === "string" && json.replyTo.trim() ? json.replyTo.trim() : "question";
  return {
    seat,
    move: move as BidMove,
    replyTo,
    urgency: Math.max(0, Math.min(10, Math.round(urgency))),
    why
  };
}

export function knownReplyTo(replyTo: string, turnIds: readonly string[]): string {
  if (replyTo === "question" || turnIds.includes(replyTo)) return replyTo;
  return turnIds[turnIds.length - 1] ?? "question";
}

function normalizeStance(text: unknown, stance: unknown, confidence: unknown): StanceReply {
  const body = String(text ?? "").trim();
  const position = String(stance ?? "").trim();
  if (!body || !position) throw new Error("The seat reply needs both text and stance.");
  const match = String(confidence ?? "").match(/-?\d+(?:\.\d+)?/);
  if (!match) throw new Error("The seat reply did not include a confidence number.");
  const value = Math.round(Number(match[0]));
  if (value < 0 || value > 100) throw new Error("Confidence must be from 0 to 100.");
  return { text: body, stance: position, confidence: value };
}

function normalizeBranchObjective(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, 1000);
}

function labeledFields(raw: string): { text: string; stance: string; confidence: string; branchObjective: string } {
  const buckets = {
    text: [] as string[],
    stance: [] as string[],
    confidence: [] as string[],
    branchObjective: [] as string[]
  };
  let field: keyof typeof buckets | null = null;
  for (const line of raw.split(/\r?\n/)) {
    const match = /^(text|stance|confidence|branch[ _]?objective)\s*:\s*(.*)$/i.exec(line);
    if (match) {
      const key = match[1].toLowerCase().replace(/[ _]/g, "");
      field = key === "branchobjective" ? "branchObjective" : key as keyof typeof buckets;
      buckets[field].push(match[2]);
    } else if (field) {
      buckets[field].push(line);
    }
  }
  return {
    text: buckets.text.join("\n").trim(),
    stance: buckets.stance.join("\n").trim(),
    confidence: buckets.confidence.join("\n").trim(),
    branchObjective: buckets.branchObjective.join("\n").trim()
  };
}

function extractJson(raw: string): Record<string, unknown> | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const source = fenced?.[1] ?? raw;
  const start = source.indexOf("{");
  const end = source.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(source.slice(start, end + 1)) as unknown;
    return value && typeof value === "object" ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function oneSentence(value: string): string {
  const trimmed = value.replace(/\s+/g, " ").trim();
  const match = /^.*?[.!?](?=\s|$)/.exec(trimmed);
  return (match ? match[0] : trimmed).trim().slice(0, 280);
}
