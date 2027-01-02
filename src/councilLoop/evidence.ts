import { councilSeatTurnCounts, isCouncilLoopSeat, isHostBoundarySatisfied } from "./boundary.js";
import type { JudgeDecision } from "./judgeDecision.js";
import { councilLoopSeats, type CouncilLoopSeat, type HostBoundary, type ProviderCallTelemetry, type Turn } from "./types.js";

const FAILURE_CLAIM = /\b(?:timeouts?|timed\s+out|time\s+out|fail(?:ure|ed|s|ing)?|interrupted?|errors?)\b/i;
const UNVERIFIED_CLAIM = /\b(?:unverified|not\s+verified|unconfirmed|cannot\s+be\s+verified|can'?t\s+be\s+verified)\b/i;
const OFF_TRACK_CONDITION_PATTERNS = [
  /\b(?:off[\s-]?track|off[\s-]?topic|off\s+course|out[\s-]of[\s-]scope|not\s+on[\s-]?point|scope\s+creep)\b/i,
  /\b(?:drift(?:ed|ing|s)?|stray(?:ed|ing|s)?|depart(?:ed|ing|s|ure)?|deviated?|deviating|diverg(?:ed|ing|es)?)\b[^.;\n]{0,60}\b(?:from|off|away)\b/i,
  /\b(?:outside|beyond|against|contrary\s+to|not\s+aligned\s+with)\b[^.;\n]{0,40}\b(?:objective|scope|boundar(?:y|ies)|question|task)\b/i,
  /\b(?:ignor(?:e|es|ed|ing)|abandon(?:s|ed|ing)?|chang(?:e|es|ed|ing)|shift(?:s|ed|ing)?)\b[^.;\n]{0,40}\b(?:objective|scope|boundar(?:y|ies)|question|task)\b/i,
  /\bviolat(?:e|es|ed|ing|ion)\b[^.;\n]{0,40}\b(?:objective|scope|boundar(?:y|ies)|question|task)\b/i,
  /\b(?:off|outside)\s+(?:the\s+)?(?:user'?s?\s+)?(?:stated\s+)?(?:objective|topic|scope|point|task|question|boundar(?:y|ies))\b/i,
  /\bunrelated\s+to\s+(?:the\s+)?(?:user'?s?\s+)?(?:stated\s+)?(?:objective|question|task|scope)\b/i,
  /\binstead\s+of\s+(?:the\s+)?(?:user'?s?\s+)?(?:stated\s+)?(?:objective|scope|question|task)\b/i,
  /\bfail(?:s|ed|ing)?\s+to\s+(?:address|follow|respect|honor)\s+(?:the\s+)?(?:user'?s?\s+)?(?:stated\s+)?(?:objective|boundaries|boundary|scope|question)\b/i
];

/** Collapse started/completed/failed records to one authoritative latest record per callId. */
export function deduplicateProviderCalls(calls: readonly ProviderCallTelemetry[]): ProviderCallTelemetry[] {
  const byCallId = new Map<string, ProviderCallTelemetry>();
  for (const call of calls) {
    const existing = byCallId.get(call.callId);
    if (!existing) {
      byCallId.set(call.callId, { ...call });
      continue;
    }
    if (existing.status !== "started" && call.status === "started") continue;
    byCallId.set(call.callId, { ...call });
  }
  return [...byCallId.values()];
}

export type HostSeatTurnCounts = {
  opening: number;
  nonOpening: number;
  total: number;
};

export type HostEvidenceTurnCounts = {
  opening: number;
  nonOpening: number;
  perSeat: Record<CouncilLoopSeat, HostSeatTurnCounts>;
  userMessages: number;
};

/** Single authoritative host-evidence contract shared by Judge and voting-seat prompts. */
export type HostEvidence = {
  turnCounts: HostEvidenceTurnCounts;
  /** Latest deduplicated record per callId. */
  providerCalls: ProviderCallTelemetry[];
};

export const HOST_EVIDENCE_SUMMARY_SEAT = "host";
export const HOST_EVIDENCE_SUMMARY_REFERENCE = "provider-call-telemetry";

export function buildHostEvidence(
  transcript: readonly Turn[],
  providerCalls: readonly ProviderCallTelemetry[]
): HostEvidence {
  const { opening, nonOpening } = councilSeatTurnCounts([...transcript]);
  const perSeat: Record<CouncilLoopSeat, HostSeatTurnCounts> = {
    model_a: { opening: 0, nonOpening: 0, total: 0 },
    model_b: { opening: 0, nonOpening: 0, total: 0 },
    model_c: { opening: 0, nonOpening: 0, total: 0 }
  };
  let userMessages = 0;
  for (const turn of transcript) {
    if (turn.seat === "user") {
      userMessages += 1;
      continue;
    }
    if (!isCouncilLoopSeat(turn.seat)) continue;
    const counts = perSeat[turn.seat];
    if (turn.move === "opening") counts.opening += 1;
    else counts.nonOpening += 1;
    counts.total = counts.opening + counts.nonOpening;
  }
  return {
    turnCounts: { opening, nonOpening, perSeat, userMessages },
    providerCalls: deduplicateProviderCalls(providerCalls)
  };
}

export type JudgeEvidenceContext = {
  transcript: Turn[];
  providerCalls: ProviderCallTelemetry[];
  hostBoundary: HostBoundary | null;
};

/** Validate that a Judge decision's cited evidence exists and supports its claims. */
export function validateJudgeDecisionEvidence(decision: JudgeDecision, context: JudgeEvidenceContext): boolean {
  const evidence = decision.evidence ?? { turnIds: [], providerCallIds: [], hostFactsUsed: false };
  const turnIds = new Set(context.transcript.map((turn) => turn.id));
  if (evidence.turnIds.some((id) => !turnIds.has(id))) return false;

  const calls = deduplicateProviderCalls(context.providerCalls);
  const callsById = new Map(calls.map((call) => [call.callId, call]));
  if (evidence.providerCallIds.some((id) => !callsById.has(id))) return false;

  if (context.hostBoundary && !evidence.hostFactsUsed) return false;

  const claimText = stripNegatedClaims(decision.reason);
  const claimsFailure = FAILURE_CLAIM.test(claimText);
  const claimsUnverified = UNVERIFIED_CLAIM.test(claimText);
  if (!claimsFailure && !claimsUnverified) return true;

  const citedCalls = evidence.providerCallIds
    .map((id) => callsById.get(id))
    .filter((call): call is ProviderCallTelemetry => Boolean(call));
  const citedFailedCall = citedCalls.some((call) => call.status === "failed" || call.status === "interrupted");
  const counts = councilSeatTurnCounts(context.transcript);
  const hasRealMissingTurn = councilLoopSeats.some((seat) => !context.transcript.some((turn) => turn.seat === seat));

  if (claimsFailure && !citedFailedCall) return false;
  if (claimsUnverified) {
    if (counts.nonOpening > 0) return false;
    if (!citedFailedCall && !hasRealMissingTurn) return false;
  }
  return true;
}

/** True only when the decision's reason explicitly names a concrete off-track condition. */
export function hasConcreteOffTrackCondition(decision: JudgeDecision): boolean {
  const reason = stripNegatedOffTrackClaims(decision.reason ?? "");
  return OFF_TRACK_CONDITION_PATTERNS.some((pattern) => pattern.test(reason));
}

/**
 * A preferred next seat is advisory. Honor it only when the decision cites a
 * concrete off-track condition, or when a satisfied host boundary is ending the
 * run. Otherwise the normal moderator selection must choose the next speaker.
 */
export function isJudgeTargetSeatAuthorized(decision: JudgeDecision, context: JudgeEvidenceContext): boolean {
  if (!decision.targetSeat) return false;
  if (hasConcreteOffTrackCondition(decision)) return true;
  return decision.action === "conclude" && isHostBoundarySatisfied(context.hostBoundary, context.transcript);
}

function stripNegatedClaims(reason: string): string {
  return reason
    .replace(/\b(?:no|zero|without|not\s+any|never\s+any)\s+(?:provider\s+)?(?:timeouts?|failures?|errors?|interruptions?)\b/gi, " ")
    .replace(/\b(?:did\s+not|didn'?t|has\s+not|hasn'?t|have\s+not|haven'?t|not|never)\s+(?:fail|time\s*out|timed\s*out|interrupt|error)(?:ed|s|ing)?\b/gi, " ")
    .replace(/\bno\s+(?:failed|interrupted|timed[\s-]*out)\b/gi, " ");
}

function stripNegatedOffTrackClaims(reason: string): string {
  return reason.replace(
    /\b(?:no|not|never|without|zero)\s+(?:clear\s+|concrete\s+|evidence\s+of\s+)?(?:off[\s-]?track|off[\s-]?topic|drift(?:ed|ing)?|deviation|stray(?:ed|ing)?|violation|out[\s-]of[\s-]scope)\b/gi,
    " "
  );
}
