import {
  negotiationThreadSchema,
  type NegotiationAction,
  type NegotiationActionKind,
  type NegotiationProtocol,
  type NegotiationThread,
  type ProtocolCheck,
  type ProtocolTransitionResult
} from "./collaborationFabricContracts.js";

const OPEN_MODES = new Set(["engineering_council", "research_deliberation", "council_chamber"]);
const OPEN_SUBJECTS = new Set(["claim", "finding", "contribution", "challenge", "question"]);
const RESPONDER_ACTIONS = [
  "challenge", "answer", "rebut", "request_evidence", "reject_with_evidence", "accept", "mark_unresolved", "withdraw"
] as const satisfies readonly NegotiationActionKind[];
const AUTHOR_ACTIONS = [
  "challenge", "question", "endorse", "revise", "mark_unresolved", "withdraw"
] as const satisfies readonly NegotiationActionKind[];
const PEER_ACTIONS = ["question", "endorse", "mark_unresolved", "withdraw"] as const satisfies readonly NegotiationActionKind[];
const CLOSING_ACTIONS = ["mark_unresolved", "withdraw"] as const satisfies readonly NegotiationActionKind[];
const TERMINAL = new Set(["resolved", "unresolved", "cancelled"]);

export const ISSUE_PROTOCOL_ID = "issue-negotiation";
export const ISSUE_PROTOCOL_VERSION = "1";

export class IssueNegotiationProtocol implements NegotiationProtocol {
  readonly protocolId = ISSUE_PROTOCOL_ID;
  readonly version = ISSUE_PROTOCOL_VERSION;

  canOpen(input: { modeId: NegotiationThread["modeId"]; subject: NegotiationThread["subject"] }): ProtocolCheck {
    if (!OPEN_MODES.has(input.modeId)) {
      return { accepted: false, reason: "This protocol does not open threads for that collaboration mode." };
    }
    if (!OPEN_SUBJECTS.has(input.subject.kind)) {
      return { accepted: false, reason: "Patches and decisions are not opened as negotiation threads." };
    }
    return { accepted: true, reason: "The subject can be negotiated without granting execution authority." };
  }

  eligibleActions(input: { thread: NegotiationThread; seatId: NegotiationThread["participantSeatIds"][number] }): readonly NegotiationActionKind[] {
    const thread = input.thread;
    if (!thread.participantSeatIds.includes(input.seatId) || TERMINAL.has(thread.status)) return [];
    if (thread.exchangeCount >= thread.maxExchanges) return CLOSING_ACTIONS;
    if (input.seatId === thread.expectedResponderSeatId) return RESPONDER_ACTIONS;
    if (input.seatId === thread.openedBySeatId || input.seatId === thread.responsibleSeatId) return AUTHOR_ACTIONS;
    return PEER_ACTIONS;
  }

  applyAction(input: {
    thread: NegotiationThread;
    action: NegotiationAction;
    currentBoardSeq: number;
  }): ProtocolTransitionResult {
    const { thread, action } = input;
    if (action.expectedThreadVersion !== thread.version) {
      return { accepted: false, reason: "Stale thread version.", nextThread: null };
    }
    if (action.threadId !== thread.threadId || action.protocolId !== thread.protocolId || action.protocolVersion !== thread.protocolVersion) {
      return { accepted: false, reason: "Action does not match this thread's protocol.", nextThread: null };
    }
    const eligible = this.eligibleActions({ thread, seatId: action.actorSeatId });
    if (!eligible.includes(action.kind)) {
      return { accepted: false, reason: `${action.kind} is not eligible for ${action.actorSeatId} while the thread is ${thread.status}.`, nextThread: null };
    }

    let status = thread.status;
    let expectedResponderSeatId = thread.expectedResponderSeatId;
    const answering = action.actorSeatId === thread.expectedResponderSeatId;
    if (action.kind === "accept") {
      status = "resolved";
      expectedResponderSeatId = null;
    } else if (action.kind === "reject_with_evidence" || action.kind === "mark_unresolved") {
      status = "unresolved";
      expectedResponderSeatId = null;
    } else if (action.kind === "withdraw") {
      status = "cancelled";
      expectedResponderSeatId = null;
    } else if (action.kind === "request_evidence") {
      status = "awaiting_evidence";
    } else if (action.kind === "challenge" || action.kind === "question") {
      status = answering ? "under_review" : "awaiting_response";
      if (answering) expectedResponderSeatId = thread.openedBySeatId ?? thread.responsibleSeatId;
    } else if (action.kind === "answer" || action.kind === "rebut" || action.kind === "revise") {
      status = "under_review";
      expectedResponderSeatId = thread.openedBySeatId ?? thread.responsibleSeatId;
    }

    const exchangeCount = action.kind === "endorse"
      ? thread.exchangeCount
      : Math.min(thread.maxExchanges, thread.exchangeCount + 1);
    const updatedAt = action.createdAt >= thread.createdAt ? action.createdAt : thread.updatedAt;
    const parsed = negotiationThreadSchema.safeParse({
      ...thread,
      status,
      expectedResponderSeatId,
      exchangeCount,
      version: thread.version + 1,
      lastEventSeq: input.currentBoardSeq,
      updatedAt
    });
    if (!parsed.success) {
      return { accepted: false, reason: "Negotiation transition did not satisfy the thread contract.", nextThread: null };
    }
    return {
      accepted: true,
      reason: action.kind === "mark_unresolved" || action.kind === "reject_with_evidence"
        ? "Dissent stays on the thread record."
        : "Transition accepted.",
      nextThread: parsed.data
    };
  }
}
