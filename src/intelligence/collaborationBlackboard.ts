import type { CouncilEvent } from "../core/schemas.js";
import { RunStore } from "../store/runStore.js";
import {
  collaborationBoardSnapshotSchema,
  type CollaborationAppendReceipt,
  type CollaborationAppendRequest,
  type CollaborationBlackboard,
  type CollaborationBoardCursor,
  type CollaborationBoardSnapshot,
  type CollaborationEventPage
} from "./collaborationFabricContracts.js";
import { collaborationEventTypeSchema, validateCollaborationEventPayload } from "./collaborationSchemas.js";
import {
  foldBoard,
  projectCouncilWorkspace,
  seatWorkspaceView,
  type CouncilSeatId,
  type CouncilWorkspace,
  type SeatWorkspaceView
} from "./seatWorkspace.js";

const PAGE_SIZE = 500;

export class RunStoreBlackboardAdapter implements CollaborationBlackboard {
  constructor(private readonly runStore: RunStore) {}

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
    return {
      events: page.events,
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
