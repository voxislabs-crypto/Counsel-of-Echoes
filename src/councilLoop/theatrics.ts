export const expressionIds = [
  "opening",
  "extend-low",
  "extend-high",
  "branch",
  "challenge-low",
  "challenge-high",
  "concede",
  "ask-user",
  "pass",
  "judge",
  "paused",
  "conversing",
  "standby"
] as const;

export type ExpressionId = (typeof expressionIds)[number];

export type Expression = {
  id: ExpressionId;
  cssClass: string;
  label: string;
  emoji: string;
  frozen: boolean;
};

export type TheatricsSnapshot = {
  cluster: "none" | "opposed" | "nodding";
  seats: Record<string, Expression>;
};

/** Protocol move + urgency to a visual descriptor. Restyle the classes, not the rules. */
export const theatricsTable: Record<ExpressionId, Omit<Expression, "id" | "frozen">> = {
  opening: { cssClass: "expr-opening", label: "Taking the floor.", emoji: "→" },
  "extend-low": { cssClass: "expr-extend-low", label: "Agreeing.", emoji: "☺" },
  "extend-high": { cssClass: "expr-extend-high", label: "Building on that.", emoji: "☝" },
  branch: { cssClass: "expr-branch", label: "New angle.", emoji: "↗" },
  "challenge-low": { cssClass: "expr-challenge-low", label: "Pushing back.", emoji: "✖" },
  "challenge-high": { cssClass: "expr-challenge-high", label: "Interrupting.", emoji: "!" },
  concede: { cssClass: "expr-concede", label: "Changed my mind.", emoji: "↓" },
  "ask-user": { cssClass: "expr-ask", label: "Need your call.", emoji: "✋" },
  pass: { cssClass: "expr-pass", label: "Sitting this one out.", emoji: "…" },
  judge: { cssClass: "expr-judge", label: "Scoring.", emoji: "✎" },
  paused: { cssClass: "expr-paused", label: "Paused.", emoji: "·" },
  conversing: { cssClass: "expr-judge", label: "Talking with you.", emoji: "✎" },
  standby: { cssClass: "expr-standby", label: "Waiting.", emoji: "·" }
};

const votingSeats = ["model_a", "model_b", "model_c"];

export function expressionFor(move: string, urgency: number): Expression {
  const id = resolveExpressionId(move, urgency);
  return { id, frozen: false, ...theatricsTable[id] };
}

export function portrayRound(input: {
  seats: Array<{ seat: string; move: string; urgency: number }>;
  interruptedSeat?: string | null;
  prior?: Record<string, Expression>;
}): TheatricsSnapshot {
  const seats: Record<string, Expression> = {};
  for (const seat of votingSeats) {
    seats[seat] = input.prior?.[seat]
      ? { ...input.prior[seat], frozen: false }
      : expressionFor("standby", 0);
  }
  for (const item of input.seats) {
    if (!votingSeats.includes(item.seat)) continue;
    seats[item.seat] = expressionFor(item.move, item.urgency);
  }
  const interrupted = input.interruptedSeat;
  if (interrupted && votingSeats.includes(interrupted)) {
    const pose = input.prior?.[interrupted] ?? seats[interrupted];
    seats[interrupted] = { ...pose, frozen: true };
  }
  const moves = input.seats.map((item) => item.move);
  const extendCount = moves.filter((move) => move === "extend").length;
  const cluster = extendCount >= 3
    ? "nodding"
    : moves.some((move) => move === "challenge") && extendCount > 0
      ? "opposed"
      : "none";
  seats.judge = expressionFor("judge", 0);
  return { cluster, seats };
}

/** Voting seats wait while the Judge talks with the user. Scoring rules are unchanged. */
export function portrayPaused(): TheatricsSnapshot {
  const paused = expressionFor("paused", 0);
  return {
    cluster: "none",
    seats: {
      model_a: paused,
      model_b: { ...paused },
      model_c: { ...paused },
      judge: expressionFor("conversing", 0)
    }
  };
}

function resolveExpressionId(move: string, urgency: number): ExpressionId {
  if (move === "opening") return "opening";
  if (move === "extend") return urgency >= 5 ? "extend-high" : "extend-low";
  if (move === "branch") return "branch";
  if (move === "challenge") return urgency >= 6 ? "challenge-high" : "challenge-low";
  if (move === "concede") return "concede";
  if (move === "ask_user") return "ask-user";
  if (move === "pass") return "pass";
  if (move === "judge") return "judge";
  if (move === "paused") return "paused";
  if (move === "conversing") return "conversing";
  return "standby";
}
