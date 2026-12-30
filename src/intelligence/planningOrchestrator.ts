import { randomUUID } from "node:crypto";
import { buildResolutionTrace } from "../core/judge.js";
import type { Critique, Proposal, ResolutionTraceItem, Synthesis } from "../core/schemas.js";
import { isRunCancellation, throwIfAborted } from "../providers/providerSignal.js";
import { councilSeatIds } from "../providers/seatBindings.js";
import type { CouncilProvider } from "../providers/types.js";
import type { EvidenceBundle } from "../research/schemas.js";
import { sourceAdapterFor } from "../research/seatSources.js";
import { RunStore } from "../store/runStore.js";
import type { RunStoreBlackboardAdapter } from "./collaborationBlackboard.js";
import {
  negotiationActionSchema,
  negotiationThreadSchema,
  seatWorkItemSchema,
  type NegotiationThread,
  type SeatWorkItem,
  type SeatWorkLease
} from "./collaborationFabricContracts.js";
import { appendCursorStamped } from "./collaborationWrite.js";
import {
  chamberScopeId,
  closeChamberWorkspace,
  contributionIdFor,
  openChamberWorkspace,
  publishCritique,
  publishToolEvidence,
  recordPrivateDraft,
  releasePrivateDrafts
} from "./chamberWorkspace.js";
import { ISSUE_PROTOCOL_ID, ISSUE_PROTOCOL_VERSION, IssueNegotiationProtocol } from "./issueNegotiation.js";
import { BlackboardWorkQueue, EventReactiveScheduler } from "./reactiveScheduler.js";
import {
  bundleFromWorkspace,
  digestForSeat,
  proposalFromShared,
  type CouncilSeatId
} from "./seatWorkspace.js";

const NEXT_SEAT: Record<CouncilSeatId, CouncilSeatId> = {
  gpt: "claude",
  claude: "grok",
  grok: "gpt"
};
const WORKER_ID = "blackboard-orchestrator";

export type PlanningToolHit = {
  evidenceId: string;
  title: string;
  excerpt: string;
  url: string;
};

export interface PlanningTool {
  readonly name: string;
  search(input: { seatId: CouncilSeatId; query: string }): Promise<PlanningToolHit[]>;
}

export function livePlanningTool(): PlanningTool {
  return {
    name: "live-research-sources",
    async search({ seatId, query }) {
      const adapter = sourceAdapterFor(seatId);
      if (!adapter) throw new Error(`No live research adapter is registered for ${seatId}.`);
      const retrieval = await adapter.retrieve(query);
      if (retrieval.items.length === 0 && (retrieval.failed > 0 || retrieval.error)) {
        throw new Error(`Live ${adapter.sourceKind} retrieval failed: ${retrieval.error ?? "no usable evidence was returned"}`);
      }
      return retrieval.items.map((item) => ({
        evidenceId: `${seatId}-${item.id}`,
        title: item.title,
        excerpt: item.excerpt,
        url: item.sourceUrl
      }));
    }
  };
}

/** Explicit deterministic fixture. Never wire this into production composition. */
export function fixturePlanningTool(): PlanningTool {
  const focus: Record<CouncilSeatId, string> = {
    gpt: "Sequence the work before any repository change",
    claude: "Name the risks and the evidence gap",
    grok: "Keep the dissent visible"
  };
  return {
    name: "planning-fixture",
    async search({ seatId, query }) {
      return [{
        evidenceId: `tool-${seatId}-0001`,
        title: `${seatId} planning note`,
        excerpt: `${focus[seatId]}: ${query}`.slice(0, 800),
        url: `https://example.test/planning/${seatId}`
      }];
    }
  };
}

export type PlanningResult = {
  runId: string;
  scopeId: string;
  cursor: number;
  plan: string;
  nextActions: string[];
  resolutionTrace: ResolutionTraceItem[];
  confidence: {
    confidenceBand: Synthesis["confidenceBand"];
    claimScore: number;
    consensus: string;
    evidence: string;
  };
  dissent: string[];
  workItemIds: string[];
  parallelResearch: true;
  forgeInvoked: false;
  forgeAuthority: "none";
  tool: string;
  researchWarnings: string[];
};

export async function runPlanningSession(input: {
  store: RunStore;
  board: RunStoreBlackboardAdapter;
  providers: CouncilProvider[];
  objective: string;
  tool: PlanningTool;
  signal?: AbortSignal;
}): Promise<PlanningResult> {
  const providersBySeat = requireSeats(input.providers);
  const tool = input.tool;
  const objective = input.objective.trim();
  if (objective.length < 10 || objective.length > 4000) {
    throw new Error("Planning objective must be between 10 and 4000 characters.");
  }
  const mode = input.providers.every((provider) => provider.mode === "live")
    ? "live"
    : input.providers.every((provider) => provider.mode === "ollama")
      ? "ollama"
      : input.providers.every((provider) => provider.mode === "mock")
        ? "mock"
        : (() => { throw new Error("Planning requires all three Council seats to use the same explicit provider mode."); })();
  const run = input.store.createRun({
    question: objective,
    context: "Implementation planning session. Seats coordinate through the Blackboard. Forge is not authorized to apply changes.",
    mode,
    research: false,
    lens: "general",
    workspace: true
  }, councilSeatIds.map((seatId) => {
    const provider = providersBySeat.get(seatId)!;
    return {
      seatId,
      providerId: provider.providerName,
      modelId: provider.modelName,
      endpoint: provider.endpoint
    };
  }));
  const runId = run.runId;
  const scopeId = chamberScopeId(runId);
  const queue = new BlackboardWorkQueue(input.board, input.store, runId);
  const scheduler = new EventReactiveScheduler();
  const protocol = new IssueNegotiationProtocol();
  const workItemIds: string[] = [];

  try {
    throwIfAborted(input.signal);
    await input.store.setStatus(runId, "running");
    await input.store.appendEvent(runId, {
      type: "run.started",
      payload: { question: objective, forgeAuthority: "none", tool: tool.name }
    });
    await openChamberWorkspace(input.store, runId, objective, "research_deliberation");
    const opened = input.store.getRun(runId)?.events.find((event) => event.type === "collaboration.chamber.opened");
    if (!opened) throw new Error("Planning session did not open a workspace.");

    const researchItems = councilSeatIds.map((seatId) => makeWork({
      runId,
      scopeId,
      seatId,
      kind: "research",
      reason: "initial_assignment",
      sourceEventId: opened.eventId,
      dedupeKey: `${scopeId}:${seatId}:research`,
      priority: 50,
      dependsOnWorkItemIds: []
    }));
    workItemIds.push(...(await queue.enqueue(researchItems)).acceptedWorkItemIds);
    const researchLeases = await claimReady(queue);
    if (researchLeases.length !== councilSeatIds.length) {
      throw new Error("Research work did not lease all three seats.");
    }
    const researched = await Promise.all(researchLeases.map((lease) => researchSeat({
      lease,
      providersBySeat,
      tool,
      objective,
      runId,
      store: input.store,
      board: input.board,
      queue,
      signal: input.signal
    })));
    const researchWarnings = researched.flatMap((item) => item.researchFailure
      ? [`${item.lease.workItem.seatId}: ${item.researchFailure}`]
      : []);

    for (const item of researched) {
      const noteEventId = await recordPrivateDraft(input.store, runId, item.proposal);
      const evidenceEventIds = await publishToolEvidence(input.store, runId, item.lease.workItem.seatId, item.hits);
      await queue.acknowledge({
        leaseId: item.lease.leaseId,
        resultEventIds: [noteEventId, ...evidenceEventIds],
        acknowledgedAt: new Date().toISOString()
      });
    }
    await releasePrivateDrafts(input.store, runId, "research");
    for (const item of researched) {
      await input.store.appendEvent(runId, {
        type: "proposal.completed",
        agentId: item.proposal.agentId,
        payload: { proposal: item.proposal }
      });
    }

    const researchIds = researchLeases.map((lease) => lease.workItem.workItemId);
    const critiquePlans: SeatWorkItem[] = [];
    for (const seatId of councilSeatIds) {
      const threadEvent = await openCritiqueThread({
        store: input.store,
        runId,
        scopeId,
        authorSeatId: seatId,
        responderSeatId: NEXT_SEAT[seatId],
        protocol
      });
      const snapshot = await input.board.readSnapshot({ runId });
      const planned = await scheduler.planFromEvent({ runId, event: threadEvent, snapshot });
      critiquePlans.push(...planned.map((item) => seatWorkItemSchema.parse({
        ...item,
        dependsOnWorkItemIds: researchIds
      })));
    }
    if (critiquePlans.length !== councilSeatIds.length) {
      throw new Error("Opening a negotiation thread did not schedule one responder.");
    }
    const queuedCritiques = await queue.enqueue(critiquePlans);
    workItemIds.push(...queuedCritiques.acceptedWorkItemIds);
    workItemIds.push(...(await queue.enqueue([makeWork({
      runId,
      scopeId,
      seatId: "claude",
      kind: "prepare_synthesis",
      reason: "protocol_transition",
      sourceEventId: opened.eventId,
      dedupeKey: `${scopeId}:claude:synthesis`,
      priority: 90,
      dependsOnWorkItemIds: queuedCritiques.acceptedWorkItemIds
    })])).acceptedWorkItemIds);

    const critiqueLeases = await claimReady(queue);
    if (critiqueLeases.length !== councilSeatIds.length) {
      throw new Error("Critique work was not ready for every seat.");
    }
    const critiques = await Promise.all(critiqueLeases.map((lease) => critiqueSeat({
      lease,
      providersBySeat,
      objective,
      runId,
      board: input.board,
      queue,
      signal: input.signal
    })));
    for (const item of critiques) {
      await commitCritique(input.store, queue, protocol, runId, item);
    }

    const synthesisLeases = await claimReady(queue);
    if (synthesisLeases.length !== 1 || synthesisLeases[0]?.workItem.kind !== "prepare_synthesis") {
      throw new Error("Synthesis work was not ready after critique.");
    }
    const synthesis = await commitSynthesis({
      lease: synthesisLeases[0],
      providersBySeat,
      objective,
      runId,
      store: input.store,
      board: input.board,
      queue,
      signal: input.signal
    });
    const view = await input.board.readCouncilWorkspace({ runId });
    if (!view.confidence) throw new Error("Workspace did not keep the chamber confidence signals.");
    await input.store.appendEvent(runId, {
      type: "run.completed",
      payload: { confidenceBand: synthesis.confidenceBand, forgeAuthority: "none", researchWarnings }
    });
    await input.store.setStatus(runId, "completed");
    return {
      runId,
      scopeId,
      cursor: view.cursor.seq,
      plan: synthesis.finalAnswer,
      nextActions: synthesis.nextActions,
      resolutionTrace: view.resolutionTrace,
      confidence: view.confidence,
      dissent: view.dissent.map((item) => item.statement),
      workItemIds,
      parallelResearch: true,
      forgeInvoked: false,
      forgeAuthority: "none",
      tool: tool.name,
      researchWarnings
    };
  } catch (error) {
    const message = input.signal?.aborted ? "Run cancelled." : messageOf(error);
    await input.store.appendEvent(runId, { type: "run.failed", payload: { message } }).catch(() => undefined);
    await input.store.setStatus(runId, "failed", message).catch(() => undefined);
    const failed = error instanceof Error ? error : new Error(message);
    if (typeof (failed as { runId?: unknown }).runId !== "string") {
      Object.assign(failed, { runId });
    }
    throw failed;
  }
}

async function researchSeat(input: {
  lease: SeatWorkLease;
  providersBySeat: Map<CouncilSeatId, CouncilProvider>;
  tool: PlanningTool;
  objective: string;
  runId: string;
  store: RunStore;
  board: RunStoreBlackboardAdapter;
  queue: BlackboardWorkQueue;
  signal?: AbortSignal;
}): Promise<{ lease: SeatWorkLease; proposal: Proposal; hits: PlanningToolHit[]; researchFailure?: string }> {
  try {
    throwIfAborted(input.signal);
    const seatId = input.lease.workItem.seatId;
    const shared = await input.board.readCouncilWorkspace({ runId: input.runId });
    let hits: PlanningToolHit[] = [];
    let researchFailure: string | undefined;
    try {
      hits = (await input.tool.search({ seatId, query: input.objective })).slice(0, 3);
      await input.store.appendEvent(input.runId, {
        type: "research.completed",
        agentId: seatId,
        payload: { query: input.objective, source: input.tool.name, itemCount: hits.length, status: "ok" }
      });
    } catch (error) {
      if (input.signal?.aborted || isRunCancellation(error)) throw error;
      researchFailure = messageOf(error);
      await input.store.appendEvent(input.runId, {
        type: "research.failed",
        agentId: seatId,
        payload: { query: input.objective, source: input.tool.name, status: "partial", message: researchFailure }
      });
    }
    const evidence = bundleFromHits(hits, input.objective);
    const context = [
      digestForSeat(shared, seatId),
      ...(researchFailure ? [`LIVE RESEARCH FAILURE: ${researchFailure}. No evidence was retrieved from this seat's configured source. Do not invent sources or citations; state this limitation.`] : [])
    ].join("\n\n");
    const proposal = await input.providersBySeat.get(seatId)!.propose({
      question: input.objective,
      context,
      peers: [],
      ...(evidence ? { evidence } : {}),
      signal: input.signal
    });
    return { lease: input.lease, proposal, hits, ...(researchFailure ? { researchFailure } : {}) };
  } catch (error) {
    await input.queue.fail({ leaseId: input.lease.leaseId, reason: messageOf(error), retryable: false });
    throw error;
  }
}

async function critiqueSeat(input: {
  lease: SeatWorkLease;
  providersBySeat: Map<CouncilSeatId, CouncilProvider>;
  objective: string;
  runId: string;
  board: RunStoreBlackboardAdapter;
  queue: BlackboardWorkQueue;
  signal?: AbortSignal;
}): Promise<{ lease: SeatWorkLease; critique: Critique; thread: NegotiationThread }> {
  try {
    throwIfAborted(input.signal);
    const seatId = input.lease.workItem.seatId;
    const shared = await input.board.readCouncilWorkspace({ runId: input.runId });
    const subjectId = input.lease.workItem.subjectRefs[0]?.id;
    const targetContribution = shared.contributions.find((item) => item.contributionId === subjectId);
    if (!targetContribution) throw new Error("Critique work has no contribution on the shared workspace.");
    const target = proposalFromShared(shared, targetContribution.seatId, `workspace-${targetContribution.seatId}`);
    if (!target) throw new Error("Shared contribution could not be read as a proposal.");
    const peers = councilSeatIds.flatMap((candidate) => {
      if (candidate === seatId) return [];
      const proposal = proposalFromShared(shared, candidate, `workspace-${candidate}`);
      return proposal ? [proposal] : [];
    });
    const thread = shared.negotiationThreads.find((item) => item.threadId === input.lease.workItem.threadId);
    if (!thread) throw new Error("Critique work lost its negotiation thread.");
    const critique = await input.providersBySeat.get(seatId)!.critique({
      question: input.objective,
      context: digestForSeat(shared, seatId),
      target,
      peers,
      evidence: bundleFromWorkspace(shared, input.objective),
      signal: input.signal
    });
    return { lease: input.lease, critique, thread };
  } catch (error) {
    await input.queue.fail({ leaseId: input.lease.leaseId, reason: messageOf(error), retryable: false });
    throw error;
  }
}

async function commitCritique(
  store: RunStore,
  queue: BlackboardWorkQueue,
  protocol: IssueNegotiationProtocol,
  runId: string,
  item: { lease: SeatWorkLease; critique: Critique; thread: NegotiationThread }
): Promise<void> {
  if (!isSeat(item.critique.agentId) || !isSeat(item.critique.targetAgentId)) {
    throw new Error("Critique named a seat outside the council.");
  }
  const createdAt = new Date().toISOString();
  const publishedConfidence = (store.getRun(runId)?.events.find((event) => {
    if (event.type !== "collaboration.seat.completed") return false;
    const body = event.payload.contribution as { contributionId?: string; confidence?: number };
    return body.contributionId === item.thread.subject.id;
  })?.payload.contribution as { confidence?: number } | undefined)?.confidence;
  if (typeof publishedConfidence !== "number") {
    throw new Error("Negotiation challenge requires the published contribution confidence.");
  }
  const action = negotiationActionSchema.parse({
    schemaVersion: 1,
    actionId: randomUUID(),
    threadId: item.thread.threadId,
    protocolId: ISSUE_PROTOCOL_ID,
    protocolVersion: ISSUE_PROTOCOL_VERSION,
    actorSeatId: item.lease.workItem.seatId,
    kind: "challenge",
    subject: item.thread.subject,
    targetActionId: null,
    body: clip(item.critique.concerns[0] ?? item.critique.recommendation),
    rationale: clip(`Proposer confidence on the challenged contribution is ${publishedConfidence}. ${item.critique.concerns.join(" ")}`),
    evidenceRefs: [],
    position: "disagree",
    confidence: publishedConfidence,
    expectedThreadVersion: item.thread.version,
    basedOnBoardSeq: item.lease.workItem.readAfterSeq,
    createdAt
  });
  const head = store.getRun(runId)?.events.at(-1)?.seq ?? -1;
  const transition = protocol.applyAction({ thread: item.thread, action, currentBoardSeq: head + 1 });
  if (!transition.accepted || !transition.nextThread) throw new Error(transition.reason);
  const applied = await appendCursorStamped(store, runId, {
    type: "collaboration.negotiation.action.applied",
    agentId: action.actorSeatId,
    payload: {
      action,
      previousThreadVersion: item.thread.version,
      nextThread: transition.nextThread
    }
  });
  const challengeEventId = await publishCritique(store, runId, item.critique);
  await store.appendEvent(runId, {
    type: "critique.completed",
    agentId: item.critique.agentId,
    payload: { critique: item.critique, round: 1 }
  });
  await queue.acknowledge({
    leaseId: item.lease.leaseId,
    resultEventIds: [applied.eventId, challengeEventId],
    acknowledgedAt: new Date().toISOString()
  });
}

async function commitSynthesis(input: {
  lease: SeatWorkLease;
  providersBySeat: Map<CouncilSeatId, CouncilProvider>;
  objective: string;
  runId: string;
  store: RunStore;
  board: RunStoreBlackboardAdapter;
  queue: BlackboardWorkQueue;
  signal?: AbortSignal;
}): Promise<Synthesis> {
  try {
    throwIfAborted(input.signal);
    const shared = await input.board.readCouncilWorkspace({ runId: input.runId });
    const proposals = councilSeatIds.map((seatId) => proposalFromShared(shared, seatId, `workspace-${seatId}`));
    if (proposals.some((proposal) => !proposal)) throw new Error("Synthesis could not read every seat from the workspace.");
    const readyProposals = proposals.filter((proposal): proposal is Proposal => Boolean(proposal));
    const run = input.store.getRun(input.runId);
    const critiques = (run?.critiques ?? []).filter((critique) => isSeat(critique.agentId));
    if (critiques.length < councilSeatIds.length) throw new Error("Synthesis did not find a committed critique from every seat.");
    const evidence = bundleFromWorkspace(shared, input.objective);
    const resolutionTrace = buildResolutionTrace(readyProposals, critiques, evidence);
    const synthesis = await input.providersBySeat.get("claude")!.synthesize({
      question: input.objective,
      context: digestForSeat(shared, "claude"),
      proposals: readyProposals,
      critiques,
      resolutionTrace,
      ...(evidence ? { evidence } : {}),
      signal: input.signal
    });
    const completed = await input.store.appendEvent(input.runId, {
      type: "synthesis.completed",
      agentId: "claude",
      payload: { synthesis }
    });
    await closeChamberWorkspace(input.store, input.runId, synthesis);
    await input.queue.acknowledge({
      leaseId: input.lease.leaseId,
      resultEventIds: [completed.eventId],
      acknowledgedAt: new Date().toISOString()
    });
    return synthesis;
  } catch (error) {
    await input.queue.fail({ leaseId: input.lease.leaseId, reason: messageOf(error), retryable: false });
    throw error;
  }
}

async function openCritiqueThread(input: {
  store: RunStore;
  runId: string;
  scopeId: string;
  authorSeatId: CouncilSeatId;
  responderSeatId: CouncilSeatId;
  protocol: IssueNegotiationProtocol;
}) {
  const contributionId = contributionIdFor(input.runId, input.authorSeatId, "research");
  const subject = { kind: "contribution" as const, id: contributionId, revision: null };
  const opening = input.protocol.canOpen({ modeId: "research_deliberation", subject });
  if (!opening.accepted) throw new Error(opening.reason);
  const now = new Date().toISOString();
  const thread = negotiationThreadSchema.parse({
    schemaVersion: 1,
    threadId: randomUUID(),
    runId: input.runId,
    scopeId: input.scopeId,
    protocolId: ISSUE_PROTOCOL_ID,
    protocolVersion: ISSUE_PROTOCOL_VERSION,
    modeId: "research_deliberation",
    subject,
    participantSeatIds: [...councilSeatIds],
    openedBySeatId: input.authorSeatId,
    responsibleSeatId: input.authorSeatId,
    expectedResponderSeatId: input.responderSeatId,
    status: "awaiting_response",
    exchangeCount: 0,
    maxExchanges: 4,
    version: 0,
    lastEventSeq: 0,
    createdAt: now,
    updatedAt: now
  });
  return appendCursorStamped(input.store, input.runId, {
    type: "collaboration.negotiation.thread.opened",
    agentId: input.authorSeatId,
    payload: { thread }
  });
}

function makeWork(input: {
  runId: string;
  scopeId: string;
  seatId: CouncilSeatId;
  kind: SeatWorkItem["kind"];
  reason: SeatWorkItem["reason"];
  sourceEventId: string;
  dedupeKey: string;
  priority: number;
  dependsOnWorkItemIds: string[];
}): SeatWorkItem {
  return seatWorkItemSchema.parse({
    schemaVersion: 1,
    workItemId: randomUUID(),
    runId: input.runId,
    scopeId: input.scopeId,
    seatId: input.seatId,
    kind: input.kind,
    reason: input.reason,
    sourceEventId: input.sourceEventId,
    threadId: null,
    subjectRefs: [],
    readAfterSeq: 0,
    expectedOutputContractId: input.kind === "prepare_synthesis" ? "chamber_synthesis.v1" : "seat_contribution.v1",
    priority: input.priority,
    dedupeKey: input.dedupeKey,
    dependsOnWorkItemIds: input.dependsOnWorkItemIds,
    attemptCount: 0,
    maxAttempts: 1,
    status: "queued",
    queuedAt: new Date().toISOString(),
    notBefore: null,
    expiresAt: null
  });
}

async function claimReady(queue: BlackboardWorkQueue): Promise<SeatWorkLease[]> {
  const leases: SeatWorkLease[] = [];
  for (;;) {
    const lease = await queue.claimNext({
      workerId: WORKER_ID,
      now: new Date().toISOString(),
      leaseDurationMs: 120_000
    });
    if (!lease) return leases;
    leases.push(lease);
  }
}

function bundleFromHits(hits: PlanningToolHit[], query: string): EvidenceBundle | undefined {
  const items = hits.slice(0, 3).map((hit) => ({
    id: hit.evidenceId,
    sourceUrl: hit.url,
    retrievedAt: new Date().toISOString(),
    title: hit.title,
    excerpt: hit.excerpt.slice(0, 800),
    sourceKind: "fixture" as const
  })).filter((item) => item.id.length >= 8 && item.excerpt.length > 0 && item.title.length > 0);
  if (items.length === 0) return undefined;
  return { items, query, status: "ok" };
}

function requireSeats(providers: CouncilProvider[]): Map<CouncilSeatId, CouncilProvider> {
  const seats = new Map<CouncilSeatId, CouncilProvider>();
  for (const provider of providers) {
    if (!isSeat(provider.agentId)) continue;
    seats.set(provider.agentId, provider);
  }
  for (const seatId of councilSeatIds) {
    if (!seats.has(seatId)) throw new Error(`Planning session requires the ${seatId} seat.`);
  }
  if (providers.some((provider) => provider.agentId === "voxis")) {
    throw new Error("Voxis is not a planning seat.");
  }
  return seats;
}

function isSeat(value: string | undefined): value is CouncilSeatId {
  return value === "gpt" || value === "claude" || value === "grok";
}

function clip(value: string): string {
  const trimmed = value.replace(/\s+/g, " ").trim();
  return (trimmed || "Unspecified.").slice(0, 2000);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Planning session failed.";
}
