import { knownReplyTo } from "./parse.js";
import {
  CLOSE_URGENCY,
  councilLoopSeats,
  RECENCY_PENALTY,
  REPEAT_MOVE_PENALTY,
  seatNames,
  TURN_LIMIT,
  type Bid,
  type BidMove,
  type CouncilLoopSeat,
  type Turn
} from "./types.js";

export type Selection = {
  bid: Bid;
  reason: string;
  protocolAssigned: boolean;
};

const selectedMoves = new Set<BidMove>(["extend", "branch", "challenge", "concede", "ask_user"]);

export function selectNext(transcript: Turn[], bids: Bid[]): Selection {
  const repeatMove = repeatedSelectedMove(transcript);
  if (bids.length === 0) {
    const seat = leastRecentSeat(transcript);
    const bid: Bid = {
      seat,
      move: "extend",
      replyTo: "question",
      urgency: 0,
      why: "The moderator is opening the floor."
    };
    return {
      bid,
      protocolAssigned: true,
      reason: `No bids yet. Gave the floor to ${seatLabel(seat)}, who has spoken least recently.`
    };
  }

  const actionable = bids.filter((bid) => bid.move !== "pass");
  if (actionable.length === 0) {
    const seat = leastRecentSeat(transcript);
    const replyTo = [...transcript].reverse().find((turn) => turn.seat !== "user")?.id ?? "question";
    const bid: Bid = {
      seat,
      move: "challenge",
      replyTo,
      urgency: 0,
      why: "All seats passed, so the moderator assigns a challenge."
    };
    return {
      bid,
      protocolAssigned: true,
      reason: `Every bid was pass. Assigned challenge to ${seatLabel(seat)}, who has spoken least recently.`
    };
  }

  const scored = actionable.map((bid) => {
    const recencyHits = transcript.slice(-2).filter((turn) => turn.seat === bid.seat).length;
    const recency = recencyHits * RECENCY_PENALTY;
    const repeat = repeatMove !== null && bid.move === repeatMove ? REPEAT_MOVE_PENALTY : 0;
    return { bid, recency, repeat, score: bid.urgency - recency - repeat };
  });
  const max = Math.max(...scored.map((item) => item.score));
  const close = scored.filter((item) => max - item.score <= CLOSE_URGENCY);
  const preferred = close.filter((item) => item.bid.move === "challenge" || item.bid.move === "branch");
  const pool = preferred.length > 0 ? preferred : close;
  const preferredApplied = preferred.length > 0 && preferred.length < close.length;
  pool.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    const recency = lastSpokenIndex(transcript, left.bid.seat) - lastSpokenIndex(transcript, right.bid.seat);
    if (recency !== 0) return recency;
    return councilLoopSeats.indexOf(left.bid.seat) - councilLoopSeats.indexOf(right.bid.seat);
  });
  const winner = pool[0];
  const rawLeader = [...scored].sort((left, right) => right.bid.urgency - left.bid.urgency || right.score - left.score)[0];
  const discountNote = rawLeader.bid !== winner.bid
    ? `${seatLabel(rawLeader.bid.seat)} urgency ${rawLeader.bid.urgency} fell to ${rawLeader.score} after discounts. `
    : "";
  return {
    bid: winner.bid,
    protocolAssigned: false,
    reason: [
      `${discountNote}${seatLabel(winner.bid.seat)} ${winner.bid.move} urgency ${winner.bid.urgency}`,
      `recency -${winner.recency}`,
      `repeat -${winner.repeat}`,
      `score ${winner.score}`,
      preferredApplied ? "preferred challenge or branch within 2 of the top score" : "highest remaining urgency",
      pool.length > 1 && pool[0].score === pool[1].score ? "tie-break kept the least recent seat" : "no tie"
    ].join("; ") + "."
  };
}

export function openItems(transcript: Turn[], recentOnly: boolean): Turn[] {
  const recentIds = new Set((recentOnly ? transcript.slice(-6) : transcript).map((turn) => turn.id));
  return transcript.filter((turn, index) => {
    if (turn.move !== "challenge" && turn.move !== "branch") return false;
    if (recentOnly && !recentIds.has(turn.id)) return false;
    // Only a substantive response closes an item. A later challenge or
    // branch may reference it, but it adds pressure rather than resolving it;
    // ask_user/pass never count as an answer.
    return !transcript.slice(index + 1).some((later) =>
      later.seat !== "user" &&
      later.replyTo === turn.id &&
      (later.move === "extend" || later.move === "concede")
    );
  });
}

export function surfaceReason(transcript: Turn[], pendingBids: Bid[], bidHistory: Bid[]): string | null {
  const latest = transcript[transcript.length - 1];
  if (latest && latest.seat !== "user" && latest.move === "ask_user") {
    return `${seatLabel(latest.seat)} used ask_user.`;
  }
  const asking = pendingBids.find((bid) => bid.move === "ask_user");
  if (asking) return `${seatLabel(asking.seat)} bid ask_user.`;
  const lastThree = bidHistory.slice(-3);
  if (lastThree.length === 3 && lastThree.every((bid) => bid.move === "extend")) {
    return "The last 3 bids were all extend.";
  }
  if (lastThree.length === 3 && lastThree.every((bid) => bid.move === "concede")) {
    return "The last 3 bids were all concede.";
  }
  // Challenges and branches are normal debate moves. Do not pause on them.
  // Only surface on a soft interval so the user can steer without killing flow.
  const nonUserTurns = transcript.filter((turn) => turn.seat !== "user").length;
  if (nonUserTurns >= 6 && nonUserTurns % 5 === 0 && !transcript.some((turn) => turn.seat === "user")) {
    return "Several turns have passed without you. Your move if you want to steer.";
  }
  return null;
}

export function stopReason(transcript: Turn[]): string | null {
  if (transcript.length >= TURN_LIMIT) return "Turn limit of 12 reached.";
  if (openItems(transcript, false).length > 0) return null;
  const unchanged = councilLoopSeats.every((seat) => {
    const turns = transcript.filter((turn) => turn.seat === seat);
    if (turns.length < 2) return false;
    const previous = turns[turns.length - 2];
    const latest = turns[turns.length - 1];
    return previous.stance === latest.stance && previous.confidence === latest.confidence;
  });
  return unchanged
    ? "Every seat's stance and confidence are unchanged, and nothing is open."
    : null;
}

export function coerceBidReply(bid: Bid, transcript: Turn[]): Bid {
  return { ...bid, replyTo: knownReplyTo(bid.replyTo, transcript.map((turn) => turn.id)) };
}

function repeatedSelectedMove(transcript: Turn[]): "extend" | "concede" | null {
  const selected = transcript.filter((turn) => turn.seat !== "user" && selectedMoves.has(turn.move as BidMove));
  const lastTwo = selected.slice(-2);
  if (lastTwo.length < 2) return null;
  if (lastTwo[0].move === "extend" && lastTwo[1].move === "extend") return "extend";
  if (lastTwo[0].move === "concede" && lastTwo[1].move === "concede") return "concede";
  return null;
}

function leastRecentSeat(transcript: Turn[]): CouncilLoopSeat {
  return [...councilLoopSeats].sort((left, right) => {
    const recency = lastSpokenIndex(transcript, left) - lastSpokenIndex(transcript, right);
    return recency !== 0 ? recency : councilLoopSeats.indexOf(left) - councilLoopSeats.indexOf(right);
  })[0];
}

function seatLabel(seat: string): string {
  return seatNames[seat] ?? seat;
}

function lastSpokenIndex(transcript: Turn[], seat: CouncilLoopSeat): number {
  let index = -1;
  transcript.forEach((turn, turnIndex) => {
    if (turn.seat === seat) index = turnIndex;
  });
  return index;
}
