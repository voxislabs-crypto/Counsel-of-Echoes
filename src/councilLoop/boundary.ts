import { councilLoopSeats, type HostBoundary, type Turn } from "./types.js";

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10
};

export function isCouncilLoopSeat(seat: string): boolean {
  return (councilLoopSeats as readonly string[]).includes(seat);
}

export function councilSeatTurnCounts(transcript: Turn[]): { opening: number; nonOpening: number } {
  let opening = 0;
  let nonOpening = 0;
  for (const turn of transcript) {
    if (!isCouncilLoopSeat(turn.seat)) continue;
    if (turn.move === "opening") opening += 1;
    else nonOpening += 1;
  }
  return { opening, nonOpening };
}

export function detectHostBoundary(text: string): HostBoundary | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  // A direct command ("conclude now"/"stop now") is not a boundary when it is
  // merely the question under debate, e.g. "Should we stop now?".
  const directStop = /\b(conclude|stop)\s+now\b/i.exec(trimmed);
  if (directStop && !/\?\s*$/.test(trimmed)) {
    return {
      maxNonOpeningSeatTurns: null,
      concludeNow: true,
      source: directStop[0].toLowerCase()
    };
  }

  // Preserve the existing explicit bounded-acceptance contract.
  if (/strictly bounded|bounded acceptance/i.test(trimmed)
    && /\b(?:exactly\s+)?(?:one|1)\s+non-opening\s+(?:speaking|seat)\s+turn/i.test(trimmed)
    && /\bMUST conclude\b/i.test(trimmed)) {
    return {
      maxNonOpeningSeatTurns: 1,
      concludeNow: false,
      source: "bounded acceptance: one non-opening seat turn"
    };
  }

  const stopAfter = /\bstop\s+after\s+([0-9]+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:non-opening\s+)?(?:seat\s+|speaking\s+)?turns?\b/i.exec(trimmed);
  if (!stopAfter) return null;
  const rawCount = stopAfter[1]!.toLowerCase();
  const count = /^\d+$/.test(rawCount) ? Number(rawCount) : NUMBER_WORDS[rawCount];
  if (!count || !Number.isInteger(count) || count < 1) return null;
  return {
    maxNonOpeningSeatTurns: count,
    concludeNow: false,
    source: stopAfter[0].toLowerCase()
  };
}

export function mergeHostBoundary(current: HostBoundary | null, next: HostBoundary | null): HostBoundary | null {
  if (!next) return current ? { ...current } : null;
  if (!current) return { ...next };
  const currentMax = current.maxNonOpeningSeatTurns;
  const nextMax = next.maxNonOpeningSeatTurns;
  const limits = [currentMax, nextMax].filter((value): value is number => value !== null);
  const maxNonOpeningSeatTurns = limits.length ? Math.min(...limits) : null;
  const concludeNow = current.concludeNow || next.concludeNow;
  let source = current.source;
  if (next.concludeNow && !current.concludeNow) source = next.source;
  else if (nextMax !== null && (currentMax === null || nextMax <= currentMax)) source = next.source;
  return { maxNonOpeningSeatTurns, concludeNow, source };
}

export function deriveHostBoundary(question: string, transcript: Turn[] = []): HostBoundary | null {
  let boundary = detectHostBoundary(question);
  for (const turn of transcript) {
    if (turn.seat !== "user") continue;
    boundary = mergeHostBoundary(boundary, detectHostBoundary(turn.text));
  }
  return boundary;
}

export function isHostBoundarySatisfied(boundary: HostBoundary | null, transcript: Turn[]): boolean {
  if (!boundary) return false;
  if (boundary.concludeNow) return true;
  if (boundary.maxNonOpeningSeatTurns === null) return false;
  return councilSeatTurnCounts(transcript).nonOpening >= boundary.maxNonOpeningSeatTurns;
}

export function describeHostBoundary(boundary: HostBoundary): string {
  if (boundary.concludeNow) return `explicit conclude-now instruction (${boundary.source})`;
  return `at most ${boundary.maxNonOpeningSeatTurns} non-opening seat turn(s) (${boundary.source})`;
}
