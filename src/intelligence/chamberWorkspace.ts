import { randomUUID } from "node:crypto";
import type { Proposal, ResolutionTraceItem, Synthesis } from "../core/schemas.js";
import type { EvidenceBundle } from "../research/schemas.js";
import { RunStore } from "../store/runStore.js";
import type { NegotiationThread } from "./collaborationFabricContracts.js";
import {
  artifactFindingSchema,
  boardEvidenceSchema,
  challengeRecordSchema,
  collaborationContributionSchema,
  collaborationLoopIdSchema,
  dissentRecordSchema,
  seatPrivateDraftSchema,
  seatPrivateNoteSchema,
  type CollaborationContribution,
  type SeatPrivateDraft
} from "./collaborationSchemas.js";
import { digestForSeat, projectCouncilWorkspace, type CouncilSeatId } from "./seatWorkspace.js";

type CollaborationMode = NegotiationThread["modeId"];
type LoopId = import("zod").z.infer<typeof collaborationLoopIdSchema>;

export function chamberScopeId(runId: string): string {
  const scopeId = `chamber-${runId}`.slice(0, 160);
  if (scopeId.length < 8) throw new Error("Run id is too short for a chamber scope.");
  return scopeId;
}

export function contributionIdFor(runId: string, seatId: CouncilSeatId, stage: LoopId): string {
  return `contrib-${stage}-${seatId}-${runId.slice(0, 8)}`;
}

export async function openChamberWorkspace(
  store: RunStore,
  runId: string,
  question: string,
  modeId: CollaborationMode = "council_chamber"
): Promise<void> {
  if (hasType(store, runId, "collaboration.chamber.opened")) return;
  await store.appendEvent(runId, {
    type: "collaboration.chamber.opened",
    payload: {
      scopeId: chamberScopeId(runId),
      question: clip(question),
      modeId,
      forgeAuthority: "none"
    }
  });
}

export async function recordPrivateDraft(store: RunStore, runId: string, proposal: Proposal): Promise<string> {
  if (!isSeat(proposal.agentId)) throw new Error("Private drafts belong to a council seat.");
  const event = await store.appendEvent(runId, {
    type: "collaboration.seat.private.recorded",
    agentId: proposal.agentId,
    payload: {
      note: seatPrivateNoteSchema.parse({
        noteId: randomUUID(),
        scopeId: chamberScopeId(runId),
        seatId: proposal.agentId,
        kind: "draft_position",
        body: `private-draft:${proposal.agentId}`,
        draft: draftFrom(proposal),
        createdAt: new Date().toISOString()
      })
    }
  });
  return event.eventId;
}

export async function noteWorkspaceRead(store: RunStore, runId: string, seatId: string): Promise<string> {
  if (!isSeat(seatId)) return "";
  const run = store.getRun(runId);
  if (!run) return "";
  const digest = digestForSeat(projectCouncilWorkspace(run), seatId);
  await store.appendEvent(runId, {
    type: "collaboration.seat.private.recorded",
    agentId: seatId,
    payload: {
      note: seatPrivateNoteSchema.parse({
        noteId: randomUUID(),
        scopeId: chamberScopeId(runId),
        seatId,
        kind: "scratch",
        body: clip(`Read shared workspace at cursor ${projectCouncilWorkspace(run).cursor.seq}. ${digest}`),
        draft: null,
        createdAt: new Date().toISOString()
      })
    }
  });
  return digest;
}

export async function releasePrivateDrafts(
  store: RunStore,
  runId: string,
  stage: LoopId = "independent_review"
): Promise<void> {
  const run = store.getRun(runId);
  if (!run) throw new Error(`Unknown run: ${runId}`);
  const latest = new Map<CouncilSeatId, SeatPrivateDraft & { seatId: CouncilSeatId }>();
  for (const event of run.events) {
    if (event.type !== "collaboration.seat.private.recorded") continue;
    const note = seatPrivateNoteSchema.parse(event.payload.note);
    if (note.kind === "draft_position" && note.draft) latest.set(note.seatId, { ...note.draft, seatId: note.seatId });
  }

  for (const draft of latest.values()) {
    const contributionId = contributionIdFor(runId, draft.seatId, stage);
    if (contributionExists(run, contributionId)) continue;
    const findingIds: string[] = [];
    const evidenceRefs: string[] = [];
    for (const [index, claim] of draft.claims.entries()) {
      const findingId = `finding-${draft.seatId}-${index}-${runId.slice(0, 8)}`;
      const refs = claim.evidenceIds.filter((evidenceId) => evidenceId.length >= 8 && evidenceId.length <= 160);
      evidenceRefs.push(...refs);
      await store.appendEvent(runId, {
        type: "collaboration.finding.recorded",
        agentId: draft.seatId,
        payload: {
          finding: artifactFindingSchema.parse({
            findingId,
            scopeId: chamberScopeId(runId),
            snapshotId: null,
            revisionId: null,
            seatId: draft.seatId,
            category: "other",
            severity: "informational",
            status: "open",
            summary: clip(claim.statement),
            rationale: clip(claim.rationale),
            confidence: claim.confidence,
            locations: [],
            evidenceRefs: refs.slice(0, 30),
            suggestedAction: clip(claim.risk),
            proposedChangeRef: null,
            hypothesisOnly: refs.length === 0,
            createdAt: new Date().toISOString()
          })
        }
      });
      findingIds.push(findingId);
    }

    await store.appendEvent(runId, {
      type: "collaboration.seat.completed",
      agentId: draft.seatId,
      payload: {
        scopeId: chamberScopeId(runId),
        loopId: stage,
        round: 0,
        contribution: collaborationContributionSchema.parse({
          contributionId,
          scopeId: chamberScopeId(runId),
          seatId: draft.seatId,
          stage,
          round: 0,
          createdAt: new Date().toISOString(),
          findingIds,
          evidenceRefs: [...new Set(evidenceRefs)].slice(0, 100),
          position: clip(draft.stance),
          rationale: clip(draft.summary),
          assumptions: draft.assumptions.map((item) => clip(item)).slice(0, 30),
          risks: draft.risks.map((item) => clip(item)).slice(0, 30),
          confidence: draft.confidence,
          proposedRevisionId: null
        })
      }
    });
  }
}

export async function publishBundleEvidence(store: RunStore, runId: string, evidence: EvidenceBundle | undefined): Promise<void> {
  if (!evidence) return;
  const seen = evidenceIds(store, runId);
  for (const item of evidence.items) {
    if (item.id.length < 8 || item.id.length > 160 || seen.has(item.id)) continue;
    const parsed = boardEvidenceSchema.safeParse({
      evidenceId: item.id,
      scopeId: chamberScopeId(runId),
      seatId: null,
      sourceKind: item.sourceKind,
      title: clip(item.title),
      excerpt: clip(item.excerpt, 800),
      url: item.sourceUrl.length <= 500 ? item.sourceUrl : null,
      recordedAt: new Date().toISOString()
    });
    if (!parsed.success) continue;
    await store.appendEvent(runId, {
      type: "collaboration.evidence.recorded",
      payload: { item: parsed.data }
    });
    seen.add(item.id);
  }
}

export async function publishToolEvidence(
  store: RunStore,
  runId: string,
  seatId: CouncilSeatId,
  hits: Array<{ evidenceId: string; title: string; excerpt: string; url: string }>
): Promise<string[]> {
  const seen = evidenceIds(store, runId);
  const eventIds: string[] = [];
  for (const hit of hits.slice(0, 3)) {
    if (seen.has(hit.evidenceId)) continue;
    const event = await store.appendEvent(runId, {
      type: "collaboration.evidence.recorded",
      agentId: seatId,
      payload: {
        item: boardEvidenceSchema.parse({
          evidenceId: hit.evidenceId,
          scopeId: chamberScopeId(runId),
          seatId,
          sourceKind: "tool",
          title: clip(hit.title),
          excerpt: clip(hit.excerpt, 800),
          url: hit.url,
          recordedAt: new Date().toISOString()
        })
      }
    });
    seen.add(hit.evidenceId);
    eventIds.push(event.eventId);
  }
  return eventIds;
}

export async function publishCritique(store: RunStore, runId: string, critique: {
  agentId: string;
  targetAgentId: string;
  challengedClaimIds: string[];
  concerns: string[];
  recommendation: string;
  severity: "low" | "medium" | "high";
}): Promise<string> {
  if (!isSeat(critique.agentId) || !isSeat(critique.targetAgentId)) {
    throw new Error("Critique mirror requires council seats.");
  }
  const challengerSeatId = critique.agentId;
  const targetSeatId = critique.targetAgentId;
  const run = store.getRun(runId);
  if (!run) throw new Error(`Unknown run: ${runId}`);
  const contribution = contributionFor(run, targetSeatId);
  if (!contribution) throw new Error(`No shared contribution is published for ${targetSeatId}.`);
  const target = run.proposals.find((proposal) => proposal.agentId === targetSeatId);
  const claim = target?.claims.find((item) => critique.challengedClaimIds.includes(item.id)) ?? target?.claims[0];
  const confidence = claim?.confidence ?? target?.confidence;
  if (confidence === undefined) throw new Error("Critique mirror requires the challenged proposal's confidence.");
  const event = await store.appendEvent(runId, {
    type: "collaboration.challenge.recorded",
    agentId: challengerSeatId,
    payload: {
      challenge: challengeRecordSchema.parse({
        challengeId: randomUUID(),
        scopeId: chamberScopeId(runId),
        challengerSeatId,
        targetContributionId: contribution.contributionId,
        targetFindingIds: contribution.findingIds.slice(0, 30),
        category: "logic",
        objection: clip(critique.concerns[0] ?? critique.recommendation),
        rationale: clip(`Proposer confidence on the challenged claim is ${confidence}. ${critique.concerns.join(" ")}`),
        requestedEvidenceOrCorrection: clip(critique.recommendation),
        severity: critique.severity,
        confidence,
        rebuttalRefs: [],
        disposition: "open"
      })
    }
  });
  return event.eventId;
}

export async function closeChamberWorkspace(store: RunStore, runId: string, synthesis: Synthesis): Promise<void> {
  if (hasType(store, runId, "collaboration.chamber.closed")) return;
  const scopeId = chamberScopeId(runId);
  const dissentIds: string[] = [];
  const seen = new Set(existingDissent(store, runId));
  const rows: Array<{ seatId: CouncilSeatId | null; subjectId: string; statement: string }> = [];
  for (const claim of synthesis.resolutionTrace.filter((item) => item.disposition === "rejected")) {
    rows.push({
      seatId: isSeat(claim.sourceAgents[0]) ? claim.sourceAgents[0] : null,
      subjectId: subjectIdFor(claim.claimRef, runId),
      statement: claim.statement
    });
  }
  for (const line of synthesis.disagreements) {
    rows.push({ seatId: null, subjectId: scopeId, statement: line });
  }
  for (const row of rows) {
    const statement = clip(row.statement);
    if (seen.has(statement)) continue;
    const dissentId = randomUUID();
    await store.appendEvent(runId, {
      type: "collaboration.dissent.recorded",
      ...(row.seatId ? { agentId: row.seatId } : {}),
      payload: {
        dissent: dissentRecordSchema.parse({
          dissentId,
          scopeId,
          seatId: row.seatId,
          subjectId: row.subjectId,
          statement
        })
      }
    });
    seen.add(statement);
    dissentIds.push(dissentId);
  }

  const counts = { supported: 0, contradicted: 0, unsupported: 0, unchecked: 0 };
  for (const item of synthesis.resolutionTrace) counts[item.evidenceStatus] += 1;
  await store.appendEvent(runId, {
    type: "collaboration.chamber.closed",
    payload: {
      scopeId,
      confidenceBand: synthesis.confidenceBand,
      claimScore: claimScore(synthesis.resolutionTrace),
      consensus: clip(synthesis.deliberation.consensusSummary),
      evidence: `supported ${counts.supported}, contradicted ${counts.contradicted}, unsupported ${counts.unsupported}, unchecked ${counts.unchecked}`,
      dissentIds
    }
  });
}

function draftFrom(proposal: Proposal): SeatPrivateDraft {
  return seatPrivateDraftSchema.parse({
    stance: clip(proposal.stance),
    summary: clip(proposal.summary),
    claims: proposal.claims.slice(0, 5).map((claim) => ({
      statement: clip(claim.statement),
      rationale: clip(claim.rationale),
      confidence: claim.confidence,
      risk: clip(claim.risk),
      evidenceIds: claim.evidenceIds.slice(0, 3)
    })),
    assumptions: proposal.assumptions.slice(0, 4).map((item) => clip(item)),
    risks: proposal.risks.slice(0, 4).map((item) => clip(item)),
    confidence: proposal.confidence
  });
}

function contributionFor(run: NonNullable<ReturnType<RunStore["getRun"]>>, seatId: CouncilSeatId): CollaborationContribution | undefined {
  for (const event of run.events) {
    if (event.type !== "collaboration.seat.completed") continue;
    const contribution = collaborationContributionSchema.parse(event.payload.contribution);
    if (contribution.seatId === seatId) return contribution;
  }
  return undefined;
}

function contributionExists(run: NonNullable<ReturnType<RunStore["getRun"]>>, contributionId: string): boolean {
  return run.events.some((event) => {
    if (event.type !== "collaboration.seat.completed") return false;
    const contribution = event.payload.contribution as { contributionId?: string };
    return contribution?.contributionId === contributionId;
  });
}

function evidenceIds(store: RunStore, runId: string): Set<string> {
  const ids = new Set<string>();
  for (const event of store.getRun(runId)?.events ?? []) {
    if (event.type !== "collaboration.evidence.recorded") continue;
    const evidenceId = (event.payload.item as { evidenceId?: string } | undefined)?.evidenceId;
    if (evidenceId) ids.add(evidenceId);
  }
  return ids;
}

function existingDissent(store: RunStore, runId: string): string[] {
  const lines: string[] = [];
  for (const event of store.getRun(runId)?.events ?? []) {
    if (event.type !== "collaboration.dissent.recorded") continue;
    const statement = (event.payload.dissent as { statement?: string } | undefined)?.statement;
    if (statement) lines.push(statement);
  }
  return lines;
}

function hasType(store: RunStore, runId: string, type: string): boolean {
  return (store.getRun(runId)?.events ?? []).some((event) => event.type === type);
}

function subjectIdFor(claimRef: string, runId: string): string {
  const trimmed = claimRef.trim();
  if (trimmed.length >= 8) return trimmed.slice(0, 160);
  return `trace-${trimmed}-${runId.slice(0, 8)}`.slice(0, 160);
}

function claimScore(trace: ResolutionTraceItem[]): number {
  if (trace.length === 0) return 0;
  const mean = trace.reduce((sum, item) => sum + item.score, 0) / trace.length;
  return Math.max(0, Math.min(1, Math.round(mean * 100) / 100));
}

function clip(value: string, max = 2000): string {
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (!trimmed) return "Unspecified.";
  return trimmed.slice(0, max);
}

function isSeat(value: string | undefined): value is CouncilSeatId {
  return value === "gpt" || value === "claude" || value === "grok";
}
