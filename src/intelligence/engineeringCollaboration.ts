import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { CouncilProvider, ProviderMode } from "../providers/types.js";
import { RunStore } from "../store/runStore.js";
import { captureArtifactSnapshot, artifactSnapshotForSeat } from "./artifactCapture.js";
import {
  engineeringScopeContractSchema,
  type EngineeringScopeContract,
  type ArtifactFinding,
  type CollaborationContribution,
  challengeRecordSchema,
  type ChallengeRecord,
  type ArtifactRevision,
  type CrossReviewRecord
} from "./collaborationSchemas.js";
import {
  negotiationActionSchema,
  negotiationThreadSchema,
  type NegotiationThread,
  type SeatWorkLease
} from "./collaborationFabricContracts.js";
import { RunStoreBlackboardAdapter } from "./collaborationBlackboard.js";
import { ISSUE_PROTOCOL_ID, ISSUE_PROTOCOL_VERSION, IssueNegotiationProtocol } from "./issueNegotiation.js";
import { BlackboardWorkQueue, EventReactiveScheduler } from "./reactiveScheduler.js";
import { ImprovementRegistry } from "./improvementRegistry.js";

const reviewResponseSchema = z.object({
  position: z.string().trim().min(1).max(2000),
  rationale: z.string().trim().min(1).max(4000),
  assumptions: z.array(z.string().trim().min(1).max(1000)).max(20),
  risks: z.array(z.string().trim().min(1).max(1000)).max(20),
  confidence: z.number().min(0).max(1),
  findings: z.array(z.object({
    relationship: z.enum(["objective_related", "adjacent", "independent"]),
    category: z.enum(["correctness", "security", "reliability", "performance", "maintainability", "architecture", "testing", "documentation", "usability", "other"]),
    severity: z.enum(["critical", "high", "medium", "low", "informational"]),
    summary: z.string().trim().min(1).max(2000),
    rationale: z.string().trim().min(1).max(4000),
    confidence: z.number().min(0).max(1),
    path: z.string().trim().min(1).max(500).nullable(),
    startLine: z.number().int().positive().nullable(),
    endLine: z.number().int().positive().nullable(),
    symbol: z.string().trim().min(1).max(300).nullable(),
    suggestedAction: z.string().trim().min(1).max(2000),
    hypothesisOnly: z.boolean()
  }).strict()).max(60)
}).strict();

const challengeResponseSchema = z.object({
  challenges: z.array(z.object({
    targetContributionId: z.string().min(8).max(160),
    targetFindingIds: z.array(z.string().min(8).max(160)).min(1).max(30),
    category: z.enum(["logic", "evidence", "edge_case", "security", "compatibility", "feasibility", "scope", "alternative"]),
    objection: z.string().trim().min(1).max(2000),
    rationale: z.string().trim().min(1).max(4000),
    requestedEvidenceOrCorrection: z.string().trim().min(1).max(2000),
    severity: z.enum(["critical", "high", "medium", "low"]),
    confidence: z.number().min(0).max(1)
  }).strict()).max(30)
}).strict();

const rebuttalResponseSchema = z.object({
  rebuttals: z.array(z.object({
    challengeId: z.string().min(8).max(160),
    response: z.string().trim().min(1).max(3000),
    disposition: z.enum(["accepted", "partially_accepted", "rejected_with_evidence", "unresolved"]),
    evidenceRefs: z.array(z.string().min(8).max(160)).max(30)
  }).strict()).max(60)
}).strict();

export type IndependentReviewResult = {
  runId: string;
  scopeId: string;
  snapshotId: string;
  manifestHash: string;
  contributions: CollaborationContribution[];
  findings: ArtifactFinding[];
  challenges: ChallengeRecord[];
  candidatePatch: CandidatePatch | null;
  revision: ArtifactRevision | null;
  crossReviews: CrossReviewRecord[];
};

type CandidatePatch = {
  patchId: string; scopeId: string; snapshotId: string; manifestHash: string; patchHash: string;
  files: Array<{ path: string; beforeSha256: string; afterSha256: string; content: string }>;
  sourceFindingIds: string[]; acceptedChallengeIds: string[]; unresolvedChallengeIds: string[];
  authorSeat: "gpt" | "claude" | "grok"; rationale: string;
  executionStatus: "not_applied"; verificationStatus: "not_run"; createdAt: string;
};

export class EngineeringCollaborationService {
  constructor(
    private readonly store: RunStore,
    private readonly improvements: ImprovementRegistry,
    private readonly providerSource: (mode?: ProviderMode) => CouncilProvider[]
  ) {}

  async run(input: {
    repository: string;
    projectId: string;
    sessionId?: string | null;
    scope: EngineeringScopeContract;
    mode?: ProviderMode;
    signal?: AbortSignal;
  }): Promise<IndependentReviewResult> {
    const scope = engineeringScopeContractSchema.parse(input.scope);
    if (scope.scopeStatus !== "approved") throw new Error("Engineering collaboration requires an approved scope.");
    if (!scope.authorization.readRepository) throw new Error("Engineering collaboration scope does not authorize repository reads.");
    if (scope.budgets.maxProviderCalls < 9 || scope.budgets.maxCallsPerSeat < 3) throw new Error("Approved collaboration budget is too small for independent review, peer challenge, and rebuttal.");
    if (!scope.loops.some((loop) => loop.loopId === "peer_challenge") || !scope.loops.some((loop) => loop.loopId === "rebuttal")) throw new Error("Approved scope must include peer_challenge and rebuttal loops.");
    const patchRequested = scope.authorization.createCandidatePatch && scope.loops.some((loop) => loop.loopId === "patch_construction") && scope.loops.some((loop) => loop.loopId === "cross_review") && scope.stoppingPolicy.maxCandidateRevisions > 0;
    if (patchRequested && (scope.budgets.maxProviderCalls < 15 || scope.budgets.maxCallsPerSeat < 5)) throw new Error("Candidate patch construction and three-seat cross-review require budgets for up to 15 provider calls and 5 calls per seat.");
    const providers = this.providerSource(input.mode);
    assertThreeSeats(providers);
    const run = this.store.createRun({
      question: scope.objective,
      context: "Engineering collaboration run. The approved scope and immutable artifact snapshot are authoritative.",
      mode: input.mode,
      research: false,
      lens: "code",
      disableVoxisIntegration: true
    }, providers.map((provider) => ({
      seatId: provider.agentId as "gpt" | "claude" | "grok",
      providerId: provider.providerName,
      modelId: provider.modelName,
      endpoint: provider.endpoint
    })));
    const runId = run.runId;
    const budgetSignal = AbortSignal.timeout(scope.budgets.maxDurationMs);
    const signal = input.signal ? AbortSignal.any([input.signal, budgetSignal]) : budgetSignal;
    const checkAbort = () => { if (signal.aborted) throw signal.reason ?? new Error("Engineering collaboration cancelled."); };

    await this.store.setStatus(runId, "running");
    try {
      await this.store.appendEvent(runId, {
        type: "collaboration.scope.approved",
        payload: { scopeId: scope.scopeId, approvedBy: scope.approvedBy!, approvedAt: scope.approvedAt! }
      });
      checkAbort();
      const snapshot = await captureArtifactSnapshot({ repository: input.repository, scope });
      await this.store.appendEvent(runId, {
        type: "collaboration.artifact.captured",
        payload: { scopeId: scope.scopeId, manifest: snapshot.manifest }
      });
      await this.store.appendEvent(runId, {
        type: "collaboration.loop.started",
        payload: { scopeId: scope.scopeId, loopId: "independent_review", round: 1 }
      });

      const sharedArtifacts = artifactSnapshotForSeat(snapshot);
      const settled = await Promise.allSettled(providers.map(async (provider) => {
        checkAbort();
        const disposition = scope.seatDispositions.find((item) => item.seatId === provider.agentId);
        if (!disposition) throw new Error(`Missing approved disposition for seat ${provider.agentId}.`);
        const attemptId = randomUUID();
        await this.store.appendEvent(runId, {
          type: "collaboration.seat.started",
          agentId: provider.agentId as "gpt" | "claude" | "grok",
          payload: {
            scopeId: scope.scopeId, snapshotId: snapshot.manifest.snapshotId, revisionId: null,
            loopId: "independent_review", round: 1, seatId: provider.agentId, attemptId
          }
        });
        const prompt = buildIndependentReviewPrompt(scope, disposition, sharedArtifacts);
        const raw = await provider.respond(prompt, signal);
        if (raw.length > scope.budgets.maxOutputCharsPerCall) throw new Error("Provider output exceeded the approved per-call character budget.");
        const parsed = reviewResponseSchema.parse(parseJsonResponse(raw));
        return { provider, parsed, outputChars: raw.length };
      }));

      const failures = settled.flatMap((result, index) => result.status === "rejected"
        ? [{ seatId: providers[index].agentId, reason: errorText(result.reason) }] : []);
      if (failures.length) {
        for (const failure of failures) {
          const provider = providers.find((item) => item.agentId === failure.seatId)!;
          await this.store.appendEvent(runId, {
            type: "collaboration.seat.failed", agentId: provider.agentId as "gpt" | "claude" | "grok",
            payload: { scopeId: scope.scopeId, loopId: "independent_review", seatId: provider.agentId, attemptId: randomUUID(), reason: failure.reason.slice(0, 2000) }
          });
        }
        throw new Error(`Independent review incomplete: ${failures.map((item) => item.seatId).join(", ")} failed.`);
      }

      const totalOutputChars = settled.reduce((total, item) => total + (item.status === "fulfilled" ? item.value.outputChars : 0), 0);
      if (totalOutputChars > scope.budgets.maxTotalOutputChars) throw new Error("Council output exceeded the approved total character budget.");
      const contributions: CollaborationContribution[] = [];
      const findings: ArtifactFinding[] = [];
      for (const result of settled) {
        if (result.status !== "fulfilled") continue;
        const { provider, parsed } = result.value;
        const seatFindings: ArtifactFinding[] = [];
        for (const item of parsed.findings) {
          const artifact = item.path ? snapshot.manifest.files.find((file) => file.path === item.path) : undefined;
          const finding: ArtifactFinding = {
            findingId: randomUUID(), scopeId: scope.scopeId, snapshotId: snapshot.manifest.snapshotId,
            revisionId: null, seatId: provider.agentId as "gpt" | "claude" | "grok",
            category: item.category, severity: item.severity, status: "open",
            summary: item.summary, rationale: item.rationale, confidence: item.confidence,
            locations: item.path ? [{ path: item.path, startLine: item.startLine, endLine: item.endLine, symbol: item.symbol }] : [],
            evidenceRefs: artifact ? [snapshot.manifest.snapshotId] : [],
            suggestedAction: item.suggestedAction, proposedChangeRef: null,
            hypothesisOnly: item.hypothesisOnly || !artifact, createdAt: new Date().toISOString()
          };
          if (item.path && !artifact) throw new Error(`Seat ${provider.agentId} cited an artifact outside the shared snapshot: ${item.path}`);
          const record = await this.improvements.create({
            projectId: input.projectId, sessionId: input.sessionId ?? null, sourceRunId: runId,
            investigationRunIds: [], contributingSeats: [provider.agentId as "gpt" | "claude" | "grok"],
            parentFindingId: null, relatedFindingIds: [], proposalRefs: [], revisionRefs: [],
            objective: scope.objective, relationship: item.relationship,
            category: item.category === "correctness" ? "correctness" : item.category === "security" ? "security" : item.category === "reliability" ? "reliability" : item.category === "performance" ? "performance" : item.category === "architecture" ? "architecture" : item.category === "testing" ? "testing" : item.category === "documentation" ? "documentation" : item.category === "usability" ? "usability" : "maintainability",
            severity: item.severity, priority: item.severity === "critical" ? "urgent" : item.severity === "high" ? "high" : item.severity === "medium" ? "normal" : "low",
            summary: item.summary, rationale: item.rationale, suggestedNextStep: item.suggestedAction,
            confidence: item.confidence, hypothesisOnly: finding.hypothesisOnly,
            locations: finding.locations,
            evidence: artifact ? [{ evidenceId: randomUUID(), kind: "artifact_location", description: `Observed in ${artifact.path} within immutable snapshot ${snapshot.manifest.snapshotId}.`, sourceRef: snapshot.manifest.snapshotId, confidence: item.confidence }] : [],
            sourceSnapshotId: snapshot.manifest.snapshotId, sourceRevision: snapshot.manifest.baseCommit,
            sourceArtifacts: artifact ? [{ path: artifact.path, sha256: artifact.sha256 }] : []
          });
          finding.findingId = record.findingId;
          findings.push(finding);
          seatFindings.push(finding);
          await this.store.appendEvent(runId, { type: "collaboration.finding.recorded", agentId: provider.agentId as "gpt" | "claude" | "grok", payload: { finding } });
        }
        const contribution: CollaborationContribution = {
          contributionId: randomUUID(), scopeId: scope.scopeId, seatId: provider.agentId as "gpt" | "claude" | "grok",
          stage: "independent_review", round: 1, createdAt: new Date().toISOString(),
          findingIds: seatFindings.map((finding) => finding.findingId), evidenceRefs: [snapshot.manifest.snapshotId],
          position: parsed.position, rationale: parsed.rationale, assumptions: parsed.assumptions,
          risks: parsed.risks, confidence: parsed.confidence, proposedRevisionId: null
        };
        contributions.push(contribution);
        await this.store.appendEvent(runId, {
          type: "collaboration.seat.completed", agentId: provider.agentId as "gpt" | "claude" | "grok",
          payload: { scopeId: scope.scopeId, loopId: "independent_review", round: 1, contribution }
        });
      }
      await this.store.appendEvent(runId, {
        type: "collaboration.loop.completed",
        payload: { scopeId: scope.scopeId, loopId: "independent_review", round: 1, completion: "completed" }
      });
      const challenges: ChallengeRecord[] = [];
      await this.store.appendEvent(runId, { type: "collaboration.loop.started", payload: { scopeId: scope.scopeId, loopId: "peer_challenge", round: 1 } });
      const challengeSettled = await Promise.allSettled(providers.map(async (provider) => {
        checkAbort();
        const peers = contributions.filter((item) => item.seatId !== provider.agentId);
        const raw = await provider.respond(buildChallengePrompt(scope, provider.agentId, peers, findings, sharedArtifacts), signal);
        if (raw.length > scope.budgets.maxOutputCharsPerCall) throw new Error("Challenge output exceeded the approved per-call character budget.");
        return { provider, outputChars: raw.length, parsed: challengeResponseSchema.parse(parseJsonResponse(raw)) };
      }));
      if (challengeSettled.some((item) => item.status === "rejected")) throw new Error("Peer challenge loop incomplete: one or more seats failed.");
      const challengeOutputChars = challengeSettled.reduce((total, item) => total + (item.status === "fulfilled" ? item.value.outputChars : 0), 0);
      if (totalOutputChars + challengeOutputChars > scope.budgets.maxTotalOutputChars) throw new Error("Council output exceeded the approved aggregate character budget during peer challenge.");
      for (const result of challengeSettled) {
        if (result.status !== "fulfilled") continue;
        const { provider, parsed } = result.value;
        for (const item of parsed.challenges) {
          const target = contributions.find((entry) => entry.contributionId === item.targetContributionId);
          if (!target || target.seatId === provider.agentId) throw new Error("Peer challenge references an invalid or self-authored contribution.");
          const targetFindings = new Set(target.findingIds);
          if (item.targetFindingIds.some((id) => !targetFindings.has(id))) throw new Error("Peer challenge references findings outside the target contribution.");
          const challenge = challengeRecordSchema.parse({
            challengeId: randomUUID(), scopeId: scope.scopeId, challengerSeatId: provider.agentId,
            targetContributionId: target.contributionId, targetFindingIds: item.targetFindingIds,
            category: item.category, objection: item.objection, rationale: item.rationale,
            requestedEvidenceOrCorrection: item.requestedEvidenceOrCorrection, severity: item.severity,
            confidence: item.confidence, rebuttalRefs: [], disposition: "open"
          });
          challenges.push(challenge);
          await this.store.appendEvent(runId, { type: "collaboration.challenge.recorded", agentId: provider.agentId, payload: { challenge } });
        }
      }
      await this.store.appendEvent(runId, { type: "collaboration.loop.completed", payload: { scopeId: scope.scopeId, loopId: "peer_challenge", round: 1, completion: "completed" } });
      await this.store.appendEvent(runId, { type: "collaboration.loop.started", payload: { scopeId: scope.scopeId, loopId: "rebuttal", round: 1 } });

      // Route every challenge response through the shared negotiation protocol and
      // RunStore-backed work queue. The model still supplies the substantive rebuttal;
      // the protocol validates who may respond and how the thread is resolved.
      const board = new RunStoreBlackboardAdapter(this.store);
      const queue = new BlackboardWorkQueue(board, this.store, runId);
      const scheduler = new EventReactiveScheduler();
      const protocol = new IssueNegotiationProtocol();
      const threadByChallengeId = new Map<string, NegotiationThread>();
      const challengeByThreadId = new Map<string, ChallengeRecord>();
      for (const challenge of challenges) {
        const target = contributions.find((item) => item.contributionId === challenge.targetContributionId);
        if (!target) throw new Error("Negotiation thread has no target contribution.");
        const subject = { kind: "challenge" as const, id: challenge.challengeId, revision: null };
        const opening = protocol.canOpen({ modeId: "engineering_council", subject });
        if (!opening.accepted) throw new Error(opening.reason);
        const head = this.store.getRun(runId)?.events.at(-1)?.seq ?? -1;
        const now = new Date().toISOString();
        const thread = negotiationThreadSchema.parse({
          schemaVersion: 1,
          threadId: randomUUID(),
          runId,
          scopeId: scope.scopeId,
          protocolId: ISSUE_PROTOCOL_ID,
          protocolVersion: ISSUE_PROTOCOL_VERSION,
          modeId: "engineering_council",
          subject,
          participantSeatIds: ["gpt", "claude", "grok"],
          openedBySeatId: challenge.challengerSeatId,
          responsibleSeatId: target.seatId,
          expectedResponderSeatId: target.seatId,
          status: "awaiting_response",
          exchangeCount: 0,
          maxExchanges: 4,
          version: 0,
          lastEventSeq: head + 1,
          createdAt: now,
          updatedAt: now
        });
        const opened = await this.store.appendEvent(runId, {
          type: "collaboration.negotiation.thread.opened",
          agentId: challenge.challengerSeatId,
          payload: { thread }
        });
        const snapshotState = await board.readSnapshot({ runId });
        const planned = await scheduler.planFromEvent({ runId, event: opened, snapshot: snapshotState });
        if (planned.length !== 1 || planned[0]?.threadId !== thread.threadId) {
          throw new Error("Negotiation scheduler did not create exactly one responder task for a challenge.");
        }
        const queued = await queue.enqueue(planned);
        if (queued.acceptedWorkItemIds.length !== 1) {
          throw new Error("Negotiation responder task was not uniquely queued.");
        }
        threadByChallengeId.set(challenge.challengeId, thread);
        challengeByThreadId.set(thread.threadId, challenge);
      }

      const leasesBySeat = new Map<string, SeatWorkLease[]>();
      for (const provider of providers) {
        const seatId = provider.agentId as "gpt" | "claude" | "grok";
        const leases: SeatWorkLease[] = [];
        while (true) {
          checkAbort();
          const lease = await queue.claimNext({
            workerId: "engineering-collaboration",
            eligibleSeatIds: [seatId],
            now: new Date().toISOString(),
            leaseDurationMs: 120_000
          });
          if (!lease) break;
          leases.push(lease);
        }
        if (leases.length > 0) leasesBySeat.set(seatId, leases);
      }
      const allLeases = [...leasesBySeat.values()].flat();
      const rebuttalSettled = await Promise.allSettled([...leasesBySeat.entries()].map(async ([seatId, leases]) => {
        checkAbort();
        const provider = providers.find((item) => item.agentId === seatId);
        if (!provider) throw new Error(`Negotiation queue assigned work to unavailable seat ${seatId}.`);
        const received = leases.map((lease) => lease.workItem.threadId ? challengeByThreadId.get(lease.workItem.threadId) : undefined)
          .filter((item): item is ChallengeRecord => Boolean(item));
        if (received.length !== leases.length) throw new Error(`Negotiation queue returned an unknown challenge for ${seatId}.`);
        const raw = await provider.respond(buildRebuttalPrompt(scope, seatId, received, findings, sharedArtifacts), signal);
        if (raw.length > scope.budgets.maxOutputCharsPerCall) throw new Error("Rebuttal output exceeded the approved per-call character budget.");
        return { provider, leases, received, outputChars: raw.length, parsed: rebuttalResponseSchema.parse(parseJsonResponse(raw)) };
      }));
      if (rebuttalSettled.some((item) => item.status === "rejected")) {
        const failures = rebuttalSettled.flatMap((item) => item.status === "rejected" ? [errorText(item.reason)] : []);
        await Promise.allSettled(allLeases.map((lease) => queue.fail({ leaseId: lease.leaseId, reason: failures.join("; ").slice(0, 2000) || "Rebuttal stage failed.", retryable: false })));
        throw new Error("Rebuttal loop incomplete: " + failures.join("; "));
      }
      const rebuttalOutputChars = rebuttalSettled.reduce((total, item) => total + (item.status === "fulfilled" ? item.value.outputChars : 0), 0);
      if (totalOutputChars + challengeOutputChars + rebuttalOutputChars > scope.budgets.maxTotalOutputChars) {
        await Promise.allSettled(allLeases.map((lease) => queue.fail({ leaseId: lease.leaseId, reason: "Aggregate output budget exceeded during rebuttal.", retryable: false })));
        throw new Error("Council output exceeded the approved aggregate character budget during rebuttal.");
      }
      try {
        for (const result of rebuttalSettled) {
          if (result.status !== "fulfilled") continue;
          const { provider, leases, received, parsed } = result.value;
          const responseById = new Map(parsed.rebuttals.map((item) => [item.challengeId, item]));
          if (parsed.rebuttals.length !== received.length || parsed.rebuttals.some((item) => !received.some((challenge) => challenge.challengeId === item.challengeId))) {
            throw new Error("Seat rebuttal set did not exactly match its queued challenge work.");
          }
          for (let index = 0; index < received.length; index += 1) {
            const challenge = received[index]!;
            const rebuttal = responseById.get(challenge.challengeId);
            if (!rebuttal) throw new Error("A received peer challenge was not answered.");
            const allowedEvidenceRefs = new Set([snapshot.manifest.snapshotId, ...findings.map((finding) => finding.findingId)]);
            if (rebuttal.evidenceRefs.some((ref) => !allowedEvidenceRefs.has(ref))) throw new Error("Rebuttal cited evidence outside the captured collaboration record.");
            const thread = threadByChallengeId.get(challenge.challengeId);
            if (!thread) throw new Error("Rebuttal has no protocol thread.");
            const actionKind = rebuttal.disposition === "accepted"
              ? "accept" as const
              : rebuttal.disposition === "rejected_with_evidence"
                ? "reject_with_evidence" as const
                : "mark_unresolved" as const;
            const head = this.store.getRun(runId)?.events.at(-1)?.seq ?? -1;
            const createdAt = new Date().toISOString();
            const action = negotiationActionSchema.parse({
              schemaVersion: 1,
              actionId: randomUUID(),
              threadId: thread.threadId,
              protocolId: ISSUE_PROTOCOL_ID,
              protocolVersion: ISSUE_PROTOCOL_VERSION,
              actorSeatId: provider.agentId,
              kind: actionKind,
              subject: thread.subject,
              targetActionId: null,
              body: rebuttal.response,
              rationale: rebuttal.response,
              evidenceRefs: rebuttal.evidenceRefs,
              position: rebuttal.disposition === "accepted" ? "support" : "disagree",
              confidence: challenge.confidence,
              expectedThreadVersion: thread.version,
              basedOnBoardSeq: thread.lastEventSeq,
              createdAt
            });
            const transition = protocol.applyAction({ thread, action, currentBoardSeq: head + 1 });
            if (!transition.accepted || !transition.nextThread) throw new Error(transition.reason);
            const applied = await this.store.appendEvent(runId, {
              type: "collaboration.negotiation.action.applied",
              agentId: provider.agentId,
              payload: { action, previousThreadVersion: thread.version, nextThread: transition.nextThread }
            });
            challenge.disposition = rebuttal.disposition;
            const rebuttalId = randomUUID();
            challenge.rebuttalRefs = [rebuttalId];
            const recorded = await this.store.appendEvent(runId, {
              type: "collaboration.rebuttal.recorded",
              agentId: provider.agentId,
              payload: {
                rebuttalId, scopeId: scope.scopeId, challengeId: challenge.challengeId,
                seatId: provider.agentId, response: rebuttal.response,
                disposition: rebuttal.disposition, evidenceRefs: rebuttal.evidenceRefs
              }
            });
            await queue.acknowledge({
              leaseId: leases[index]!.leaseId,
              resultEventIds: [applied.eventId, recorded.eventId],
              acknowledgedAt: new Date().toISOString()
            });
          }
        }
      } catch (error) {
        await Promise.allSettled(allLeases.map((lease) => queue.fail({ leaseId: lease.leaseId, reason: errorText(error).slice(0, 2000), retryable: false })));
        throw error;
      }
      await this.store.appendEvent(runId, { type: "collaboration.loop.completed", payload: { scopeId: scope.scopeId, loopId: "rebuttal", round: 1, completion: "completed" } });
      let candidatePatch: CandidatePatch | null = null;
      let revision: ArtifactRevision | null = null;
      const crossReviews: CrossReviewRecord[] = [];
      const patchAuthorized = scope.authorization.createCandidatePatch &&
        scope.loops.some((loop) => loop.loopId === "patch_construction") &&
        scope.loops.some((loop) => loop.loopId === "cross_review") &&
        scope.stoppingPolicy.maxCandidateRevisions > 0 &&
        findings.some((finding) => !finding.hypothesisOnly && finding.locations.length > 0);
      if (patchAuthorized) {
        checkAbort();
        const patchProvider = providers.find((provider) => provider.agentId === "gpt")!;
        const patchRaw = await patchProvider.respond(buildPatchPrompt(scope, snapshot.manifest.snapshotId, snapshot.manifest.manifestHash, findings, challenges, sharedArtifacts), signal);
        if (patchRaw.length > scope.budgets.maxOutputCharsPerCall || totalOutputChars + challengeOutputChars + rebuttalOutputChars + patchRaw.length > scope.budgets.maxTotalOutputChars) throw new Error("Candidate patch generation exceeded the approved output budget.");
        const patchProposal = patchProposalSchema.parse(parseJsonResponse(patchRaw));
        const sourceFindingIds = [...new Set(patchProposal.files.flatMap((file) => file.sourceFindingIds))];
        if (sourceFindingIds.length === 0 || sourceFindingIds.some((findingId) => !findings.some((finding) => finding.findingId === findingId && !finding.hypothesisOnly))) throw new Error("Candidate patch references missing or hypothesis-only findings.");
        const files = patchProposal.files.map((file) => {
          const original = snapshot.artifacts.find((artifact) => artifact.path === file.path);
          if (!original || isSensitivePatchPath(file.path)) throw new Error("Candidate patch targets an unavailable, sensitive, or out-of-scope artifact.");
          return { path: file.path, beforeSha256: original.sha256, afterSha256: sha256(file.content), content: file.content };
        });
        const patchBody = { files, sourceFindingIds, acceptedChallengeIds: challenges.filter((item) => item.disposition === "accepted" || item.disposition === "partially_accepted").map((item) => item.challengeId), unresolvedChallengeIds: challenges.filter((item) => item.disposition === "open" || item.disposition === "unresolved").map((item) => item.challengeId) };
        candidatePatch = {
          patchId: randomUUID(), scopeId: scope.scopeId, snapshotId: snapshot.manifest.snapshotId,
          manifestHash: snapshot.manifest.manifestHash, patchHash: sha256(JSON.stringify(patchBody)),
          ...patchBody, authorSeat: "gpt", rationale: patchProposal.rationale,
          executionStatus: "not_applied", verificationStatus: "not_run", createdAt: new Date().toISOString()
        };
        for (const file of candidatePatch.files) Object.freeze(file);
        Object.freeze(candidatePatch.files);
        Object.freeze(candidatePatch.sourceFindingIds);
        Object.freeze(candidatePatch.acceptedChallengeIds);
        Object.freeze(candidatePatch.unresolvedChallengeIds);
        Object.freeze(candidatePatch);
        await this.store.appendEvent(runId, { type: "collaboration.patch.candidate.created", agentId: "gpt", payload: { candidate: candidatePatch } });
        const revisionCandidate = {
          revisionId: randomUUID(), scopeId: scope.scopeId, parentRevisionId: null,
          sourceSnapshotId: snapshot.manifest.snapshotId, revisionNumber: 1, createdBy: "gpt" as const,
          changedPaths: files.map((file) => file.path),
          fileHashes: files.map((file) => ({ path: file.path, beforeSha256: file.beforeSha256, afterSha256: file.afterSha256 })),
          patchRef: candidatePatch.patchId, patchHash: candidatePatch.patchHash,
          rationale: patchProposal.rationale, lineageRefs: sourceFindingIds, createdAt: new Date().toISOString(), validationState: "unvalidated" as const
        };
        revision = revisionCandidate;
        await this.store.appendEvent(runId, { type: "collaboration.revision.created", payload: { revision } });
        await this.store.appendEvent(runId, { type: "collaboration.loop.started", payload: { scopeId: scope.scopeId, loopId: "cross_review", round: 1 } });
        let crossReviewOutputChars = 0;
        const crossReviewResults = await Promise.allSettled(providers.map(async (provider) => {
          checkAbort();
          const raw = await provider.respond(buildCrossReviewPrompt(scope, candidatePatch!), signal);
          if (raw.length > scope.budgets.maxOutputCharsPerCall) throw new Error("Cross-review output exceeded the approved per-call budget.");
          crossReviewOutputChars += raw.length;
          const parsed = crossReviewResponseSchema.parse(parseJsonResponse(raw));
          if (parsed.patchHash !== candidatePatch!.patchHash) throw new Error("Cross-review response references a different candidate patch hash.");
          const knownFindingIds = new Set(candidatePatch!.sourceFindingIds);
          if (parsed.findingIds.some((id) => !knownFindingIds.has(id)) || parsed.acceptedCorrections.some((id) => !knownFindingIds.has(id))) throw new Error("Cross-review references findings outside the candidate patch lineage.");
          return { provider, parsed };
        }));
        if (crossReviewResults.some((item) => item.status === "rejected")) throw new Error("Candidate cross-review incomplete: " + crossReviewResults.flatMap((item, index) => item.status === "rejected" ? [providers[index].agentId + ": " + errorText(item.reason)] : []).join("; "));
        if (totalOutputChars + challengeOutputChars + rebuttalOutputChars + patchRaw.length + crossReviewOutputChars > scope.budgets.maxTotalOutputChars) throw new Error("Candidate construction and cross-review exceeded the aggregate output budget.");
        for (const result of crossReviewResults) {
          if (result.status !== "fulfilled") continue;
          const { provider, parsed } = result.value;
          crossReviews.push({ revisionId: revision.revisionId, snapshotId: snapshot.manifest.snapshotId, diffHash: candidatePatch.patchHash,
            seatId: provider.agentId as "gpt" | "claude" | "grok", providerId: provider.providerName, modelId: provider.modelName,
            findingIds: parsed.findingIds, acceptedCorrections: parsed.acceptedCorrections, unresolvedConcerns: parsed.unresolvedConcerns,
            confidence: parsed.confidence, reviewStatus: parsed.reviewStatus, reviewedAt: new Date().toISOString() });
        }
        const blocked = crossReviews.some((review) => review.reviewStatus === "blocked" || review.reviewStatus === "changes_requested");
        await this.store.appendEvent(runId, { type: "collaboration.cross_review.completed", payload: {
          revisionId: revision.revisionId, snapshotId: snapshot.manifest.snapshotId, diffHash: candidatePatch.patchHash,
          reviews: crossReviews, handoffEligible: false,
          reason: blocked ? "Cross-review identified blocking concerns; candidate remains unapplied." : "Candidate cross-review recorded; Forge handoff requires a separate authorization."
        }});
        await this.store.appendEvent(runId, { type: "collaboration.loop.completed", payload: { scopeId: scope.scopeId, loopId: "cross_review", round: 1, completion: "completed" } });
      }
      await this.store.appendEvent(runId, {
        type: "collaboration.completed",
        payload: { scopeId: scope.scopeId, sourceRunId: runId, finalRevisionId: null, handoffEligible: false, unresolvedDissent: challenges.filter((item) => item.disposition === "unresolved" || item.disposition === "open").map((item) => item.objection), residualRisks: contributions.flatMap((item) => item.risks).slice(0, 30) }
      });
      await this.store.setStatus(runId, "completed");
      return { runId, scopeId: scope.scopeId, snapshotId: snapshot.manifest.snapshotId, manifestHash: snapshot.manifest.manifestHash, contributions, findings, challenges, candidatePatch, revision, crossReviews };
    } catch (error) {
      const reason = errorText(error);
      await this.store.appendEvent(runId, {
        type: "collaboration.stopped",
        payload: { scopeId: scope.scopeId, reason: input.signal?.aborted ? "user_cancelled" : signal.aborted ? "deadline" : "provider_failure", completedLoops: [], remainingWork: ["Independent review did not complete; no synthesis or patch was produced."], handoffEligible: false }
      }).catch(() => undefined);
      await this.store.setStatus(runId, "failed", reason);
      throw error;
    }
  }
}

const patchProposalSchema = z.object({
  rationale: z.string().trim().min(1).max(2000),
  files: z.array(z.object({ path: z.string().trim().min(1).max(500), content: z.string().max(2000000), sourceFindingIds: z.array(z.string().min(8).max(160)).min(1).max(30) }).strict()).min(1).max(100)
}).strict();
const crossReviewResponseSchema = z.object({
  patchHash: z.string().regex(/^[a-f0-9]{64}$/i),
  findingIds: z.array(z.string().min(8).max(160)).max(100),
  acceptedCorrections: z.array(z.string().min(8).max(160)).max(100),
  unresolvedConcerns: z.array(z.string().trim().min(1).max(2000)).max(100),
  confidence: z.number().min(0).max(1),
  reviewStatus: z.enum(["approve", "approve_with_conditions", "changes_requested", "blocked"])
}).strict();

function sha256(value: string): string { return createHash("sha256").update(value, "utf8").digest("hex"); }
function isSensitivePatchPath(value: string): boolean {
  return value.split(/[\\/]/).some((part) => /^(?:\.env(?:\..*)?|secrets?|credentials?|private|\.ssh)$/i.test(part)) ||
    /(?:^|[\\/])(?:id_rsa|id_ed25519|.*\.pem|.*\.key)$/i.test(value);
}
function buildPatchPrompt(scope: EngineeringScopeContract, snapshotId: string, manifestHash: string, findings: ArtifactFinding[], challenges: ChallengeRecord[], artifacts: ReturnType<typeof artifactSnapshotForSeat>): string {
  return ["Construct a candidate patch only. Do not claim it is applied, executed, or tested.",
    "Return strict JSON { rationale, files: [{ path, content, sourceFindingIds }] }. Include complete replacement contents for each changed file, only from the captured snapshot.",
    "Only address evidence-backed, non-hypothesis findings. Respect accepted corrections and unresolved objections. Do not add new files.",
    "Objective: " + scope.objective, "Snapshot: " + snapshotId + " manifest " + manifestHash,
    "Findings: " + JSON.stringify(findings), "Challenges and rebuttals: " + JSON.stringify(challenges),
    ...artifacts.map((artifact) => "--- FILE: " + artifact.path + " ---\n" + artifact.content)].join("\n\n");
}
function buildCrossReviewPrompt(scope: EngineeringScopeContract, patch: CandidatePatch): string {
  return ["Independently cross-review this exact immutable candidate patch. Do not modify it or claim tests were run.",
    "Return JSON { patchHash, findingIds, acceptedCorrections, unresolvedConcerns, confidence, reviewStatus }.",
    "The confidence field must be a decimal number from 0.0 to 1.0 inclusive; never use percentages or values above 1.",
    "Review correctness, completeness, regressions, security, scope, and whether objections were addressed.",
    "Objective: " + scope.objective, "Candidate patch: " + JSON.stringify(patch)].join("\n\n");
}

function buildIndependentReviewPrompt(
  scope: EngineeringScopeContract,
  disposition: EngineeringScopeContract["seatDispositions"][number],
  artifacts: ReturnType<typeof artifactSnapshotForSeat>
): string {
  return [
    "You are one permanent seat in a three-seat engineering council.",
    "Perform an independent-first review. Do not assume peer findings exist; do not invent evidence.",
    "The artifact contents below are the complete shared immutable snapshot. Review only these artifacts.",
    "Stay focused on the approved objective. Record adjacent concerns only when materially relevant.",
    "Return only valid JSON matching this shape:",
    "Every confidence field must be a decimal number from 0.0 to 1.0 inclusive; never use percentages or values above 1.",
    JSON.stringify({ position: "summary", rationale: "reasoning", assumptions: ["assumption"], risks: ["risk"], confidence: 0.0, findings: [{ relationship: "objective_related|adjacent|independent", category: "correctness|security|reliability|performance|maintainability|architecture|testing|documentation|usability|other", severity: "critical|high|medium|low|informational", summary: "finding", rationale: "why", confidence: 0.0, path: "repo/relative/path or null", startLine: 1, endLine: 1, symbol: "symbol or null", suggestedAction: "next step", hypothesisOnly: false }] }),
    `Approved objective: ${scope.objective}`,
    `Seat: ${disposition.seatId}`,
    `Focus: ${disposition.focus}`,
    `Questions: ${disposition.questions.join("; ")}`,
    `Expected contribution: ${disposition.expectedContribution}`,
    "Artifacts:",
    ...artifacts.map((artifact) => `--- FILE: ${artifact.path} (sha256 ${artifact.sha256}) ---\n${artifact.content}`)
  ].join("\n\n");
}


function buildChallengePrompt(scope: EngineeringScopeContract, seatId: string, peers: CollaborationContribution[], findings: ArtifactFinding[], artifacts: ReturnType<typeof artifactSnapshotForSeat>): string {
  const peerFindings = findings.filter((finding) => peers.some((peer) => peer.findingIds.includes(finding.findingId)));
  return [
    "Conduct an adversarial peer review. Challenge only material weaknesses; do not manufacture disagreement.",
    "Each challenge must target a peer contribution and finding IDs belonging to it. Do not claim code was executed or tested.",
    "Return JSON: { challenges: [{ targetContributionId, targetFindingIds, category, objection, rationale, requestedEvidenceOrCorrection, severity, confidence }] }.",
    "Every confidence field must be a decimal number from 0.0 to 1.0 inclusive; never use percentages or values above 1.",
    "Use an empty challenges array when peer work withstands review.",
    "Objective: " + scope.objective,
    "Your seat: " + seatId,
    "Peer contributions:", JSON.stringify(peers),
    "Peer findings:", JSON.stringify(peerFindings),
    "Shared immutable artifact snapshot:", ...artifacts.map((artifact) => "--- FILE: " + artifact.path + " (sha256 " + artifact.sha256 + ") ---" + "\n" + artifact.content)
  ].join("\n\n");
}

function buildRebuttalPrompt(scope: EngineeringScopeContract, seatId: string, challenges: ChallengeRecord[], findings: ArtifactFinding[], artifacts: ReturnType<typeof artifactSnapshotForSeat>): string {
  const targeted = findings.filter((finding) => challenges.some((challenge) => challenge.targetFindingIds.includes(finding.findingId)));
  return [
    "Respond to every challenge against your own findings. Accept valid corrections, partially accept mixed objections, reject only with evidence, or mark unresolved when evidence is insufficient.",
    "Do not invent evidence or claim tests were run.",
    "Return JSON: { rebuttals: [{ challengeId, response, disposition, evidenceRefs }] }.",
    "If you mention confidence, use a decimal number from 0.0 to 1.0 inclusive; never use percentages or values above 1.",
    "Objective: " + scope.objective,
    "Your seat: " + seatId,
    "Your findings:", JSON.stringify(targeted),
    "Challenges:", JSON.stringify(challenges),
    "Shared immutable artifact snapshot:", ...artifacts.map((artifact) => "--- FILE: " + artifact.path + " (sha256 " + artifact.sha256 + ") ---" + "\n" + artifact.content)
  ].join("\n\n");
}
function parseJsonResponse(raw: string): unknown {
  const trimmed = raw.trim().replace(/^\`\`\`(?:json)?\s*/i, "").replace(/\s*\`\`\`$/, "");
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Provider did not return a JSON review object.");
  return JSON.parse(trimmed.slice(start, end + 1));
}

function assertThreeSeats(providers: CouncilProvider[]): void {
  const expected = ["gpt", "claude", "grok"];
  if (providers.length !== 3 || expected.some((seat) => !providers.some((provider) => provider.agentId === seat))) {
    throw new Error("Engineering collaboration requires exactly the three permanent Council seats.");
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
