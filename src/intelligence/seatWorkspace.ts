import { proposalSchema, type CouncilEvent, type Proposal, type ResolutionTraceItem, type RunRecord, type Synthesis } from "../core/schemas.js";
import { councilSeatIds } from "../providers/seatBindings.js";
import type { EvidenceBundle, EvidenceStatus } from "../research/schemas.js";
import type { NegotiationThread, SeatWorkItem } from "./collaborationFabricContracts.js";
import {
  artifactFindingSchema,
  boardEvidenceSchema,
  challengeRecordSchema,
  collaborationContributionSchema,
  dissentRecordSchema,
  seatPrivateNoteSchema,
  type CollaborationContribution,
  type SeatPrivateNote
} from "./collaborationSchemas.js";

export type CouncilSeatId = (typeof councilSeatIds)[number];

export type WorkspaceContribution = {
  contributionId: string;
  seatId: CouncilSeatId;
  stage: string;
  position: string;
  rationale: string;
  assumptions: string[];
  risks: string[];
  confidence: number;
  findingIds: string[];
  evidenceRefs: string[];
};

export type WorkspaceFinding = {
  findingId: string;
  seatId: CouncilSeatId | null;
  summary: string;
  rationale: string;
  risk: string;
  confidence: number | null;
  evidenceRefs: string[];
  disposition: "accepted" | "monitor" | "rejected" | "open";
  score: number | null;
  evidenceStatus: EvidenceStatus | null;
};

export type WorkspaceChallenge = {
  challengeId: string;
  challengerSeatId: CouncilSeatId;
  targetContributionId: string;
  objection: string;
  rationale: string;
  requestedRevision: string;
  severity: "critical" | "high" | "medium" | "low";
  disposition: string;
  confidence: number | null;
};

export type WorkspaceEvidence = {
  evidenceId: string;
  seatId: CouncilSeatId | null;
  sourceKind: "wikipedia" | "reddit" | "scholar" | "hackernews" | "fixture" | "tool";
  title: string;
  excerpt: string;
  url: string | null;
};

export type WorkspaceDissent = {
  dissentId: string;
  seatId: CouncilSeatId | null;
  subjectId: string;
  statement: string;
};

export type WorkspaceConfidence = {
  confidenceBand: Synthesis["confidenceBand"];
  claimScore: number;
  consensus: string;
  evidence: string;
};

export type WorkspaceHistoryEntry = {
  seq: number;
  type: string;
  agentId?: string;
  private: boolean;
};

export type CouncilWorkspace = {
  schemaVersion: 1;
  runId: string;
  scopeId: string | null;
  cursor: { runId: string; seq: number };
  source: "chamber" | "collaboration" | "mixed" | "empty";
  contributions: WorkspaceContribution[];
  findings: WorkspaceFinding[];
  challenges: WorkspaceChallenge[];
  evidence: WorkspaceEvidence[];
  dissent: WorkspaceDissent[];
  resolutionTrace: ResolutionTraceItem[];
  confidence: WorkspaceConfidence | null;
  negotiationThreads: NegotiationThread[];
  queuedWorkItems: SeatWorkItem[];
  completedWorkItemIds: string[];
  history: WorkspaceHistoryEntry[];
};

export type SeatWorkspaceView = {
  seatId: CouncilSeatId;
  privateNotes: SeatPrivateNote[];
  shared: CouncilWorkspace;
};

export type BoardFold = {
  scopeId: string | null;
  threads: Map<string, NegotiationThread>;
  workItems: Map<string, SeatWorkItem>;
  contributionRefs: Set<string>;
  findingRefs: Set<string>;
  revisionRefs: Set<string>;
  contributions: Map<string, WorkspaceContribution>;
  findings: Map<string, WorkspaceFinding>;
  challenges: Map<string, WorkspaceChallenge>;
  evidence: Map<string, WorkspaceEvidence>;
  dissent: Map<string, WorkspaceDissent>;
  privateNotes: SeatPrivateNote[];
  completedWorkItemIds: string[];
};

export function foldBoard(events: CouncilEvent[]): BoardFold {
  const state: BoardFold = {
    scopeId: null,
    threads: new Map(),
    workItems: new Map(),
    contributionRefs: new Set(),
    findingRefs: new Set(),
    revisionRefs: new Set(),
    contributions: new Map(),
    findings: new Map(),
    challenges: new Map(),
    evidence: new Map(),
    dissent: new Map(),
    privateNotes: [],
    completedWorkItemIds: []
  };

  for (const event of events) rememberScope(state, event.payload);
  for (const event of events) applyFoldEvent(state, event);
  return state;
}

export function projectCouncilWorkspace(run: RunRecord): CouncilWorkspace {
  const folded = foldBoard(run.events);
  const synthesis = synthesisFrom(run);
  const trace = synthesis?.resolutionTrace ?? [];
  const contributions = [...folded.contributions.values()];
  if (contributions.length === 0) {
    for (const proposal of run.proposals) {
      const projected = contributionFromProposal(proposal);
      if (projected) contributions.push(projected);
    }
  }

  const challenges = [...folded.challenges.values()];
  if (challenges.length === 0) {
    for (const critique of run.critiques) {
      if (!isSeat(critique.agentId) || !isSeat(critique.targetAgentId)) continue;
      challenges.push({
        challengeId: `critique-${critique.agentId}-${critique.targetAgentId}`,
        challengerSeatId: critique.agentId,
        targetContributionId: `proposal-${critique.targetAgentId}`,
        objection: critique.concerns[0] ?? critique.recommendation,
        rationale: critique.concerns.join(" "),
        requestedRevision: critique.recommendation,
        severity: critique.severity,
        disposition: "open",
        confidence: null
      });
    }
  }

  const evidence = [...folded.evidence.values()];
  for (const item of run.evidence?.items ?? []) {
    if (evidence.some((existing) => existing.evidenceId === item.id)) continue;
    evidence.push({
      evidenceId: item.id,
      seatId: null,
      sourceKind: item.sourceKind,
      title: item.title,
      excerpt: item.excerpt,
      url: item.sourceUrl
    });
  }

  const dissent = dissentFor(run.runId, folded, synthesis, trace);
  const head = run.events.at(-1)?.seq ?? -1;
  const hasCollaboration = run.events.some((event) => event.type.startsWith("collaboration."));
  const hasChamber = run.proposals.length > 0 || run.critiques.length > 0 || Boolean(synthesis);
  const source = hasCollaboration && hasChamber
    ? "mixed"
    : hasCollaboration
      ? "collaboration"
      : hasChamber
        ? "chamber"
        : "empty";

  return {
    schemaVersion: 1,
    runId: run.runId,
    scopeId: folded.scopeId,
    cursor: { runId: run.runId, seq: Math.max(0, head) },
    source,
    contributions,
    findings: [...folded.findings.values()],
    challenges,
    evidence,
    dissent,
    resolutionTrace: trace,
    confidence: synthesis ? confidenceFrom(synthesis, trace) : null,
    negotiationThreads: [...folded.threads.values()].sort((left, right) => left.createdAt.localeCompare(right.createdAt)),
    queuedWorkItems: [...folded.workItems.values()].sort((left, right) => left.queuedAt.localeCompare(right.queuedAt)),
    completedWorkItemIds: folded.completedWorkItemIds,
    history: run.events.map((event) => ({
      seq: event.seq,
      type: event.type,
      ...(event.agentId ? { agentId: event.agentId } : {}),
      private: event.type === "collaboration.seat.private.recorded"
    }))
  };
}

export function seatWorkspaceView(run: RunRecord, seatId: CouncilSeatId, shared = projectCouncilWorkspace(run)): SeatWorkspaceView {
  const notes = foldBoard(run.events).privateNotes.filter((note) => note.seatId === seatId);
  return { seatId, privateNotes: notes, shared };
}

export function digestForSeat(workspace: CouncilWorkspace, seatId: CouncilSeatId): string {
  const lines = [
    `Shared workspace cursor ${workspace.cursor.seq}. Forge authority is not granted here.`,
    ...workspace.contributions
      .filter((item) => item.seatId !== seatId)
      .map((item) => `${item.seatId} ${item.stage}: ${item.position}`),
    ...workspace.evidence.map((item) => `Evidence ${item.evidenceId} (${item.sourceKind}): ${item.title}`),
    ...workspace.challenges.map((item) => `${item.challengerSeatId} objects: ${item.objection}`),
    ...workspace.dissent.map((item) => `Dissent stands: ${item.statement}`)
  ];
  return lines.join("\n").slice(0, 1200);
}

export function proposalFromShared(workspace: CouncilWorkspace, seatId: CouncilSeatId, model: string): Proposal | null {
  const contribution = workspace.contributions.find((item) => item.seatId === seatId);
  if (!contribution) return null;
  const findings = contribution.findingIds
    .map((findingId) => workspace.findings.find((finding) => finding.findingId === findingId))
    .filter((finding): finding is WorkspaceFinding => Boolean(finding));
  if (findings.length < 2) return null;
  const knownEvidence = new Set(workspace.evidence.map((item) => item.evidenceId));
  return proposalSchema.parse({
    agentId: seatId,
    model,
    stance: contribution.position,
    summary: contribution.rationale,
    claims: findings.slice(0, 5).map((finding) => ({
      id: finding.findingId,
      statement: finding.summary,
      rationale: finding.rationale,
      confidence: finding.confidence ?? contribution.confidence,
      risk: finding.risk,
      evidenceIds: finding.evidenceRefs.filter((evidenceId) => knownEvidence.has(evidenceId)).slice(0, 3)
    })),
    assumptions: contribution.assumptions.length > 0 ? contribution.assumptions.slice(0, 4) : ["Stated on the shared workspace."],
    risks: contribution.risks.length > 0 ? contribution.risks.slice(0, 4) : ["Shared workspace risk is still unresolved."],
    confidence: contribution.confidence
  });
}

export function bundleFromWorkspace(workspace: CouncilWorkspace, query: string): EvidenceBundle | undefined {
  const items = workspace.evidence.slice(0, 9).map((item) => ({
    id: item.evidenceId,
    sourceUrl: item.url ?? "https://example.test/blackboard-evidence",
    retrievedAt: new Date().toISOString(),
    title: item.title,
    excerpt: item.excerpt.slice(0, 800),
    sourceKind: item.sourceKind === "tool" ? "fixture" as const : item.sourceKind
  })).filter((item) => item.id.length > 0 && item.excerpt.length > 0 && item.title.length > 0);
  if (items.length === 0) return undefined;
  return { items, query, status: "ok" };
}

function applyFoldEvent(state: BoardFold, event: CouncilEvent): void {
  const payload = event.payload;
  switch (event.type) {
    case "collaboration.seat.completed": {
      const parsed = collaborationContributionSchema.safeParse(payload.contribution);
      if (!parsed.success) throw new Error("Blackboard contribution payload is invalid.");
      const contribution = toContribution(parsed.data);
      state.contributions.set(contribution.contributionId, contribution);
      state.contributionRefs.add(contribution.contributionId);
      contribution.findingIds.forEach((findingId) => state.findingRefs.add(findingId));
      if (parsed.data.proposedRevisionId) state.revisionRefs.add(parsed.data.proposedRevisionId);
      break;
    }
    case "collaboration.finding.recorded": {
      const parsed = artifactFindingSchema.safeParse(payload.finding);
      if (!parsed.success) throw new Error("Blackboard finding payload is invalid.");
      const finding = parsed.data;
      state.findings.set(finding.findingId, {
        findingId: finding.findingId,
        seatId: finding.seatId,
        summary: finding.summary,
        rationale: finding.rationale,
        risk: finding.suggestedAction,
        confidence: finding.confidence,
        evidenceRefs: finding.evidenceRefs,
        disposition: finding.status === "accepted" || finding.status === "rejected" ? finding.status : "open",
        score: null,
        evidenceStatus: null
      });
      state.findingRefs.add(finding.findingId);
      break;
    }
    case "collaboration.revision.created": {
      const revision = payload.revision as { revisionId?: string };
      if (typeof revision?.revisionId === "string") state.revisionRefs.add(revision.revisionId);
      break;
    }
    case "collaboration.challenge.recorded": {
      const parsed = challengeRecordSchema.safeParse(payload.challenge);
      if (!parsed.success) throw new Error("Blackboard challenge payload is invalid.");
      const challenge = parsed.data;
      state.challenges.set(challenge.challengeId, {
        challengeId: challenge.challengeId,
        challengerSeatId: challenge.challengerSeatId,
        targetContributionId: challenge.targetContributionId,
        objection: challenge.objection,
        rationale: challenge.rationale,
        requestedRevision: challenge.requestedEvidenceOrCorrection,
        severity: challenge.severity,
        disposition: challenge.disposition,
        confidence: challenge.confidence
      });
      break;
    }
    case "collaboration.evidence.recorded": {
      const parsed = boardEvidenceSchema.safeParse(payload.item);
      if (!parsed.success) throw new Error("Blackboard evidence payload is invalid.");
      const item = parsed.data;
      state.evidence.set(item.evidenceId, {
        evidenceId: item.evidenceId,
        seatId: item.seatId,
        sourceKind: item.sourceKind,
        title: item.title,
        excerpt: item.excerpt,
        url: item.url
      });
      break;
    }
    case "collaboration.dissent.recorded": {
      const parsed = dissentRecordSchema.safeParse(payload.dissent);
      if (!parsed.success) throw new Error("Blackboard dissent payload is invalid.");
      state.dissent.set(parsed.data.dissentId, parsed.data);
      break;
    }
    case "collaboration.seat.private.recorded": {
      const parsed = seatPrivateNoteSchema.safeParse(payload.note);
      if (!parsed.success) throw new Error("Blackboard private note payload is invalid.");
      state.privateNotes.push(parsed.data);
      break;
    }
    case "collaboration.negotiation.thread.opened": {
      const thread = payload.thread as NegotiationThread;
      if (state.threads.has(thread.threadId)) throw new Error(`Duplicate Blackboard thread open: ${thread.threadId}.`);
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
      rememberCompleted(state, payload.workItemId);
      state.workItems.delete(String(payload.workItemId));
      break;
    case "collaboration.work.failed":
      state.workItems.delete(String(payload.workItemId));
      break;
    default:
      break;
  }
}

function rememberScope(state: BoardFold, payload: Record<string, unknown>): void {
  const scopeId = readScopeId(payload);
  if (!scopeId) return;
  if (state.scopeId && state.scopeId !== scopeId) {
    throw new Error(`Run contains multiple collaboration scopes: ${state.scopeId} and ${scopeId}.`);
  }
  state.scopeId = scopeId;
}

function readScopeId(payload: Record<string, unknown>): string | null {
  const direct = payload.scopeId;
  if (typeof direct === "string" && direct.length > 0) return direct;
  for (const key of ["scope", "thread", "nextThread", "item", "finding", "contribution", "revision", "note", "dissent"]) {
    const nested = payload[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      const value = (nested as Record<string, unknown>).scopeId;
      if (typeof value === "string" && value.length > 0) return value;
    }
  }
  return null;
}

function rememberCompleted(state: BoardFold, workItemId: unknown): void {
  if (typeof workItemId !== "string" || state.completedWorkItemIds.includes(workItemId)) return;
  state.completedWorkItemIds.push(workItemId);
}

function toContribution(contribution: CollaborationContribution): WorkspaceContribution {
  return {
    contributionId: contribution.contributionId,
    seatId: contribution.seatId,
    stage: contribution.stage,
    position: contribution.position,
    rationale: contribution.rationale,
    assumptions: contribution.assumptions,
    risks: contribution.risks,
    confidence: contribution.confidence,
    findingIds: contribution.findingIds,
    evidenceRefs: contribution.evidenceRefs
  };
}

function contributionFromProposal(proposal: Proposal): WorkspaceContribution | null {
  if (!isSeat(proposal.agentId)) return null;
  return {
    contributionId: `proposal-${proposal.agentId}`,
    seatId: proposal.agentId,
    stage: "independent_review",
    position: proposal.stance,
    rationale: proposal.summary,
    assumptions: proposal.assumptions,
    risks: proposal.risks,
    confidence: proposal.confidence,
    findingIds: proposal.claims.map((claim) => claim.id),
    evidenceRefs: proposal.claims.flatMap((claim) => claim.evidenceIds)
  };
}

function synthesisFrom(run: RunRecord): Synthesis | undefined {
  if (run.synthesis) return run.synthesis;
  const event = [...run.events].reverse().find((item) => item.type === "synthesis.completed");
  const synthesis = event?.payload.synthesis;
  if (!synthesis || typeof synthesis !== "object") return undefined;
  return synthesis as Synthesis;
}

function confidenceFrom(synthesis: Synthesis, trace: ResolutionTraceItem[]): WorkspaceConfidence {
  const claimScore = trace.length === 0
    ? 0
    : round(trace.reduce((sum, item) => sum + item.score, 0) / trace.length);
  const counts = { supported: 0, contradicted: 0, unsupported: 0, unchecked: 0 };
  for (const item of trace) counts[item.evidenceStatus] += 1;
  return {
    confidenceBand: synthesis.confidenceBand,
    claimScore,
    consensus: synthesis.deliberation.consensusSummary,
    evidence: `supported ${counts.supported}, contradicted ${counts.contradicted}, unsupported ${counts.unsupported}, unchecked ${counts.unchecked}`
  };
}

function dissentFor(
  runId: string,
  folded: BoardFold,
  synthesis: Synthesis | undefined,
  trace: ResolutionTraceItem[]
): WorkspaceDissent[] {
  const rows = [...folded.dissent.values()];
  const seen = new Set(rows.map((row) => row.statement));
  const push = (statement: string, subjectId: string, seatId: CouncilSeatId | null) => {
    const text = statement.trim();
    if (!text || seen.has(text)) return;
    seen.add(text);
    rows.push({
      dissentId: `projected-${rows.length}-${runId.slice(0, 8)}`,
      seatId,
      subjectId,
      statement: text
    });
  };
  for (const item of trace.filter((claim) => claim.disposition === "rejected")) {
    push(item.statement, subjectIdFor(item.claimRef, runId), seatOrNull(item.sourceAgents[0]));
  }
  for (const line of synthesis?.disagreements ?? []) push(line, `dissent-${runId.slice(0, 8)}`, null);
  return rows;
}

function subjectIdFor(claimRef: string, runId: string): string {
  if (claimRef.length >= 8) return claimRef.slice(0, 160);
  return `trace-${claimRef}-${runId.slice(0, 8)}`.slice(0, 160);
}

function seatOrNull(value: string | undefined): CouncilSeatId | null {
  return isSeat(value) ? value : null;
}

function isSeat(value: string | undefined): value is CouncilSeatId {
  return value === "gpt" || value === "claude" || value === "grok";
}

function round(value: number): number {
  return Math.max(0, Math.min(1, Math.round(value * 100) / 100));
}
