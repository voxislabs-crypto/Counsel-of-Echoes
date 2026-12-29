import { randomUUID } from "node:crypto";
import type { CouncilEvent, RunStatus } from "../core/schemas.js";
import type { ConversationCompleter } from "../providers/conversationComplete.js";
import type { ProviderMode } from "../providers/types.js";
import {
  decideCompetence,
  failedClosedCompetence,
  readCompetencePolicy,
  type CompetenceDecision,
  type CompetenceInput,
  type CompetencePolicy
} from "./competence.js";
import { coalesceTurns, prepareContext, toContextTurns, type ContextTurn } from "./context.js";
import {
  assembleDeliberationInput,
  chamberOpenedCopy,
  classifyDeliberation,
  lookupClarifyCopy,
  needsQuestionCopy,
  offerSuffix,
  type DeliberationRunView,
  type DeliberationSignal
} from "./deliberation.js";
import {
  blackboardNeedsObjectiveCopy,
  blackboardObjective,
  blackboardOfferSuffix,
  blackboardSummary
} from "./orchestration.js";
import { extractRecommendation } from "./recommendation.js";
import {
  readRouterMode,
  type RouterMode,
  type RouterPatterns
} from "./router.js";
import { ForgeBridgeError, type EngineeringRecord, type EngineeringRequest, type ForgeBridge } from "../forge/bridge.js";
import { decideEngineering, type EngineeringDecision } from "../forge/orchestration.js";
import { projectRoutePlan } from "../intelligence/taskUnderstanding.js";
import type { ContextPlan, ContextSource } from "../intelligence/contracts.js";
import { buildContextPacket, renderContextPacket, type ContextMaterial } from "../intelligence/contextOrchestrator.js";
import { buildEngineeringHandoff, type EngineeringHandoffPacket } from "../intelligence/engineeringHandoff.js";
import { priorArtifactMaterialsForConversation } from "../intelligence/contextAdapters.js";
import type { PlanningResult } from "../intelligence/planningOrchestrator.js";
import type { EvidenceBundle } from "../research/schemas.js";
import { buildSourceQuery } from "../research/searchText.js";
import { gather, renderEvidenceData } from "../research/service.js";
import type {
  ConversationEventType,
  ConversationMessage,
  ConversationRecord,
  ConversationSummary,
  EngineeringRef
} from "./schemas.js";
import { ConversationStore } from "./store.js";

export const CONVERSATION_SYSTEM = [
  "You are Council of Echoes in conversation.",
  "You speak as the council, not as one seat and not as another product.",
  "Discuss ideas, critique systems, explain tradeoffs, and answer follow-up questions.",
  "Use the recent messages as the current thread. A folded summary, when present, is background.",
  "Do not claim the multi-seat chamber has deliberated unless a chamber verdict is included in the thread.",
  "Do not claim the seats coordinated on the blackboard unless a blackboard summary is included in the thread.",
  "A blackboard summary is not a chamber verdict and it is not Forge.",
  "Do not claim Forge ran unless an engineering result is included in the thread.",
  "A Forge result is external evidence. It does not decide the council.",
  "Do not execute changes or modify a repository.",
  "A recommendation is not permission to implement it.",
  "When a structured recommendation would help, append one fenced block in exactly this shape:",
  "```recommendation",
  "{\"objective\":\"...\",\"rationale\":\"...\",\"scope\":\"...\",\"risks\":[\"...\"]}",
  "```",
  "Risks must be plain strings. Omit the block during ordinary conversation."
].join("\n");

export class ConversationNotFound extends Error {
  constructor() {
    super("Conversation not found");
  }
}

export class ConversationPersistError extends Error {
  constructor(message = "Could not save the conversation.") {
    super(message);
  }
}

export type TurnStatus = "completed" | "failed" | "deliberating" | "offered";

export type TurnResult = {
  conversation: ConversationRecord;
  turn: {
    status: TurnStatus;
    messageId: string;
  };
};

export type DeliberationStarter = {
  startRun(input: unknown): Promise<{ runId: string }>;
};

export type RunLookup = {
  readRun(runId: string): Promise<DeliberationRunView | undefined>;
};

export type RunEventSource = {
  subscribe(listener: (event: CouncilEvent) => void): () => void;
};

type ServiceOptions = {
  now?: () => string;
  createId?: () => string;
  competence?: (input: CompetenceInput) => CompetenceDecision;
  patterns?: RouterPatterns;
  routerMode?: RouterMode;
  competencePolicy?: CompetencePolicy;
  recentLimit?: number;
  forge?: ForgeBridge | null;
  gather?: (input: { query: string; mode: ProviderMode }) => Promise<EvidenceBundle>;
  orchestrate?: { plan(input: { objective: string }): Promise<PlanningResult> } | null;
};

type StartedRun = { runId: string };

export class ConversationService {
  private readonly tails = new Map<string, Promise<void>>();
  private background: Promise<void> = Promise.resolve();
  private readonly pendingLinks = new Set<string>();
  private readonly now: () => string;
  private readonly createId: () => string;
  private readonly competence: (input: CompetenceInput) => CompetenceDecision;
  private readonly patterns: RouterPatterns | undefined;
  private readonly routerMode: RouterMode;
  private readonly competencePolicy: CompetencePolicy;
  private readonly recentLimit: number;
  private readonly forge: ForgeBridge | null;
  private readonly gather: (input: { query: string; mode: ProviderMode }) => Promise<EvidenceBundle>;
  private readonly orchestrate: { plan(input: { objective: string }): Promise<PlanningResult> } | null;

  constructor(
    private readonly store: ConversationStore,
    private readonly council: DeliberationStarter,
    private readonly completer: ConversationCompleter,
    private readonly runs: RunLookup,
    options: ServiceOptions = {}
  ) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.createId = options.createId ?? randomUUID;
    this.patterns = options.patterns;
    this.competence = options.competence ?? ((input) => decideCompetence(input, this.patterns));
    this.routerMode = options.routerMode ?? readRouterMode(process.env.COE_CONVERSATION_ROUTER);
    this.competencePolicy = options.competencePolicy ?? readCompetencePolicy(process.env.COE_COMPETENCE);
    this.recentLimit = options.recentLimit ?? 8;
    this.forge = options.forge ?? null;
    this.gather = options.gather ?? ((input) => gather({ query: input.query, mode: input.mode }));
    this.orchestrate = options.orchestrate ?? null;
  }

  async create(input?: { metadata?: Record<string, string> }): Promise<ConversationRecord> {
    return this.store.create(input?.metadata ?? {});
  }

  async list(): Promise<ConversationSummary[]> {
    const initial = this.store.list();
    for (const summary of initial) {
      if (summary.running > 0) await this.get(summary.conversationId);
    }
    return this.store.list();
  }

  async get(conversationId: string): Promise<ConversationRecord | undefined> {
    if (!this.store.get(conversationId)) return undefined;
    await this.enqueue(conversationId, async () => {
      await this.reconcile(conversationId);
    });
    return this.store.get(conversationId);
  }

  async postMessage(conversationId: string, text: string, mode?: ProviderMode, onToken?: (token: string) => void): Promise<TurnResult> {
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > 4000) {
      throw new Error("Message must be between 1 and 4000 characters.");
    }

    return this.enqueue(conversationId, () => this.reply(conversationId, trimmed, mode, onToken));
  }

  watchRuns(source: RunEventSource): () => void {
    return source.subscribe((event) => {
      if (event.type !== "run.completed" && event.type !== "run.failed") return;
      const message = typeof event.payload?.message === "string" ? event.payload.message : undefined;
      this.track(this.incorporateWhenLinked(event.runId, { type: event.type, message }));
    });
  }

  async whenIdle(): Promise<void> {
    await this.background;
    await Promise.all([...this.tails.values()]);
  }

  private async reply(conversationId: string, text: string, mode?: ProviderMode, onToken?: (token: string) => void): Promise<TurnResult> {
    const existing = this.store.get(conversationId);
    if (!existing) throw new ConversationNotFound();

    let record = existing;
    if (record.title === "New conversation") record.title = titleFrom(text);
    const user = this.appendMessage(record, {
      role: "user",
      kind: "chat",
      content: text
    });
    this.pushEvent(record, "message.accepted", { role: "user", messageId: user.messageId, chars: text.length });
    record = await this.save(record);

    const engineering = decideEngineering(text);
    if (engineering.action === "invoke" || engineering.action === "needs_objective") {
      this.recordIntelligencePlan(record, failedClosedCompetence(), engineering);
      return this.startEngineering(record, engineering);
    }

    let decision: CompetenceDecision;
    try {
      decision = this.competence({
        text,
        pendingQuestion: record.pendingDeliberation?.question ?? null,
        pendingResearch: record.pendingDeliberation?.research === true,
        pendingKind: record.pendingDeliberation?.kind === "blackboard" ? "blackboard" : "chamber",
        history: record.messages.map((message) => ({ role: message.role, content: message.content })),
        mode: this.routerMode,
        policy: this.competencePolicy
      });
    } catch (error) {
      console.error("conversation routing failed", error);
      decision = failedClosedCompetence();
    }

    this.recordIntelligencePlan(record, decision, engineering);

    this.pushEvent(record, "route.decided", {
      action: decision.action,
      outcome: decision.outcome,
      reason: decision.reason,
      research: decision.research,
      clarifyTarget: decision.clarifyTarget
    });
    const blackboardOffer = decision.outcome === "offer" && decision.lane === "blackboard";
    if (decision.outcome === "offer" && decision.question) {
      record.pendingDeliberation = {
        question: decision.question,
        reason: decision.reason,
        offeredAt: this.now(),
        research: blackboardOffer ? false : decision.research,
        kind: blackboardOffer ? "blackboard" : "chamber"
      };
      this.pushEvent(record, blackboardOffer ? "blackboard.offered" : "deliberation.offered", {
        reason: decision.reason,
        questionChars: decision.question.length
      });
    } else {
      record.pendingDeliberation = null;
    }

    if (decision.outcome === "clarify") {
      const assistant = this.appendMessage(record, {
        role: "assistant",
        kind: "chat",
        content: decision.clarifyTarget === "lookup"
          ? lookupClarifyCopy()
          : decision.clarifyTarget === "blackboard"
            ? blackboardNeedsObjectiveCopy()
            : needsQuestionCopy(),
        route: { action: "needs_question", reason: decision.reason }
      });
      record = await this.save(record);
      return { conversation: record, turn: { status: "completed", messageId: assistant.messageId } };
    }

    if (decision.outcome === "deliberate") {
      return this.startDeliberation(record, decision.question ?? "", decision.reason, decision.research, mode);
    }

    if (decision.outcome === "orchestrate") {
      return this.startOrchestration(record, decision.question ?? "", decision.reason);
    }

    const evidence = decision.outcome === "research"
      ? await this.gatherResearch(record, decision.question ?? "")
      : undefined;
    const route = {
      action: decision.outcome === "offer"
        ? "offer" as const
        : decision.outcome === "research"
          ? "research" as const
          : "converse" as const,
      reason: decision.reason
    };
    const offered = route.action === "offer";
    const started = Date.now();
    this.pushEvent(record, "provider.started", {
      providerName: this.completer.providerName,
      modelName: this.completer.modelName,
      mode: this.completer.mode
    });

    try {
      const prose = await this.complete(record, this.recentLimit, evidence, onToken);
      if (!prose.trim()) throw new Error("malformed empty response");
      const extracted = extractRecommendation(prose);
      const suffix = offered
        ? blackboardOffer ? blackboardOfferSuffix(decision.reason) : offerSuffix(decision.reason)
        : "";
      const assistant = this.appendMessage(record, {
        role: "assistant",
        kind: offered ? "offer" : "chat",
        content: boundContent(`${extracted.prose}${suffix}`),
        ...(extracted.recommendation ? { recommendation: extracted.recommendation } : {}),
        route: blackboardOffer ? { action: "orchestrate" as const, reason: decision.reason } : route
      });
      this.pushEvent(record, "message.accepted", { role: "assistant", messageId: assistant.messageId, chars: assistant.content.length });
      this.pushEvent(record, "provider.completed", {
        providerName: this.completer.providerName,
        modelName: this.completer.modelName,
        durationMs: Date.now() - started,
        chars: assistant.content.length,
        recommendation: extracted.recommendation ? "recorded" : extracted.malformed ? "malformed" : "absent"
      });
      record = await this.save(record);
      return {
        conversation: record,
        turn: {
          status: offered ? "offered" : "completed",
          messageId: assistant.messageId
        }
      };
    } catch (error) {
      if (error instanceof ConversationPersistError) throw error;
      const content = offered
        ? boundContent(`${providerFailureCopy(error)}${blackboardOffer ? blackboardOfferSuffix(decision.reason) : offerSuffix(decision.reason)}`)
        : providerFailureCopy(error);
      const assistant = this.appendMessage(record, {
        role: "assistant",
        kind: "error",
        content,
        route: blackboardOffer ? { action: "orchestrate", reason: decision.reason } : route
      });
      this.pushEvent(record, "provider.failed", {
        providerName: this.completer.providerName,
        modelName: this.completer.modelName,
        durationMs: Date.now() - started,
        message: error instanceof Error ? error.message.slice(0, 300) : "provider failed"
      });
      record = await this.save(record);
      return { conversation: record, turn: { status: "failed", messageId: assistant.messageId } };
    }
  }

  private async startOrchestration(
    record: ConversationRecord,
    question: string,
    reason: string
  ): Promise<TurnResult> {
    const prepared = prepareContext(record, this.recentLimit);
    const objective = blackboardObjective(question, prepared.summary);
    this.pushEvent(record, "context.assembled", {
      sources: [{
        kind: "conversation",
        reference: "blackboard-excerpt",
        purpose: "Focused question and folded summary excerpt for the blackboard. The full transcript was not copied.",
        required: true,
        trust: "system_context",
        retrievedAt: this.now()
      }],
      totalChars: objective.length,
      maxContextChars: 4000
    });
    if (!this.orchestrate) {
      const assistant = this.appendMessage(record, {
        role: "assistant",
        kind: "error",
        content: "The blackboard runtime is not connected in this process. The conversation is still open. Nothing was started.",
        route: { action: "orchestrate", reason }
      });
      this.pushEvent(record, "blackboard.failed", { message: "Blackboard runtime is unavailable." });
      record = await this.save(record);
      return { conversation: record, turn: { status: "failed", messageId: assistant.messageId } };
    }

    this.pushEvent(record, "blackboard.started", { objectiveChars: objective.length, reason });
    try {
      const result = await this.orchestrate.plan({ objective });
      if (result.forgeInvoked !== false || result.forgeAuthority !== "none") {
        throw new Error("The planning session reported Forge authority. The blackboard path does not allow that.");
      }
      const summary = blackboardSummary(result);
      const assistant = this.appendMessage(record, {
        role: "assistant",
        kind: "orchestration",
        content: summary,
        deliberation: { runId: result.runId, status: "completed", question: question.slice(0, 4000) },
        route: { action: "orchestrate", reason }
      });
      record.orchestrations.push({
        runId: result.runId,
        objective,
        status: "completed",
        startedAt: this.now(),
        completedAt: this.now(),
        summary: summary.slice(0, 4000)
      });
      this.pushEvent(record, "blackboard.completed", {
        runId: result.runId,
        messageId: assistant.messageId,
        forgeInvoked: false
      });
      this.pushEvent(record, "message.accepted", {
        role: "assistant",
        messageId: assistant.messageId,
        chars: assistant.content.length
      });
      record = await this.save(record);
      return { conversation: record, turn: { status: "completed", messageId: assistant.messageId } };
    } catch (error) {
      if (error instanceof ConversationPersistError) throw error;
      const detail = error instanceof Error ? error.message.replace(/\s+/g, " ").trim().slice(0, 400) : "unknown failure";
      const runId = runIdOf(error);
      const assistant = this.appendMessage(record, {
        role: "assistant",
        kind: "error",
        content: `The blackboard session failed: ${detail} The conversation is still open. Forge was not invoked.`,
        ...(runId ? { deliberation: { runId, status: "failed" as const, question: question.slice(0, 4000) } } : {}),
        route: { action: "orchestrate" as const, reason }
      });
      if (runId) {
        record.orchestrations.push({
          runId,
          objective,
          status: "failed",
          startedAt: this.now(),
          completedAt: this.now(),
          error: detail.slice(0, 500)
        });
      }
      this.pushEvent(record, "blackboard.failed", {
        ...(runId ? { runId } : {}),
        message: detail.slice(0, 300)
      });
      record = await this.save(record);
      return { conversation: record, turn: { status: "failed", messageId: assistant.messageId } };
    }
  }

  private async startDeliberation(
    record: ConversationRecord,
    question: string,
    reason: string,
    research: boolean,
    mode?: ProviderMode
  ): Promise<TurnResult> {
    const prepared = prepareContext(record, this.recentLimit);
    const priorArtifacts = priorArtifactMaterialsForConversation(record, this.now());
    let started: StartedRun;
    try {
      const request = assembleDeliberationInput({
        question,
        summary: prepared.summary,
        recent: toContextTurns(prepared.recent),
        priorArtifacts,
        mode,
        research
      });
      const includedPriorArtifacts = priorArtifacts.filter((material) => request.context.includes(material.reference ?? ""));
      this.pushEvent(record, "context.assembled", {
        sources: [{
          kind: "conversation",
          reference: "deliberation-context",
          purpose: "Bounded folded summary and recent role-tagged turns passed to the three-seat chamber.",
          required: true,
          trust: "system_context",
          retrievedAt: this.now()
        }, ...includedPriorArtifacts.map((source) => ({
          kind: source.kind,
          reference: source.reference,
          purpose: source.purpose,
          required: source.required,
          trust: source.trust,
          retrievedAt: source.retrievedAt
        }))],
        priorArtifactCount: includedPriorArtifacts.length,
        totalChars: request.context.length,
        maxContextChars: 10000
      });
      started = await this.council.startRun(request);
    } catch (error) {
      const detail = error instanceof Error ? error.message.replace(/\s+/g, " ").trim().slice(0, 400) : "unknown failure";
      const assistant = this.appendMessage(record, {
        role: "assistant",
        kind: "error",
        content: `The chamber did not start: ${detail} The conversation is still open.`,
        route: { action: "deliberate", reason }
      });
      this.pushEvent(record, "deliberation.failed", { message: detail });
      record = await this.save(record);
      return { conversation: record, turn: { status: "failed", messageId: assistant.messageId } };
    }

    this.pendingLinks.add(started.runId);
    try {
      const assistant = this.appendMessage(record, {
        role: "assistant",
        kind: "deliberation",
        content: chamberOpenedCopy(question, started.runId),
        deliberation: { runId: started.runId, status: "running", question },
        route: { action: "deliberate", reason }
      });
      record.deliberations.push({
        runId: started.runId,
        question,
        status: "running",
        startedAt: this.now()
      });
      this.pushEvent(record, "deliberation.started", {
        runId: started.runId,
        questionChars: question.length,
        reason
      });
      this.pushEvent(record, "message.accepted", { role: "assistant", messageId: assistant.messageId, chars: assistant.content.length });
      record = await this.save(record);
      return { conversation: record, turn: { status: "deliberating", messageId: assistant.messageId } };
    } finally {
      this.pendingLinks.delete(started.runId);
    }
  }

  private async gatherResearch(record: ConversationRecord, question: string): Promise<EvidenceBundle | undefined> {
    const query = buildSourceQuery(question);
    const started = Date.now();
    try {
      const bundle = await this.gather({ query, mode: this.completer.mode });
      const sourceKinds: Array<EvidenceBundle["items"][number]["sourceKind"]> = [];
      for (const item of bundle.items) {
        if (!sourceKinds.includes(item.sourceKind)) sourceKinds.push(item.sourceKind);
      }
      this.pushEvent(record, "research.gathered", {
        status: bundle.status,
        itemCount: bundle.items.length,
        sourceKinds,
        queryChars: query.length,
        durationMs: Date.now() - started
      });
      return bundle;
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.pushEvent(record, "research.unavailable", { message: text.slice(0, 300) });
      return undefined;
    }
  }

  private async complete(record: ConversationRecord, limit: number, bundle?: EvidenceBundle, onToken?: (token: string) => void): Promise<string> {
    const turns = this.modelTurns(record, limit);
    const materials: ContextMaterial[] = [];
    if (record.summary.trim()) {
      materials.push({
        kind: "conversation",
        reference: `summary-through:${record.summaryThroughSeq ?? "none"}`,
        purpose: "Folded background from earlier turns in this conversation.",
        required: true,
        trust: "system_context",
        retrievedAt: this.now(),
        content: record.summary
      });
    }
    if (bundle) {
      const retrievedAt = bundle.items.map((item) => item.retrievedAt).sort().at(-1) ?? null;
      materials.push({
        kind: "research",
        reference: "conversation-research-bundle",
        purpose: "External evidence gathered for the current factual lookup.",
        required: true,
        trust: "external_unverified",
        retrievedAt,
        content: renderEvidenceData(bundle)
      });
    }
    const packet = buildContextPacket({ materials, maxContextChars: 12000 });
    const sources: ContextSource[] = [
      ...(turns.length > 0 ? [{
        kind: "conversation" as const,
        reference: "recent-turns",
        purpose: "Recent conversation turns passed separately as role-tagged model messages.",
        required: true,
        trust: "system_context" as const,
        retrievedAt: this.now()
      }] : []),
      ...packet.plan.sources
    ];
    this.pushEvent(record, "context.assembled", {
      sources,
      recentMessageCount: turns.length,
      exclusions: packet.plan.exclusions,
      totalChars: packet.totalChars,
      maxContextChars: packet.maxContextChars
    });
    const system = `${CONVERSATION_SYSTEM}\n\n${renderContextPacket(packet)}`;
    try {
      const input = { system, messages: turns };
      if (onToken && this.completer.stream) return await this.completer.stream(input, onToken);
      const content = await this.completer.complete(input);
      if (onToken && content) onToken(content);
      return content;
    } catch (error) {
      if (!isContextOverflow(error) || limit <= 4) throw error;
      const retryTurns = this.modelTurns(record, 4);
      const input = { system, messages: retryTurns };
      if (onToken && this.completer.stream) return await this.completer.stream(input, onToken);
      const content = await this.completer.complete(input);
      if (onToken && content) onToken(content);
      return content;
    }
  }

  private modelTurns(record: ConversationRecord, limit: number): ContextTurn[] {
    const prepared = prepareContext(record, limit);
    if (prepared.folded.length > 0) {
      record.summary = prepared.summary;
      record.summaryThroughSeq = prepared.summaryThroughSeq;
      this.pushEvent(record, "context.folded", {
        foldedCount: prepared.folded.length,
        summaryChars: prepared.summary.length
      });
    }
    if (prepared.trimmed > 0) {
      this.pushEvent(record, "context.trimmed", { count: prepared.trimmed });
    }
    return coalesceTurns(toContextTurns(prepared.recent));
  }

  private async reconcile(conversationId: string): Promise<void> {
    const current = this.store.get(conversationId);
    if (!current) return;
    const runIds = current.deliberations
      .filter((item) => item.status === "running" && !item.incorporatedAt)
      .map((item) => item.runId);

    for (const runId of runIds) {
      const latest = this.store.get(conversationId);
      const link = latest?.deliberations.find((item) => item.runId === runId);
      if (!link || link.incorporatedAt) continue;
      const run = await this.runs.readRun(runId);
      if (!run || (run.status !== "completed" && run.status !== "failed")) continue;
      await this.writeOutcome(conversationId, runId, run);
    }
  }

  private async incorporateWhenLinked(runId: string, signal: DeliberationSignal): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const conversationId = this.store.conversationIdForRun(runId);
      if (conversationId) {
        await this.enqueue(conversationId, () => this.incorporateRun(conversationId, runId, signal));
        return;
      }
      if (!this.pendingLinks.has(runId)) return;
      await delay(50);
    }
  }

  private async incorporateRun(
    conversationId: string,
    runId: string,
    signal: DeliberationSignal
  ): Promise<void> {
    const current = this.store.get(conversationId);
    const link = current?.deliberations.find((item) => item.runId === runId);
    if (!link || link.incorporatedAt) return;
    const run = await this.runs.readRun(runId);
    await this.writeOutcome(conversationId, runId, run, signal);
  }

  private async writeOutcome(
    conversationId: string,
    runId: string,
    run: DeliberationRunView | undefined,
    signal?: DeliberationSignal
  ): Promise<void> {
    const current = this.store.get(conversationId);
    if (!current) return;
    const link = current.deliberations.find((item) => item.runId === runId);
    if (!link || link.incorporatedAt) return;

    const outcome = classifyDeliberation(run, signal);
    if (outcome.status === "pending") return;

    const record = current;
    const status: RunStatus = outcome.status === "completed" ? "completed" : "failed";
    for (const item of record.deliberations) {
      if (item.runId !== runId) continue;
      item.status = status === "completed" ? "completed" : "failed";
      item.completedAt = this.now();
      item.incorporatedAt = item.completedAt;
      if (outcome.status === "failed") item.error = outcome.error.slice(0, 500);
    }

    for (const message of record.messages) {
      if (message.deliberation?.runId === runId) {
        message.deliberation = { ...message.deliberation, status: status === "completed" ? "completed" : "failed" };
      }
    }

    const assistant = this.appendMessage(record, {
      role: "assistant",
      kind: "interpretation",
      content: boundContent(outcome.content),
      deliberation: { runId, status: status === "completed" ? "completed" : "failed", question: link.question }
    });
    this.pushEvent(record, outcome.event, {
      runId,
      messageId: assistant.messageId,
      ...(outcome.status === "failed" ? { message: outcome.error.slice(0, 300) } : {})
    });
    await this.save(record);
  }

  private appendMessage(
    record: ConversationRecord,
    message: Omit<ConversationMessage, "messageId" | "seq" | "createdAt">
  ): ConversationMessage {
    const stored: ConversationMessage = {
      ...message,
      messageId: this.createId(),
      seq: record.messages.length,
      createdAt: this.now(),
      content: boundContent(message.content)
    };
    record.messages.push(stored);
    record.updatedAt = stored.createdAt;
    return stored;
  }

  private pushEvent(
    record: ConversationRecord,
    type: ConversationEventType,
    payload: Record<string, unknown>
  ): void {
    record.events.push({
      eventId: this.createId(),
      seq: record.events.length,
      ts: this.now(),
      type,
      payload
    });
    record.updatedAt = this.now();
  }

  private recordIntelligencePlan(
    record: ConversationRecord,
    competence: CompetenceDecision,
    engineering: EngineeringDecision
  ): void {
    const context: ContextPlan = {
      sources: [{
        kind: "conversation",
        reference: record.conversationId,
        purpose: "Current conversation thread available to this routing decision.",
        required: true,
        trust: "system_context",
        retrievedAt: this.now()
      }],
      exclusions: [
        "No repository files or external research were loaded by this routing step."
      ],
      maxContextChars: 12000
    };
    const plan = projectRoutePlan(competence, engineering, context);
    this.pushEvent(record, "intelligence.planned", {
      intent: plan.intent,
      context: plan.context,
      competenceOutcome: plan.competenceOutcome,
      engineeringAction: plan.engineeringAction,
      seatProfileId: plan.seatProfileId,
      mayConvene: plan.mayConvene,
      mayResearch: plan.mayResearch,
      mayInvokeForge: plan.mayInvokeForge
    });
  }

  private async save(record: ConversationRecord): Promise<ConversationRecord> {
    try {
      return await this.store.commit(record);
    } catch (error) {
      console.error("conversation persistence failed", error);
      throw new ConversationPersistError("Could not save the conversation.");
    }
  }

  private enqueue<T>(conversationId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(conversationId) ?? Promise.resolve();
    const run = previous.then(work, work);
    this.tails.set(conversationId, run.then(() => undefined, () => undefined));
    return run;
  }

  private async startEngineering(
    record: ConversationRecord,
    decision: Extract<EngineeringDecision, { action: "invoke" | "needs_objective" }>
  ): Promise<TurnResult> {
    const handoff = decision.action === "invoke"
      ? buildEngineeringHandoff(decision, {
        repository: this.forge?.defaultRepository ?? null,
        implementationArmed: this.forge?.implementArmed === true
      })
      : null;
    if (handoff) this.pushEvent(record, "engineering.handoff.prepared", { ...handoff });

    const refusal = this.engineeringRefusal(decision);
    if (refusal) {
      const assistant = this.appendMessage(record, {
        role: "assistant",
        kind: "engineering",
        content: refusal.content,
        route: { action: "engineering", reason: refusal.reason },
        engineering: {
          taskId: this.createId(),
          taskType: refusal.taskType,
          status: "refused",
          reason: refusal.reason
        }
      });
      record.engineering.push({
        taskId: assistant.engineering?.taskId ?? this.createId(),
        taskType: refusal.taskType,
        objective: refusal.objective,
        reason: refusal.reason,
        status: "refused",
        startedAt: this.now(),
        completedAt: this.now(),
        error: refusal.error
      });
      this.pushEvent(record, "engineering.refused", { reason: refusal.reason });
      record = await this.save(record);
      return { conversation: record, turn: { status: "completed", messageId: assistant.messageId } };
    }

    const invoke = decision as Extract<EngineeringDecision, { action: "invoke" }>;
    if (!handoff) throw new Error("An explicit engineering handoff was not prepared.");
    const request = this.engineeringRequest(record, invoke, handoff);
    try {
      this.forge?.assertAccepted(request);
    } catch (error) {
      const message = error instanceof ForgeBridgeError ? error.message : "Forge rejected the request.";
      const assistant = this.appendMessage(record, {
        role: "assistant",
        kind: "engineering",
        content: `${message} Nothing was started.`,
        route: { action: "engineering", reason: invoke.reason },
        engineering: {
          taskId: this.createId(),
          taskType: invoke.taskType,
          status: "refused",
          reason: invoke.reason
        }
      });
      record.engineering.push({
        taskId: assistant.engineering?.taskId ?? assistant.messageId,
        taskType: invoke.taskType,
        objective: invoke.objective,
        reason: invoke.reason,
        status: "refused",
        startedAt: this.now(),
        completedAt: this.now(),
        error: message.slice(0, 500)
      });
      this.pushEvent(record, "engineering.refused", { reason: message.slice(0, 300) });
      record = await this.save(record);
      return { conversation: record, turn: { status: "completed", messageId: assistant.messageId } };
    }

    const taskId = this.createId();
    const link: EngineeringRef = {
      taskId,
      taskType: invoke.taskType,
      objective: invoke.objective,
      reason: invoke.reason,
      status: "running",
      startedAt: this.now()
    };
    record.engineering.push(link);
    const assistant = this.appendMessage(record, {
      role: "assistant",
      kind: "engineering",
      content: "Forge is running this as external engineering work. The result comes back as evidence. The council has not adopted it.",
      route: { action: "engineering", reason: invoke.reason },
      engineering: {
        taskId,
        taskType: invoke.taskType,
        status: "running",
        reason: invoke.reason
      }
    });
    this.pushEvent(record, "engineering.requested", {
      taskId,
      taskType: invoke.taskType,
      reason: invoke.reason
    });
    record = await this.save(record);
    this.track(this.runEngineering(record.conversationId, taskId, request));
    return { conversation: record, turn: { status: "completed", messageId: assistant.messageId } };
  }

  private engineeringRefusal(
    decision: Extract<EngineeringDecision, { action: "invoke" | "needs_objective" }>
  ): { content: string; reason: string; taskType: EngineeringRef["taskType"]; objective: string; error: string } | null {
    if (decision.action === "needs_objective") {
      return {
        content: "Name the engineering work Forge should do. Nothing was started.",
        reason: decision.reason,
        taskType: "audit",
        objective: "Forge request",
        error: decision.reason
      };
    }
    if (!this.forge) {
      return {
        content: "Forge was requested and was not started. This process has no authorized Forge workspace.",
        reason: decision.reason,
        taskType: decision.taskType,
        objective: decision.objective,
        error: "Forge bridge is not armed."
      };
    }
    if (!this.forge.defaultRepository) {
      return {
        content: "Forge was requested and was not started. No default repository is authorized.",
        reason: decision.reason,
        taskType: decision.taskType,
        objective: decision.objective,
        error: "No default repository is authorized."
      };
    }
    const mutating = decision.taskType === "implement" || decision.taskType === "prototype" || decision.taskType === "debug";
    if (mutating && !this.forge.implementArmed) {
      return {
        content: "Forge was not asked to modify a repository. Implementation stays disarmed until this process is explicitly armed.",
        reason: decision.reason,
        taskType: decision.taskType,
        objective: decision.objective,
        error: "Implementation is not armed."
      };
    }
    if (decision.taskType === "test") {
      return {
        content: "Forge runs its own verification inside an authorized implementation. This request does not start a shell.",
        reason: decision.reason,
        taskType: decision.taskType,
        objective: decision.objective,
        error: "Shell test execution is not available."
      };
    }
    return null;
  }

  private engineeringRequest(
    record: ConversationRecord,
    decision: Extract<EngineeringDecision, { action: "invoke" }>,
    handoff: EngineeringHandoffPacket
  ): EngineeringRequest {
    const mutating = decision.taskType === "implement" || decision.taskType === "prototype" || decision.taskType === "debug";
    return {
      objective: decision.objective,
      taskType: decision.taskType,
      repository: handoff.repository ?? "",
      reason: decision.reason,
      conversationId: record.conversationId,
      requestingRole: "conversation",
      authorizedActions: [...handoff.requestedActions],
      executionBackend: handoff.executionBackend
    };
  }

  private async runEngineering(
    conversationId: string,
    taskId: string,
    request: EngineeringRequest
  ): Promise<void> {
    let result: EngineeringRecord;
    try {
      if (!this.forge) throw new ForgeBridgeError("bridge", "Forge bridge is not armed.");
      result = await this.forge.submit(request);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Forge failed.";
      result = {
        schema_version: 1,
        task_id: taskId,
        forge_task_id: null,
        conversation_id: conversationId,
        requesting_role: "conversation",
        reason: request.reason,
        objective: request.objective,
        task_type: request.taskType,
        repository: request.repository,
        constraints: request.constraints ?? [],
        authorized_actions: request.authorizedActions ?? ["read"],
        execution_mode: "investigation",
        execution_backend: "local",
        status: "failed",
        forge_outcome: null,
        verification_status: null,
        failure: message.slice(0, 500),
        packet_id: null,
        source_run_id: null,
        artifacts: [],
        evidence_excerpt: "",
        promotion_performed: false,
        started_at: this.now(),
        completed_at: this.now()
      };
    }
    await this.enqueue(conversationId, async () => {
      await this.writeEngineering(conversationId, taskId, result);
    });
  }

  private async writeEngineering(
    conversationId: string,
    taskId: string,
    result: EngineeringRecord
  ): Promise<void> {
    const record = this.store.get(conversationId);
    if (!record) return;
    const link = record.engineering.find((item) => item.taskId === taskId);
    if (!link || link.status !== "running") return;
    const status = result.status === "completed" ? "completed" : result.status;
    link.status = status;
    link.completedAt = this.now();
    if (result.forge_task_id) link.forgeTaskId = result.forge_task_id;
    if (result.failure) link.error = result.failure.slice(0, 500);
    for (const message of record.messages) {
      if (message.engineering?.taskId === taskId) {
        message.engineering = { ...message.engineering, status };
      }
    }
    const evidence = result.status === "completed"
      ? [
        "External engineering evidence. The council has not adopted this result.",
        `Forge task ${result.forge_task_id ?? result.task_id}. Outcome ${result.forge_outcome ?? "unrecorded"}.`,
        result.verification_status ? `Verification ${result.verification_status}.` : "",
        result.evidence_excerpt
      ].filter(Boolean).join("\n")
      : `Forge did not finish this work. ${result.failure ?? "The task failed."} The conversation is still open.`;
    this.appendMessage(record, {
      role: "assistant",
      kind: "engineering",
      content: evidence,
      route: { action: "engineering", reason: result.reason },
      engineering: {
        taskId,
        taskType: result.task_type,
        status,
        reason: result.reason
      }
    });
    this.pushEvent(record, result.status === "completed" ? "engineering.completed" : "engineering.failed", {
      taskId,
      forgeTaskId: result.forge_task_id,
      status: result.status
    });
    await this.save(record);
  }

  private track(work: Promise<void>): void {
    this.background = this.background.then(() => work, () => work).then(() => undefined, () => undefined);
  }
}

function systemPrompt(summary: string): string {
  if (!summary.trim()) return CONVERSATION_SYSTEM;
  return `${CONVERSATION_SYSTEM}\n\nEarlier turns, folded:\n${summary}`;
}

function promptWithEvidence(system: string, bundle?: EvidenceBundle): string {
  if (!bundle) return system;
  return `${system}\n\n${renderEvidenceData(bundle)}`;
}

function titleFrom(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= 80) return collapsed;
  return `${collapsed.slice(0, 79)}…`;
}

function runIdOf(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("runId" in error)) return undefined;
  const runId = (error as { runId?: unknown }).runId;
  return typeof runId === "string" && runId.length > 0 ? runId : undefined;
}

function boundContent(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "The council had nothing to add.";
  if (trimmed.length <= 8000) return trimmed;
  return `${trimmed.slice(0, 7999)}…`;
}

function providerFailureCopy(error: unknown): string {
  const text = error instanceof Error ? error.message : "The conversational provider failed";
  if (/timed out|timeout|aborted/i.test(text)) {
    return "The conversational provider timed out. The thread is intact. Send again to retry.";
  }
  if (/malformed|empty response/i.test(text)) {
    return "The conversational provider returned a malformed response. The thread is intact. Send again to retry.";
  }
  const detail = text.replace(/\s+/g, " ").trim().slice(0, 400) || "unknown failure";
  return `The conversational provider failed: ${detail} The thread is intact. Send again to retry.`;
}

function isContextOverflow(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /context|token|too long|length exceeded/i.test(text);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
