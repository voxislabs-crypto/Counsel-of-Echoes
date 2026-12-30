import type { SessionLifecycleEventRecord } from "../store/runStore.js";

export type SessionReactionDisposition = "context_available" | "activity_observed" | "session_closed";
export type SessionReactionWorkClass = "none" | "deferred_avmr_consolidation";

export type SessionReactionDecision = {
  schemaVersion: 1;
  policyVersion: "session-reactivity.v1";
  decisionId: string;
  sessionId: string;
  sourceEventId: string;
  sourceSeq: number;
  personalityId: number;
  disposition: SessionReactionDisposition;
  workClass: SessionReactionWorkClass;
  wakeCouncil: false;
  wakeAvmr: false;
  coalesceKey: string;
  reason: string;
  sourceOccurredAt: string;
};

/** Deterministic, metadata-only classification. It deliberately does not execute work. */
export function classifySessionLifecycleEvent(event: SessionLifecycleEventRecord): SessionReactionDecision {
  const common = {
    schemaVersion: 1 as const,
    policyVersion: "session-reactivity.v1" as const,
    decisionId: `session-reaction:${event.sessionId}:${event.eventId}`,
    sessionId: event.sessionId,
    sourceEventId: event.eventId,
    sourceSeq: event.seq,
    personalityId: event.payload.personalityId,
    wakeCouncil: false as const,
    wakeAvmr: false as const,
    coalesceKey: event.sessionId,
    sourceOccurredAt: event.occurredAt
  };

  if (event.type === "conversation.session.created") {
    return { ...common, disposition: "context_available", workClass: "none",
      reason: "Session creation establishes a context boundary; it does not justify autonomous Council or AVMR work." };
  }
  if (event.type === "conversation.session.activity") {
    return { ...common, disposition: "activity_observed", workClass: "none",
      reason: "Accepted-turn activity is recorded as session context only; repeated activity must not wake Council or trigger per-turn consolidation." };
  }
  return { ...common, disposition: "session_closed", workClass: "deferred_avmr_consolidation",
    reason: "Session expiry marks a candidate boundary for later AVMR consolidation; execution remains disabled until AVMR defines its consolidation contract and governance rules." };
}
