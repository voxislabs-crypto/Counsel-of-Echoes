import type { CouncilEvent } from "../core/schemas.js";
import {
  collaborationBoardSnapshotSchema,
  type CollaborationAppendReceipt,
  type CollaborationBlackboard,
  type CollaborationBoardSnapshot,
  type CollaborationEventPage,
  type CollaborationAppendRequest,
  type CollaborationBoardCursor,
  type NegotiationThread,
  type SeatWorkItem
} from "./collaborationFabricContracts.js";
import { collaborationEventTypeSchema, validateCollaborationEventPayload } from "./collaborationSchemas.js";
import { RunStore } from "../store/runStore.js";

const PAGE_SIZE = 500;

type ProjectionState = {
  scopeId: string | null;
  threads: Map<string, NegotiationThread>;
  workItems: Map<string, SeatWorkItem>;
  contributionRefs: Set<string>;
  findingRefs: Set<string>;
  revisionRefs: Set<string>;
};

export class RunStoreBlackboardAdapter implements CollaborationBlackboard {
  constructor(private readonly runStore: RunStore) {}

  async readSnapshot(input: { runId: string; afterSeq?: number }): Promise<CollaborationBoardSnapshot> {
    if (input.afterSeq !== undefined &&
        (!Number.isInteger(input.afterSeq) || input.afterSeq < -1)) {
      throw new Error("Blackboard snapshot cursor must be an integer greater than or equal to -1.");
    }

    const state: ProjectionState = {
      scopeId: null,
      threads: new Map(),
      workItems: new Map(),
      contributionRefs: new Set(),
      findingRefs: new Set(),
      revisionRefs: new Set()
    };

    let afterSeq = -1;
    let headSeq = -1;
    while (true) {
      const page = await this.runStore.readEvents(input.runId, afterSeq, PAGE_SIZE);
      if (!page) throw new Error(`Unknown run: ${input.runId}`);
      headSeq = page.headSeq;
      for (const event of page.events) this.applyEvent(state, event);
      if (!page.hasMore) break;
      if (page.nextAfterSeq === null || page.nextAfterSeq <= afterSeq) {
        throw new Error("RunStore replay returned a non-advancing event cursor.");
      }
      afterSeq = page.nextAfterSeq;
    }

    const cursorSeq = Math.max(0, headSeq);
    if (input.afterSeq !== undefined && input.afterSeq > cursorSeq) {
      throw new Error("Requested Blackboard cursor is ahead of the committed run head.");
    }
    if (!state.scopeId) {
      throw new Error(`Run ${input.runId} has no collaboration scope in its event history.`);
    }

    const snapshot = {
      schemaVersion: 1 as const,
      runId: input.runId,
      scopeId: state.scopeId,
      cursor: { runId: input.runId, seq: cursorSeq },
      boardVersion: cursorSeq,
      capturedAt: new Date().toISOString(),
      negotiationThreads: [...state.threads.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      queuedWorkItems: [...state.workItems.values()].sort((a, b) => a.queuedAt.localeCompare(b.queuedAt)),
      contributionRefs: [...state.contributionRefs].sort(),
      findingRefs: [...state.findingRefs].sort(),
      revisionRefs: [...state.revisionRefs].sort()
    };
    return collaborationBoardSnapshotSchema.parse(snapshot);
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

  private applyEvent(state: ProjectionState, event: CouncilEvent): void {
    const payload = event.payload;
    const scopeId = readScopeId(payload);
    if (scopeId) {
      if (state.scopeId && state.scopeId !== scopeId) {
        throw new Error(`Run contains multiple collaboration scopes: ${state.scopeId} and ${scopeId}.`);
      }
      state.scopeId = scopeId;
    }

    switch (event.type) {
      case "collaboration.seat.completed": {
        const contribution = payload.contribution as { contributionId: string; findingIds: string[]; proposedRevisionId: string | null };
        state.contributionRefs.add(contribution.contributionId);
        contribution.findingIds.forEach((id) => state.findingRefs.add(id));
        if (contribution.proposedRevisionId) state.revisionRefs.add(contribution.proposedRevisionId);
        break;
      }
      case "collaboration.finding.recorded": {
        const finding = payload.finding as { findingId: string };
        state.findingRefs.add(finding.findingId);
        break;
      }
      case "collaboration.revision.created": {
        const revision = payload.revision as { revisionId: string };
        state.revisionRefs.add(revision.revisionId);
        break;
      }
      case "collaboration.negotiation.thread.opened": {
        const thread = payload.thread as NegotiationThread;
        if (state.threads.has(thread.threadId)) {
          throw new Error(`Duplicate Blackboard thread open: ${thread.threadId}.`);
        }
        state.threads.set(thread.threadId, thread);
        break;
      }
      case "collaboration.negotiation.action.applied": {
        const thread = payload.nextThread as NegotiationThread;
        const previous = state.threads.get(thread.threadId);
        if (!previous || thread.version !== previous.version + 1) {
          throw new Error(`Non-contiguous Blackboard thread version for ${thread.threadId}.`);
        }
        state.threads.set(thread.threadId, thread);
        break;
      }
      case "collaboration.work.queued": {
        const item = payload.item as SeatWorkItem;
        state.workItems.set(item.workItemId, item);
        break;
      }
      case "collaboration.work.started": {
        const item = state.workItems.get(String(payload.workItemId));
        if (item) {
          state.workItems.set(item.workItemId, {
            ...item,
            status: "leased",
            attemptCount: Number(payload.attempt)
          });
        }
        break;
      }
      case "collaboration.work.completed":
      case "collaboration.work.failed":
        state.workItems.delete(String(payload.workItemId));
        break;
      default:
        break;
    }
  }
}

function readScopeId(payload: Record<string, unknown>): string | null {
  const direct = payload.scopeId;
  if (typeof direct === "string" && direct.length > 0) return direct;
  for (const key of ["scope", "thread", "nextThread", "item", "finding", "contribution", "revision"]) {
    const nested = payload[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      const value = (nested as Record<string, unknown>).scopeId;
      if (typeof value === "string" && value.length > 0) return value;
    }
  }
  return null;
}
