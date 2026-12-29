import { createHash } from "node:crypto";
import type { CouncilEvent } from "../core/schemas.js";
import { RunStore, type SessionLifecycleEventRecord } from "../store/runStore.js";
import {
  collaborationBoardSnapshotSchema,
  type CollaborationAppendReceipt,
  type CollaborationAppendRequest,
  type CollaborationBlackboard,
  type CollaborationBoardCursor,
  type CollaborationBoardSnapshot,
  type CollaborationEventPage,
  type ConversationalBlackboard,
  type ConversationalCouncilWorkspace,
  type ConversationalDialogueInput,
  type ConversationalDialogueRecord,
  type ConversationalTurnInput,
  type ConversationalTurnRecord,
  type JudgeDecisionRecordInput,
  type JudgePrivateNoteInput
} from "./collaborationFabricContracts.js";
import { collaborationEventTypeSchema, judgePrivateNoteSchema, seatPrivateNoteSchema, validateCollaborationEventPayload, type JudgePrivateNote, type SeatPrivateNote } from "./collaborationSchemas.js";
import {
  foldBoard,
  projectCouncilWorkspace,
  seatWorkspaceView,
  type CouncilSeatId,
  type CouncilWorkspace,
  type SeatWorkspaceView
} from "./seatWorkspace.js";

const PAGE_SIZE = 500;

export class RunStoreBlackboardAdapter implements CollaborationBlackboard, ConversationalBlackboard {
  constructor(private readonly runStore: RunStore) {}

  async readSessionTimeline(input: { sessionId: string; afterSeq?: number; limit?: number }): Promise<{
    sessionId: string;
    cursor: { sessionId: string; seq: number };
    events: SessionLifecycleEventRecord[];
    hasMore: boolean;
  }> {
    const page = this.runStore.readSessionEvents(input.sessionId, input.afterSeq ?? -1, input.limit ?? PAGE_SIZE);
    if (!page) throw new Error("Invalid conversation session ID.");
    return {
      sessionId: input.sessionId,
      cursor: { sessionId: input.sessionId, seq: Math.max(0, page.nextAfterSeq ?? page.headSeq) },
      events: page.events,
      hasMore: page.hasMore
    };
  }

  async readSessionSnapshot(input: { sessionId: string }): Promise<{
    sessionId: string;
    status: "unknown" | "active" | "expired";
    personalityId: number | null;
    createdAt: string | null;
    lastActivityAt: string | null;
    absoluteExpiresAt: string | null;
    expiredAt: string | null;
    expiryReason: "idle_timeout" | "absolute_lifetime" | null;
    cursor: { sessionId: string; seq: number };
  }> {
    const head = this.runStore.readSessionEvents(input.sessionId, -1, 1);
    if (!head) throw new Error("Invalid conversation session ID.");
    const latestPage = head.headSeq >= 0
      ? this.runStore.readSessionEvents(input.sessionId, head.headSeq - 1, 1)
      : head;
    const latest = latestPage?.events.at(-1);
    return {
      sessionId: input.sessionId,
      status: latest?.type === "conversation.session.expired" ? "expired" : latest ? "active" : "unknown",
      personalityId: latest?.payload.personalityId ?? null,
      createdAt: latest?.payload.createdAt ?? null,
      lastActivityAt: latest?.payload.lastActivityAt ?? null,
      absoluteExpiresAt: latest?.payload.absoluteExpiresAt ?? null,
      expiredAt: latest?.payload.expiredAt ?? null,
      expiryReason: latest?.payload.expiryReason ?? null,
      cursor: { sessionId: input.sessionId, seq: Math.max(0, head.headSeq) }
    };
  }

  async readSnapshot(input: { runId: string; afterSeq?: number }): Promise<CollaborationBoardSnapshot> {
    if (input.afterSeq !== undefined &&
        (!Number.isInteger(input.afterSeq) || input.afterSeq < -1)) {
      throw new Error("Blackboard snapshot cursor must be an integer greater than or equal to -1.");
    }

    const events = await this.collectEvents(input.runId);
    const headSeq = events.at(-1)?.seq ?? -1;
    const state = foldBoard(events);
    const cursorSeq = Math.max(0, headSeq);
    if (input.afterSeq !== undefined && input.afterSeq > cursorSeq) {
      throw new Error("Requested Blackboard cursor is ahead of the committed run head.");
    }
    if (!state.scopeId) {
      throw new Error(`Run ${input.runId} has no collaboration scope in its event history.`);
    }

    return collaborationBoardSnapshotSchema.parse({
      schemaVersion: 1,
      runId: input.runId,
      scopeId: state.scopeId,
      cursor: { runId: input.runId, seq: cursorSeq },
      boardVersion: cursorSeq,
      capturedAt: new Date().toISOString(),
      negotiationThreads: [...state.threads.values()].sort((left, right) => left.createdAt.localeCompare(right.createdAt)),
      queuedWorkItems: [...state.workItems.values()].sort((left, right) => left.queuedAt.localeCompare(right.queuedAt)),
      contributionRefs: [...state.contributionRefs].sort(),
      findingRefs: [...state.findingRefs].sort(),
      revisionRefs: [...state.revisionRefs].sort()
    });
  }

  async appendTurn(input: { runId: string; turn: ConversationalTurnInput }): Promise<CollaborationAppendReceipt> {
    return this.append({
      runId: input.runId,
      idempotencyKey: `council-turn:${input.turn.turnId}`,
      event: {
        type: "collaboration.conversation.turn.recorded",
        payload: { schemaVersion: 1, ...input.turn }
      }
    });
  }

  async appendDialogue(input: { runId: string; dialogue: ConversationalDialogueInput }): Promise<CollaborationAppendReceipt> {
    return this.append({
      runId: input.runId,
      idempotencyKey: `council-dialogue:${input.dialogue.dialogueId}`,
      event: {
        type: "collaboration.conversation.dialogue.recorded",
        payload: { schemaVersion: 1, ...input.dialogue }
      }
    });
  }

  async appendJudgeDecision(input: { runId: string; record: JudgeDecisionRecordInput }): Promise<CollaborationAppendReceipt> {
    const recordedAt = input.record.recordedAt ?? new Date().toISOString();
    return this.append({
      runId: input.runId,
      idempotencyKey: "council-judge-decision:" + createHash("sha256")
        .update(input.record.source + "\\0" + recordedAt + "\\0" + JSON.stringify(input.record.decision))
        .digest("hex"),
      event: {
        type: "collaboration.council.judge.decision.recorded",
        payload: { schemaVersion: 1, decision: input.record.decision, source: input.record.source, recordedAt }
      }
    });
  }

  async appendSeatPrivateNote(input: { runId: string; note: SeatPrivateNote }): Promise<CollaborationAppendReceipt> {
    const note = seatPrivateNoteSchema.parse(input.note);
    return this.append({
      runId: input.runId,
      idempotencyKey: "council-private-seat-note:" + note.noteId,
      event: { type: "collaboration.seat.private.recorded", agentId: note.seatId, payload: { note } }
    });
  }

  async appendJudgePrivateNote(input: { runId: string; note: JudgePrivateNoteInput }): Promise<CollaborationAppendReceipt> {
    const note = judgePrivateNoteSchema.parse(input.note);
    return this.append({
      runId: input.runId,
      idempotencyKey: "council-private-judge-note:" + note.noteId,
      event: { type: "collaboration.council.judge.private.recorded", payload: { note } }
    });
  }

  async readSeatPrivateNotes(input: { runId: string; seatId: CouncilSeatId; requesterSeatId: CouncilSeatId }): Promise<SeatPrivateNote[]> {
    if (input.requesterSeatId !== input.seatId) throw new Error("A seat may read only its own private notes.");
    const run = await this.runStore.readRun(input.runId);
    if (!run) throw new Error("Unknown run: " + input.runId);
    return run.events.flatMap((event) => {
      if (event.type !== "collaboration.seat.private.recorded") return [];
      const parsed = seatPrivateNoteSchema.safeParse(event.payload.note);
      return parsed.success && parsed.data.seatId === input.seatId ? [parsed.data] : [];
    });
  }

  async readJudgePrivateNotes(input: { runId: string; access: "judge_audit" }): Promise<JudgePrivateNote[]> {
    if (input.access !== "judge_audit") throw new Error("Judge private notes require audit access.");
    const run = await this.runStore.readRun(input.runId);
    if (!run) throw new Error("Unknown run: " + input.runId);
    return run.events.flatMap((event) => {
      if (event.type !== "collaboration.council.judge.private.recorded") return [];
      const parsed = judgePrivateNoteSchema.safeParse(event.payload.note);
      return parsed.success ? [parsed.data] : [];
    });
  }

  async readJudgeDecisions(input: { runId: string; access: "judge_audit" }): Promise<JudgeDecisionRecordInput[]> {
    if (input.access !== "judge_audit") throw new Error("Judge decisions require audit access.");
    const run = await this.runStore.readRun(input.runId);
    if (!run) throw new Error("Unknown run: " + input.runId);
    return run.events.flatMap((event) => {
      if (event.type !== "collaboration.council.judge.decision.recorded" || !validateCollaborationEventPayload(event.type, event.payload)) return [];
      return [{
        decision: event.payload.decision as JudgeDecisionRecordInput["decision"],
        source: event.payload.source as JudgeDecisionRecordInput["source"],
        recordedAt: event.payload.recordedAt as string
      }];
    });
  }

  async readConversationalWorkspace(input: { runId: string }): Promise<ConversationalCouncilWorkspace> {
    const run = await this.runStore.readRun(input.runId);
    if (!run) throw new Error(`Unknown run: ${input.runId}`);
    const events = await this.collectEvents(input.runId);
    const turns = events.flatMap((event): ConversationalTurnRecord[] => {
      if (event.type !== "collaboration.conversation.turn.recorded" ||
          !validateCollaborationEventPayload(event.type, event.payload)) return [];
      return [{
        eventId: event.eventId,
        seq: event.seq,
        ...(event.payload as Omit<ConversationalTurnRecord, "eventId" | "seq">)
      }];
    });
    const dialogue = events.flatMap((event): ConversationalDialogueRecord[] => {
      if (event.type !== "collaboration.conversation.dialogue.recorded" ||
          !validateCollaborationEventPayload(event.type, event.payload)) return [];
      return [{
        eventId: event.eventId,
        seq: event.seq,
        ...(event.payload as Omit<ConversationalDialogueRecord, "eventId" | "seq">)
      }];
    });
    return {
      schemaVersion: 1,
      runId: input.runId,
      cursor: { runId: input.runId, seq: Math.max(0, events.at(-1)?.seq ?? 0) },
      objective: run.request.question,
      status: run.status,
      turns,
      dialogue
    };
  }

  async readCouncilWorkspace(input: { runId: string }): Promise<CouncilWorkspace> {
    const run = await this.runStore.readRun(input.runId);
    if (!run) throw new Error(`Unknown run: ${input.runId}`);
    return projectCouncilWorkspace(run);
  }

  async readSeatWorkspace(input: { runId: string; seatId: CouncilSeatId }): Promise<SeatWorkspaceView> {
    const run = await this.runStore.readRun(input.runId);
    if (!run) throw new Error(`Unknown run: ${input.runId}`);
    return seatWorkspaceView(run, input.seatId);
  }

  async readEvents(input: { runId: string; afterSeq: number; limit: number }): Promise<CollaborationEventPage> {
    const page = await this.runStore.readEvents(input.runId, input.afterSeq, input.limit);
    if (!page) throw new Error(`Unknown run: ${input.runId}`);
    const cursor: CollaborationBoardCursor = {
      runId: input.runId,
      seq: Math.max(0, page.nextAfterSeq ?? page.headSeq)
    };
    const publicEvents = page.events.filter((event) => !isPrivateOrRuntimeEvent(event.type));
    return {
      events: publicEvents,
      cursor,
      hasMore: page.hasMore,
      nextSeq: page.hasMore ? page.nextAfterSeq : null
    };
  }

  async append(input: CollaborationAppendRequest): Promise<CollaborationAppendReceipt> {
    const parsedType = collaborationEventTypeSchema.safeParse(input.event.type);
    if (!parsedType.success || !validateCollaborationEventPayload(input.event.type, input.event.payload)) {
      throw new Error(`Invalid collaboration event payload for ${input.event.type}.`);
    }

    const receipt = await this.runStore.appendEventWithReceipt(input.runId, {
      type: input.event.type,
      payload: input.event.payload,
      ...(input.event.agentId ? { agentId: input.event.agentId } : {})
    }, {
      idempotencyKey: input.idempotencyKey,
      ...(input.expectedLastSeq !== undefined ? { expectedLastSeq: input.expectedLastSeq } : {})
    });

    return {
      event: receipt.event,
      cursor: { runId: input.runId, seq: receipt.event.seq },
      duplicate: receipt.duplicate
    };
  }

  private async collectEvents(runId: string): Promise<CouncilEvent[]> {
    const events: CouncilEvent[] = [];
    let afterSeq = -1;
    while (true) {
      const page = await this.runStore.readEvents(runId, afterSeq, PAGE_SIZE);
      if (!page) throw new Error(`Unknown run: ${runId}`);
      events.push(...page.events);
      if (!page.hasMore) return events;
      if (page.nextAfterSeq === null || page.nextAfterSeq <= afterSeq) {
        throw new Error("RunStore replay returned a non-advancing event cursor.");
      }
      afterSeq = page.nextAfterSeq;
    }
  }
}

function isPrivateOrRuntimeEvent(type: string): boolean {
  return type === "collaboration.seat.private.recorded" ||
    type === "collaboration.council.judge.private.recorded" ||
    type === "collaboration.council.judge.decision.recorded" ||
    type.startsWith("collaboration.council.provider.") ||
    type.startsWith("collaboration.council.orchestration.") ||
    type === "council.loop.judge.decision" ||
    type === "council.loop.checkpoint";
}
