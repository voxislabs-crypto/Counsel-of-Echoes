import { randomUUID } from "node:crypto";
import type { CouncilEvent } from "../core/schemas.js";
import { RunStore } from "../store/runStore.js";
import type { RunStoreBlackboardAdapter } from "./collaborationBlackboard.js";
import {
  seatWorkItemSchema,
  seatWorkLeaseSchema,
  type CollaborationWorkQueue,
  type NegotiationThread,
  type ReactiveCollaborationScheduler,
  type SeatWorkItem,
  type SeatWorkLease
} from "./collaborationFabricContracts.js";
import { councilSeatIds } from "../providers/seatBindings.js";

const SEATS = councilSeatIds;

export class EventReactiveScheduler implements ReactiveCollaborationScheduler {
  async planFromEvent(input: {
    runId: string;
    event: CouncilEvent;
    snapshot: { runId: string; scopeId: string; queuedWorkItems: SeatWorkItem[] };
  }): Promise<SeatWorkItem[]> {
    if (input.event.type === "collaboration.seat.private.recorded") return [];
    if (input.event.type === "collaboration.negotiation.thread.opened") {
      return planThreadWake(input.event, input.snapshot);
    }
    if (input.event.type === "collaboration.evidence.recorded") {
      return planEvidenceWake(input.event, input.snapshot);
    }
    return [];
  }
}

export class BlackboardWorkQueue implements CollaborationWorkQueue {
  private readonly leases = new Map<string, SeatWorkLease>();

  constructor(
    private readonly board: RunStoreBlackboardAdapter,
    private readonly store: RunStore,
    private readonly runId: string
  ) {}

  async enqueue(items: SeatWorkItem[]): Promise<{ acceptedWorkItemIds: string[]; duplicateWorkItemIds: string[] }> {
    const existing = await this.knownDedupeKeys();
    const acceptedWorkItemIds: string[] = [];
    const duplicateWorkItemIds: string[] = [];
    for (const candidate of items) {
      const item = seatWorkItemSchema.parse(candidate);
      if (item.runId !== this.runId) throw new Error("Work item run does not match the queue.");
      if (existing.has(item.dedupeKey)) {
        duplicateWorkItemIds.push(item.workItemId);
        continue;
      }
      await this.store.appendEvent(this.runId, {
        type: "collaboration.work.queued",
        agentId: item.seatId,
        payload: { item }
      });
      existing.add(item.dedupeKey);
      acceptedWorkItemIds.push(item.workItemId);
    }
    return { acceptedWorkItemIds, duplicateWorkItemIds };
  }

  async claimNext(input: {
    workerId: string;
    eligibleSeatIds?: Array<(typeof SEATS)[number]>;
    now: string;
    leaseDurationMs: number;
  }): Promise<SeatWorkLease | null> {
    const snapshot = await this.board.readSnapshot({ runId: this.runId });
    const completed = await this.completedWorkItemIds();
    const eligible = new Set(input.eligibleSeatIds ?? SEATS);
    const ready = snapshot.queuedWorkItems
      .filter((item) => item.status === "queued")
      .filter((item) => eligible.has(item.seatId))
      .filter((item) => item.attemptCount < item.maxAttempts)
      .filter((item) => !item.notBefore || item.notBefore <= input.now)
      .filter((item) => !item.expiresAt || item.expiresAt > input.now)
      .filter((item) => item.dependsOnWorkItemIds.every((dependency) => completed.has(dependency)))
      .sort((left, right) => right.priority - left.priority || left.queuedAt.localeCompare(right.queuedAt) || left.workItemId.localeCompare(right.workItemId));
    const item = ready[0];
    if (!item) return null;

    const attempt = item.attemptCount + 1;
    const leaseExpiresAt = new Date(Date.parse(input.now) + input.leaseDurationMs).toISOString();
    const lease = seatWorkLeaseSchema.parse({
      schemaVersion: 1,
      leaseId: randomUUID(),
      workerId: input.workerId,
      workItem: { ...item, status: "leased", attemptCount: attempt },
      attempt,
      leasedAt: input.now,
      leaseExpiresAt
    });
    await this.store.appendEvent(this.runId, {
      type: "collaboration.work.started",
      agentId: item.seatId,
      payload: {
        workItemId: item.workItemId,
        leaseId: lease.leaseId,
        workerId: input.workerId,
        seatId: item.seatId,
        attempt,
        leaseExpiresAt,
        startedAt: input.now
      }
    });
    this.leases.set(lease.leaseId, lease);
    return lease;
  }

  async acknowledge(input: { leaseId: string; resultEventIds: string[]; acknowledgedAt: string }): Promise<void> {
    const lease = this.requireLease(input.leaseId);
    await this.store.appendEvent(this.runId, {
      type: "collaboration.work.completed",
      agentId: lease.workItem.seatId,
      payload: {
        workItemId: lease.workItem.workItemId,
        leaseId: lease.leaseId,
        seatId: lease.workItem.seatId,
        attempt: lease.attempt,
        resultEventIds: input.resultEventIds,
        completedAt: input.acknowledgedAt
      }
    });
    this.leases.delete(input.leaseId);
  }

  async fail(input: { leaseId: string; reason: string; retryable: boolean; retryAt?: string | null }): Promise<void> {
    const lease = this.requireLease(input.leaseId);
    await this.store.appendEvent(this.runId, {
      type: "collaboration.work.failed",
      agentId: lease.workItem.seatId,
      payload: {
        workItemId: lease.workItem.workItemId,
        leaseId: lease.leaseId,
        seatId: lease.workItem.seatId,
        attempt: lease.attempt,
        retryable: input.retryable,
        reason: input.reason.trim().slice(0, 2000) || "Work failed.",
        failedAt: new Date().toISOString()
      }
    });
    this.leases.delete(input.leaseId);
    if (!input.retryable || lease.attempt >= lease.workItem.maxAttempts) return;
    const retry = seatWorkItemSchema.parse({
      ...lease.workItem,
      status: "queued",
      attemptCount: lease.attempt,
      queuedAt: input.retryAt ?? new Date().toISOString(),
      notBefore: input.retryAt ?? null
    });
    await this.store.appendEvent(this.runId, {
      type: "collaboration.work.queued",
      agentId: retry.seatId,
      payload: { item: retry }
    });
  }

  private requireLease(leaseId: string): SeatWorkLease {
    const lease = this.leases.get(leaseId);
    if (!lease) throw new Error(`Unknown work lease: ${leaseId}.`);
    return lease;
  }

  private async knownDedupeKeys(): Promise<Set<string>> {
    const keys = new Set<string>();
    for (const event of await readAll(this.store, this.runId)) {
      if (event.type !== "collaboration.work.queued") continue;
      const dedupeKey = (event.payload.item as { dedupeKey?: string } | undefined)?.dedupeKey;
      if (typeof dedupeKey === "string") keys.add(dedupeKey);
    }
    return keys;
  }

  private async completedWorkItemIds(): Promise<Set<string>> {
    const completed = new Set<string>();
    for (const event of await readAll(this.store, this.runId)) {
      if (event.type !== "collaboration.work.completed") continue;
      const workItemId = event.payload.workItemId;
      if (typeof workItemId === "string") completed.add(workItemId);
    }
    return completed;
  }
}

function planThreadWake(
  event: CouncilEvent,
  snapshot: { runId: string; scopeId: string; queuedWorkItems: SeatWorkItem[] }
): SeatWorkItem[] {
  const thread = event.payload.thread as NegotiationThread | undefined;
  if (!thread?.expectedResponderSeatId || thread.status !== "awaiting_response") return [];
  if (thread.runId !== snapshot.runId || thread.scopeId !== snapshot.scopeId) return [];
  const dedupeKey = `${thread.threadId}:${thread.expectedResponderSeatId}:respond`;
  if (snapshot.queuedWorkItems.some((item) => item.dedupeKey === dedupeKey)) return [];
  return [seatWorkItemSchema.parse({
    schemaVersion: 1,
    workItemId: randomUUID(),
    runId: snapshot.runId,
    scopeId: snapshot.scopeId,
    seatId: thread.expectedResponderSeatId,
    kind: "answer_challenge",
    reason: "challenge_received",
    sourceEventId: event.eventId,
    threadId: thread.threadId,
    subjectRefs: [thread.subject],
    readAfterSeq: event.seq,
    expectedOutputContractId: "negotiation_action.v1",
    priority: 80,
    dedupeKey,
    dependsOnWorkItemIds: [],
    attemptCount: 0,
    maxAttempts: 1,
    status: "queued",
    queuedAt: event.ts,
    notBefore: null,
    expiresAt: null
  })];
}

function planEvidenceWake(
  event: CouncilEvent,
  snapshot: { runId: string; scopeId: string; queuedWorkItems: SeatWorkItem[] }
): SeatWorkItem[] {
  const item = event.payload.item as { evidenceId?: string; scopeId?: string; seatId?: string | null } | undefined;
  if (!item?.evidenceId || item.scopeId !== snapshot.scopeId) return [];
  return SEATS.filter((seatId) => seatId !== item.seatId).flatMap((seatId) => {
    const dedupeKey = `${snapshot.scopeId}:${seatId}:evaluate-evidence`;
    if (snapshot.queuedWorkItems.some((work) => work.dedupeKey === dedupeKey)) return [];
    return [seatWorkItemSchema.parse({
      schemaVersion: 1,
      workItemId: randomUUID(),
      runId: snapshot.runId,
      scopeId: snapshot.scopeId,
      seatId,
      kind: "evaluate_evidence",
      reason: "material_evidence_added",
      sourceEventId: event.eventId,
      threadId: null,
      subjectRefs: [{ kind: "question", id: item.evidenceId, revision: null }],
      readAfterSeq: event.seq,
      expectedOutputContractId: "evidence_review.v1",
      priority: 40,
      dedupeKey,
      dependsOnWorkItemIds: [],
      attemptCount: 0,
      maxAttempts: 1,
      status: "queued",
      queuedAt: event.ts,
      notBefore: null,
      expiresAt: null
    })];
  });
}

async function readAll(store: RunStore, runId: string): Promise<CouncilEvent[]> {
  const events: CouncilEvent[] = [];
  let afterSeq = -1;
  while (true) {
    const page = await store.readEvents(runId, afterSeq, 500);
    if (!page) throw new Error(`Unknown run: ${runId}`);
    events.push(...page.events);
    if (!page.hasMore || page.nextAfterSeq === null) return events;
    afterSeq = page.nextAfterSeq;
  }
}
