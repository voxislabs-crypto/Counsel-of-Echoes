import { randomUUID } from "node:crypto";
import { classifyJudgeAside, JUDGE_EXCHANGE_CAP, JUDGE_SILENCE_MS, parseJudgeHandoff } from "./judgeAside.js";
import { coerceBidReply, selectNext, stopReason, surfaceReason } from "./moderator.js";
import { bidPrompt, endReportPrompt, judgeConversationPrompt, judgePrompt, openingPrompt, speakingPrompt } from "./prompts.js";
import { parseBid, parseStance } from "./parse.js";
import { portrayPaused, portrayRound, type TheatricsSnapshot } from "./theatrics.js";
import {
  councilLoopSeats,
  TURN_LIMIT,
  type Bid,
  type BlackboardEntry,
  type CouncilLoopSeat,
  type JudgeDialogueLine,
  type JudgeMode,
  type LoopLogEntry,
  type LoopSnapshot,
  type LoopStatus,
  type ProviderCallTelemetry,
  type SeatSpeaker,
  type SeatProviderAssignment,
  type Turn
} from "./types.js";
import type { JudgeDecision } from "./judgeDecision.js";

const FORMAT_RETRY = "\n\nYour previous reply did not follow the required format. Reply again using only the required format.";
const SCRATCH_LIMIT = 1200;

export class CouncilLoop {
  question = "";
  /** Full turn history for the moderator, the judge, and the end report. */
  transcript: Turn[] = [];
  /** Model-facing turns. Cleared after every selection and on any user message. */
  round: Turn[] = [];
  blackboard: BlackboardEntry[] = [];
  scratch: Record<string, string> = {};
  judgeNotes: string[] = [];
  judgeDecision: JudgeDecision | null = null;
  judgeBranch: { status: "pending_confirmation" | "confirmed" | "rejected"; objective: string; reason: string } | null = null;
  preferredNextSeat: CouncilLoopSeat | null = null;
  judgeMode: JudgeMode = "observing";
  dialogue: JudgeDialogueLine[] = [];
  /** Tests set this below the 45 second cap. The timer is unref'd so it cannot hold the process open. */
  silenceMs = JUDGE_SILENCE_MS;
  theatrics: TheatricsSnapshot = portrayRound({ seats: [] });
  pendingBids: Bid[] = [];
  bidHistory: Bid[] = [];
  log: LoopLogEntry[] = [];
  status: LoopStatus = "idle";
  activeSeat: CouncilLoopSeat | null = null;
  pauseReason?: string;
  stopReasonText?: string;
  report?: string;
  error?: string;
  private readonly providerAssignments: SeatProviderAssignment[];
  private providerCallTelemetry: ProviderCallTelemetry[] = [];
  private nextId = 1;
  private nextBoard = 1;
  private nextAside = 1;
  private judgeExchanges = 0;
  private judgeGeneration = 0;
  private debateEpoch = 0;
  private readonly debateWaiters: Array<() => void> = [];
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;
  private releasing: Promise<void> | null = null;
  private advancing = false;
  private queuedUserMessages: string[] = [];
  private readonly activeControllers = new Set<AbortController>();
  private readonly streamingBySeat = new Map<CouncilLoopSeat, string>();
  private readonly failedSeats = new Set<CouncilLoopSeat>();

  constructor(
    private readonly speaker: SeatSpeaker,
    private readonly runId = "local-loop",
    private readonly recordEvent: (type: string, payload: Record<string, unknown>) => Promise<void> = async () => undefined,
    restored?: LoopSnapshot
  ) {
    this.providerAssignments = (restored?.providerAssignments ?? speaker.providerAssignments ?? []).map((item) => ({ ...item }));
    if (restored) {
      this.providerCallTelemetry = (restored.providerCallTelemetry ?? []).map((item) => ({ ...item }));
      this.question = restored.question;
      this.transcript = restored.transcript.map((turn) => ({ ...turn }));
      this.round = (restored.round ?? []).map((turn) => ({ ...turn }));
      this.blackboard = (restored.blackboard ?? []).map((entry) => ({ ...entry, references: [...entry.references] }));
      this.scratch = { ...(restored.scratch ?? {}) };
      this.judgeNotes = [...(restored.judgeNotes ?? [])];
      this.judgeDecision = restored.judgeDecision ?? null;
      this.judgeBranch = restored.judgeBranch ? { ...restored.judgeBranch } : null;
      this.preferredNextSeat = restored.preferredNextSeat ?? null;
      this.dialogue = (restored.dialogue ?? []).map((line) => ({ ...line }));
      this.nextAside = this.dialogue.reduce((max, line) => {
        const match = /^a(\d+)$/.exec(line.id);
        return match ? Math.max(max, Number(match[1]) + 1) : max;
      }, 1);
      // A provider call is not resumed. Drop back to observing even if the checkpoint was mid-aside.
      this.judgeMode = "observing";
      this.theatrics = restored.judgeMode === "conversing"
        ? portrayRound({ seats: [] })
        : restored.theatrics ?? portrayRound({ seats: [] });
      this.pendingBids = restored.pendingBids.map((bid) => ({ ...bid }));
      this.log = restored.log.map((entry) => entry.kind === "bid" || entry.kind === "selection"
        ? { ...entry, bid: { ...entry.bid } } : { ...entry });
      this.bidHistory = this.log.filter((entry): entry is Extract<LoopLogEntry, { kind: "bid" }> => entry.kind === "bid").map((entry) => ({ ...entry.bid }));
      this.status = "paused";
      this.pauseReason = "Recovered after a server restart. The previous provider request was not resumed; review the transcript and send a message to continue.";
      this.stopReasonText = restored.stopReason;
      this.report = restored.report;
      this.error = undefined;
      this.activeSeat = null;
      for (const seat of restored.failedSeats ?? []) this.failedSeats.add(seat);
      this.nextId = this.transcript.reduce((max, turn) => {
        const match = /^t(\d+)$/.exec(turn.id);
        return match ? Math.max(max, Number(match[1]) + 1) : max;
      }, 1);
      this.nextBoard = this.blackboard.reduce((max, entry) => {
        const match = /^b(\d+)$/.exec(entry.id);
        return match ? Math.max(max, Number(match[1]) + 1) : max;
      }, 1);
      this.log.push({ kind: "pause", reason: this.pauseReason });
    }
  }

  snapshot(): LoopSnapshot {
    return {
      status: this.status,
      runId: this.runId,
      providerAssignments: this.providerAssignments.map((item) => ({ ...item })),
      providerCallTelemetry: this.providerCallTelemetry.map((item) => ({ ...item })),
      question: this.question,
      transcript: this.transcript.map((turn) => ({ ...turn })),
      round: this.round.map((turn) => ({ ...turn })),
      blackboard: this.blackboard.map((entry) => ({ ...entry, references: [...entry.references] })),
      scratch: { ...this.scratch },
      judgeNotes: [...this.judgeNotes],
      ...(this.judgeDecision ? { judgeDecision: structuredClone(this.judgeDecision) } : {}),
      judgeBranch: this.judgeBranch ? { ...this.judgeBranch } : null,
      preferredNextSeat: this.preferredNextSeat,
      judgeMode: this.judgeMode,
      dialogue: this.dialogue.map((line) => ({ ...line })),
      theatrics: {
        cluster: this.theatrics.cluster,
        seats: Object.fromEntries(Object.entries(this.theatrics.seats).map(([seat, expression]) => [seat, { ...expression }]))
      },
      pendingBids: this.pendingBids.map((bid) => ({ ...bid })),
      log: this.log.map((entry) => entry.kind === "bid" || entry.kind === "selection"
        ? { ...entry, bid: { ...entry.bid } }
        : { ...entry }),
      activeSeat: this.activeSeat,
      ...(this.failedSeats.size ? { failedSeats: [...this.failedSeats] } : {}),
      ...liveLines(this.streamingBySeat),
      ...(this.activeSeat && this.streamingBySeat.get(this.activeSeat)
        ? { streamingText: this.streamingBySeat.get(this.activeSeat) }
        : {}),
      ...(this.pauseReason ? { pauseReason: this.pauseReason } : {}),
      ...(this.stopReasonText ? { stopReason: this.stopReasonText } : {}),
      ...(this.report ? { report: this.report } : {}),
      ...(this.error ? { error: this.error } : {})
    };
  }

  async start(question: string): Promise<void> {
    this.question = question.trim();
    this.status = "running";
    await this.recordEvent("council.loop.started", {
      question: this.question,
      providerAssignments: this.providerAssignments.map((item) => ({ ...item }))
    });
    await this.project({ seat: "user", text: this.question, references: ["question"] });
    await this.persistCheckpoint();
    await this.openings();
    await this.projectProviderTelemetrySummary();
    await this.persistCheckpoint();
    if (this.status !== "running") return;
    await this.waitOutAside();
    if (this.status !== "running") return;
    // The Judge must see the first real bid set, not an empty pre-debate state.
    this.pendingBids = await this.collectBids(councilLoopSeats);
    if (this.status !== "running") return;
    await this.projectProviderTelemetrySummary();
    await this.observeJudge();
    await this.advance();
  }

  /**
   * The only user entry during a live loop. Casual remarks talk to the Judge.
   * An explicit seat or full-counsil instruction stays on the normal turn path.
   */
  receiveUser(text: string): Promise<void> | void {
    const message = text.trim();
    if (!message) throw new Error("Write a message first.");
    if (this.status !== "running" && this.status !== "paused") throw new Error("The counsil loop is not active.");
    const kind = classifyJudgeAside(message, this.judgeMode);
    if (kind === "address") return this.addressCouncil(message);
    if (kind === "release") {
      this.judgeGeneration += 1;
      return this.say("user", message).then(() => this.beginRelease(""));
    }
    return this.beginAside(message);
  }

  /** Stop the loop now. Seats do not get another turn and no end report is requested. */
  halt(): void {
    if (this.status !== "running" && this.status !== "paused") return;
    this.judgeGeneration += 1;
    this.clearSilence();
    this.judgeMode = "observing";
    this.judgeExchanges = 0;
    this.abortActive("Counsil stopped by user.");
    this.status = "stopped";
    this.activeSeat = null;
    this.streamingBySeat.clear();
    this.pauseReason = undefined;
    this.stopReasonText = "Stopped by you.";
    this.theatrics = portrayRound({ seats: [] });
    this.log.push({ kind: "stop", reason: this.stopReasonText });
    this.openDebateGate();
    void this.recordEvent("council.loop.completed", { reason: this.stopReasonText, report: "" });
    void this.persistCheckpoint().catch(() => undefined);
  }

  interrupt(text: string): void {
    const message = text.trim();
    if (!message) throw new Error("Write a message first.");
    if (this.status !== "running" && this.status !== "paused") throw new Error("The counsil loop is not active.");
    this.queuedUserMessages.push(message);
    for (const controller of this.activeControllers) controller.abort(new DOMException("Council interrupted by user.", "AbortError"));
    if (this.status === "paused") {
      void this.applyQueuedMessages().then(() => this.advance()).catch((error: unknown) => this.fail(error));
    }
  }

  async userMessage(text: string): Promise<void> {
    const message = text.trim();
    if (!message) throw new Error("Write a message first.");
    if (this.status !== "paused") throw new Error("The counsil loop is not waiting for a message.");
    this.queuedUserMessages.push(message);
    await this.applyQueuedMessages();
    await this.advance();
  }

  private async applyQueuedMessages(): Promise<void> {
    while (this.queuedUserMessages.length > 0) {
      const message = this.queuedUserMessages.shift()!;
      if (this.judgeBranch?.status === "pending_confirmation") await this.resolveJudgeBranchConfirmation(message);
      const roundReset = this.clearRound("user_interjection");
      this.pendingBids = [];
      const turn: Turn = {
        id: this.id(),
        seat: "user",
        text: message,
        stance: "user",
        confidence: 0,
        move: "pass",
        urgency: 0,
        replyTo: "question"
      };
      this.transcript.push(turn);
      this.round.push(turn);
      this.status = "running";
      this.pauseReason = undefined;
      await this.project({ seat: "user", text: message, references: ["question"] });
      this.stopReasonText = undefined;
      this.log.push({ kind: "user", turnId: turn.id });
      await roundReset;
      await this.recordEvent("council.loop.user.interjected", { text: message, turnId: turn.id });
      await this.recordEvent("council.loop.turn.recorded", { turn });
      if (this.transcript.length >= TURN_LIMIT) {
        await this.finish("Turn limit of 12 reached.");
        return;
      }
      // The user message clears the round and every outstanding bid.
      // All three seats bid again against the blackboard and this message.
      this.pendingBids = await this.collectBids(councilLoopSeats);
      await this.projectProviderTelemetrySummary();
      await this.observeJudge();
      await this.persistCheckpoint();
      if (this.status !== "running") return;
    }
  }

  private deliberationObjective(): string {
    return this.judgeBranch?.status === "confirmed" ? this.judgeBranch.objective : this.question;
  }

  private async resolveJudgeBranchConfirmation(message: string): Promise<void> {
    if (!this.judgeBranch || this.judgeBranch.status !== "pending_confirmation") return;
    const normalized = message.trim().toLowerCase().replace(/[.!]+$/g, "");
    const accepted = /^(yes|yes please|confirm|confirmed|approve|approved|proceed with (the )?branch|take (the )?branch|let'?s take (the )?branch)$/.test(normalized);
    const rejected = /^(no|no thanks|reject|rejected|decline|declined|do not take (the )?branch|don'?t take (the )?branch|stay on (the )?original (question|objective))$/.test(normalized);
    if (!accepted && !rejected) return;
    this.judgeBranch = { ...this.judgeBranch, status: accepted ? "confirmed" : "rejected" };
    await this.recordEvent("council.loop.judge.branch.lifecycle", { ...this.judgeBranch, source: "explicit_user_confirmation", userMessage: message });
    await this.project({ seat: "judge", text: accepted
      ? "User confirmed the proposed deliberation branch: " + this.judgeBranch.objective + ". This changes discussion scope only; it does not authorize external actions, workflow execution, or repository writes."
      : "User rejected the proposed deliberation branch: " + this.judgeBranch.objective + ". Retain the original objective unless materially new evidence warrants another proposal.", references: ["judge-branch-lifecycle"] });
  }

  abandon(): void {
    this.judgeGeneration += 1;
    this.clearSilence();
    this.judgeMode = "observing";
    this.openDebateGate();
    if (this.status === "running" || this.status === "paused") {
      this.abortActive("Counsil session cleared by user.");
    }
    this.status = "stopped";
    this.activeSeat = null;
    this.streamingBySeat.clear();
  }

  fail(error: unknown): void {
    if (this.status === "stopped" || this.status === "error") return;
    this.judgeGeneration += 1;
    this.clearSilence();
    this.judgeMode = "observing";
    this.openDebateGate();
    this.status = "error";
    this.activeSeat = null;
    this.error = error instanceof Error ? error.message : "The counsil loop failed.";
    void this.recordEvent("council.loop.failed", { message: this.error }).catch(() => undefined);
  }

  private async openings(): Promise<void> {
    const generation = this.judgeGeneration;
    await Promise.all(councilLoopSeats.map(async (seat) => {
      const raw = await this.ask(seat, openingPrompt(this.question, seat));
      if (!raw) return;
      const reply = parseStance(raw);
      const turn: Turn = {
        id: this.id(),
        seat,
        text: reply.text,
        stance: reply.stance,
        confidence: reply.confidence,
        move: "opening",
        replyTo: "question",
        urgency: urgencyFromConfidence(reply.confidence)
      };
      this.transcript.push(turn);
      this.round.push(turn);
      await this.recordEvent("council.loop.turn.recorded", { turn: { ...turn } });
      await this.project({ seat, text: reply.text, references: ["question"] });
      this.remember(seat, `Opening. Stance: ${reply.stance} (${reply.confidence}).`);
      this.refreshTheatrics(this.transcript.filter((item) => item.move === "opening").map((item) => ({
        seat: item.seat,
        move: item.move,
        urgency: item.urgency ?? 0
      })), null);
    }));
    if (this.status === "running" && this.transcript.length === 0 && generation === this.judgeGeneration && this.judgeMode !== "conversing") {
      this.status = "paused";
      this.pauseReason = "None of the three seats established a response. Check the recorded provider errors, then send a message to retry the Counsil.";
      this.log.push({ kind: "pause", reason: this.pauseReason });
    }
  }

  private async advance(): Promise<void> {
    if (this.advancing) return;
    this.advancing = true;
    try {
      await this.advanceBody();
    } finally {
      this.advancing = false;
    }
  }

  private async advanceBody(): Promise<void> {
    while (this.status === "running") {
      if (this.judgeMode === "conversing" || this.releasing) {
        await this.waitOutAside();
        continue;
      }
      if (this.queuedUserMessages.length > 0) {
        await this.applyQueuedMessages();
        if (this.status !== "running") return;
      }
      if (this.transcript.length >= TURN_LIMIT) {
        await this.finish("Turn limit of 12 reached.");
        return;
      }
      let remainingBids = this.pendingBids.length > 0
        ? [...this.pendingBids]
        : councilLoopSeats.map((seat) => ({
          seat,
          move: "extend" as const,
          replyTo: "question",
          urgency: 0,
          why: "Scheduler-assigned turn because no provider bid was available; this is not a model-generated bid."
        }));
      this.pendingBids = [];
      const preferredBid = this.preferredNextSeat
        ? remainingBids.find((bid) => bid.seat === this.preferredNextSeat)
        : undefined;
      let selected = preferredBid
        ? selectNext(this.transcript, [preferredBid])
        : selectNext(this.transcript, remainingBids);
      this.preferredNextSeat = null;
      let raw = "";
      let resumeAfterAside = false;
      while (true) {
        if (remainingBids.length > 0) {
          remainingBids = remainingBids.filter((bid) => bid.seat !== selected.bid.seat);
        }
        await this.clearRound("seat_selection");
        const selectionLogIndex = this.log.length;
        this.log.push({
          kind: "selection",
          bid: selected.bid,
          reason: selected.reason,
          protocolAssigned: selected.protocolAssigned
        });
        await this.recordEvent("collaboration.council.orchestration.selection.recorded", {
          logIndex: selectionLogIndex,
          bid: { ...selected.bid },
          reason: selected.reason,
          protocolAssigned: selected.protocolAssigned
        });
        const generation = this.judgeGeneration;
        const epoch = this.debateEpoch;
        raw = await this.ask(
          selected.bid.seat,
          speakingPrompt(this.deliberationObjective(), selected.bid, this.blackboard, this.scratch[selected.bid.seat] ?? "")
        );
        if (this.status !== "running") return;
        if (!raw && (this.readMode() === "conversing" || this.releasing || this.judgeGeneration !== generation)) {
          await this.waitOutAside(epoch);
          if (this.status !== "running") return;
          resumeAfterAside = true;
          break;
        }
        if (raw || remainingBids.length === 0) break;
        selected = selectNext(this.transcript, remainingBids);
      }
      if (resumeAfterAside) continue;
      if (this.status !== "running") return;
      if (!raw && this.queuedUserMessages.length && this.readMode() !== "conversing") {
        await this.applyQueuedMessages();
        continue;
      }
      if (!raw && (this.readMode() === "conversing" || this.releasing)) {
        await this.waitOutAside();
        continue;
      }
      if (!raw) {
        this.status = "paused";
        this.pauseReason = "No available seat could take the next speaking turn. Send a message to retry after checking the provider failure details.";
        this.log.push({ kind: "pause", reason: this.pauseReason });
        await this.persistCheckpoint();
        return;
      }
      const reply = parseStance(raw);
      const turn: Turn = {
        id: this.id(),
        seat: selected.bid.seat,
        text: reply.text,
        stance: reply.stance,
        confidence: reply.confidence,
        move: selected.bid.move,
        replyTo: selected.bid.replyTo,
        urgency: selected.bid.urgency
      };
      this.transcript.push(turn);
      this.round.push(turn);
      await this.recordEvent("council.loop.turn.recorded", { turn: { ...turn } });
      await this.project({ seat: turn.seat, text: reply.text, references: [turn.replyTo] });
      this.remember(turn.seat, `Spoke ${turn.move}. Stance: ${reply.stance} (${reply.confidence}).`);
      const interrupted = this.interruptedSeat(turn);
      this.refreshTheatrics([{ seat: turn.seat, move: turn.move, urgency: turn.urgency ?? 0 }], interrupted);
      if (this.transcript.length >= TURN_LIMIT) {
        await this.finish("Turn limit of 12 reached.");
        return;
      }
      const bidders = councilLoopSeats.filter((seat) => seat !== selected.bid.seat);
      const bidEpoch = this.debateEpoch;
      const bids = await this.collectBids(bidders);
      this.pendingBids = bids;
      await this.projectProviderTelemetrySummary();
      await this.observeJudge();
      if (this.status !== "running") return;
      if (this.readMode() === "conversing" || this.releasing) {
        await this.waitOutAside(bidEpoch);
        continue;
      }
      this.refreshTheatrics([
        { seat: turn.seat, move: turn.move, urgency: turn.urgency ?? 0 },
        ...this.pendingBids.map((bid) => ({ seat: bid.seat, move: bid.move, urgency: bid.urgency }))
      ], interrupted);
      await this.persistCheckpoint();
      if (this.status !== "running") return;
      if (this.queuedUserMessages.length) {
        await this.applyQueuedMessages();
        continue;
      }
      const done = stopReason(this.transcript);
      if (done) {
        await this.finish(done);
        return;
      }
      const pause = surfaceReason(this.transcript, this.pendingBids, this.bidHistory);
      if (pause) {
        const stalled = /all extend|all concede/.test(pause);
        const note = stalled ? this.judgeNotes.at(-1) : undefined;
        this.status = "paused";
        this.pauseReason = note ? `${pause} Judge: ${note}` : pause;
        this.log.push({ kind: "pause", reason: this.pauseReason });
        await this.persistCheckpoint();
        return;
      }
    }
  }

  private async collectBids(seats: readonly CouncilLoopSeat[]): Promise<Bid[]> {
    const generation = this.judgeGeneration;
    const results = await Promise.all(seats.map(async (seat) => {
      const bidRaw = await this.ask(seat, bidPrompt(this.deliberationObjective(), this.blackboard, this.round));
      return bidRaw ? coerceBidReply(parseBid(bidRaw, seat), this.knownTurns()) : null;
    }));
    const bids = results.filter((bid): bid is Bid => bid !== null);
    const bidLogIndexes: number[] = [];
    for (const bid of bids) {
      bidLogIndexes.push(this.log.length);
      this.bidHistory.push(bid);
      this.log.push({ kind: "bid", bid });
      this.remember(bid.seat, `Bid ${bid.move} (${bid.urgency}): ${bid.why}`);
    }
    if (bids.length) {
      await this.recordEvent("collaboration.council.orchestration.bids.recorded", {
        batchId: `${this.runId}:bids:${this.log.length}`,
        bids: bids.map((bid) => ({ ...bid })),
        logIndexes: bidLogIndexes
      });
    }
    const interrupted = generation !== this.judgeGeneration || this.judgeMode === "conversing" || this.releasing !== null;
    if (!interrupted && seats.length > 0 && bids.length === 0 && this.status === "running") {
      this.status = "paused";
      this.pauseReason = "No seat returned a usable bid. Check the recorded provider errors, then send a message to retry deliberation.";
      this.log.push({ kind: "pause", reason: this.pauseReason });
    }
    return bids;
  }

  private async finish(reason: string): Promise<void> {
    this.stopReasonText = reason;
    this.report = await this.ask("model_a", endReportPrompt(this.question, this.transcript, this.blackboard, this.judgeNotes));
    if (!this.report) {
      this.report = [
        "End report unavailable: the Architect seat did not return a report.",
        `Counsil transcript contains ${this.transcript.length} turns across the available seats.`,
        "Review the recorded seat failure and retry with a user message if a generated report is required."
      ].join("\n");
    }
    await this.persistCheckpoint();
    if (this.queuedUserMessages.length) {
      this.report = undefined;
      await this.applyQueuedMessages();
      await this.advance();
      return;
    }
    this.status = "stopped";
    this.log.push({ kind: "stop", reason });
    await this.recordEvent("council.loop.completed", { reason, report: this.report ?? "" });
  }

  private async observeJudge(): Promise<void> {
    if (this.judgeMode === "conversing") return;
    if (!this.speaker.judge) throw new Error("The mandatory Judge provider is unavailable.");
    try {
      const assignment = this.providerAssignments.find((item) => item.seatId === "judge");
      const callId = randomUUID();
      const startedAt = new Date().toISOString();
      const startedMs = Date.now();
      const recordJudgeCall = async (status: "started" | "completed" | "failed", details: { outputChars?: number; error?: unknown } = {}) => {
        const telemetry: ProviderCallTelemetry = {
          callId, seatId: "judge", providerId: assignment?.providerId ?? "unresolved", modelId: assignment?.modelId ?? "unresolved",
          status, durationMs: status === "started" ? null : Math.max(0, Date.now() - startedMs),
          outputChars: status === "completed" ? details.outputChars ?? 0 : null,
          errorName: status === "failed" ? (details.error instanceof Error ? details.error.name : "Error") : null,
          errorCode: status === "failed" ? errorCodeOf(details.error) ?? null : null
        };
        this.providerCallTelemetry.push(telemetry);
        await this.recordEvent("collaboration.council.provider.call.recorded", {
          schemaVersion: 1, callId, seatId: "judge", providerId: telemetry.providerId, modelId: telemetry.modelId,
          status, attempt: 1, retryOfCallId: null, startedAt,
          finishedAt: status === "started" ? null : new Date().toISOString(),
          durationMs: telemetry.durationMs, outputChars: telemetry.outputChars,
          errorName: telemetry.errorName, errorCode: telemetry.errorCode
        });
      };
      await recordJudgeCall("started");
      let raw: string;
      try {
        raw = await this.speaker.judge(judgePrompt(this.question, this.blackboard, this.transcript, this.pendingBids, this.judgeNotes, this.judgeBranch, this.providerCallTelemetry));
      } catch (error) {
        await recordJudgeCall("failed", { error });
        throw error;
      }
      await recordJudgeCall("completed", { outputChars: raw.length });
      await this.projectProviderTelemetrySummary();
      const handoff = parseJudgeHandoff(raw);
      const note = (handoff.speech || handoff.decision?.reason || handoff.inject)
        .split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 2).join(" ").slice(0, 500);
      if (note) this.judgeNotes.push(note);
      const decision = handoff.decision;
      if (!decision) return;
      this.judgeDecision = decision;
      await this.recordEvent("council.loop.judge.decision", { decision, source: "deliberation_observer" });
      if (decision.action === "continue_deliberation") {
        this.preferredNextSeat = decision.targetSeat && this.pendingBids.some((bid) => bid.seat === decision.targetSeat)
          ? decision.targetSeat
          : null;
        await this.recordEvent("collaboration.council.orchestration.preference.recorded", {
          preferredSeat: this.preferredNextSeat
        });
        return;
      }
      if (decision.action === "conclude") {
        await this.finish(decision.reason);
        return;
      }
      if (decision.action === "ask_user") {
        await this.pauseForJudge("Judge requests user input: " + decision.reason);
        return;
      }
      if (decision.action === "redirect_branch" && decision.branchObjective) {
        this.project({ seat: "judge", text: "Proposed branch (confirmation required): " + decision.branchObjective + " — " + decision.reason, references: ["judge-decision"] });
        await this.pauseForJudge("Judge proposes a new branch. User confirmation is required: " + decision.branchObjective);
        return;
      }
      if (decision.action === "request_workflow" && decision.workflow && decision.workflowObjective) {
        this.project({ seat: "judge", text: "Proposed workflow (not activated; confirmation and adapter validation required): " + decision.workflow + " — " + decision.workflowObjective + " — " + decision.reason, references: ["judge-decision"] });
        await this.pauseForJudge("Judge recommends the " + decision.workflow + " workflow. Nothing has been activated; confirmation is required.");
      }
    } catch (error) {
      throw new Error("Mandatory Judge supervisory observation failed.", { cause: error });
    }
  }

  private async pauseForJudge(reason: string): Promise<void> {
    if (this.status !== "running") return;
    this.status = "paused";
    this.pauseReason = reason;
    this.log.push({ kind: "pause", reason });
    await this.persistCheckpoint();
  }

  private async persistCheckpoint(): Promise<void> {
    await this.recordEvent("council.loop.checkpoint", { snapshot: this.snapshot() as unknown as Record<string, unknown> });
  }

  private async ask(seat: CouncilLoopSeat, prompt: string): Promise<string> {
    if (this.judgeMode === "conversing" || this.status === "stopped" || this.status === "error") return "";
    const generation = this.judgeGeneration;
    this.activeSeat = seat;
    const controller = new AbortController();
    this.activeControllers.add(controller);
    this.streamingBySeat.set(seat, "");
    let lastCallId: string | null = null;
    const complete = async (nextPrompt: string, attempt: number, retryOfCallId: string | null) => {
      const callId = randomUUID();
      lastCallId = callId;
      const seatId = ({ model_a: "architect", model_b: "contrarian", model_c: "catalyst" } as const)[seat];
      const assignment = this.providerAssignments.find((item) => item.seatId === seatId);
      const providerId = assignment?.providerId ?? "unresolved";
      const modelId = assignment?.modelId ?? "unresolved";
      const startedAt = new Date().toISOString();
      const startedMs = Date.now();
      const recordCall = async (status: "started" | "completed" | "failed" | "interrupted", details: {
        outputChars?: number; error?: unknown;
      } = {}) => {
        const finishedAt = status === "started" ? null : new Date().toISOString();
        const error = details.error;
        const telemetry: ProviderCallTelemetry = {
          callId, seatId, providerId, modelId, status,
          durationMs: status === "started" ? null : Math.max(0, Date.now() - startedMs),
          outputChars: status === "completed" ? details.outputChars ?? 0 : null,
          errorName: status === "failed" || status === "interrupted"
            ? (error instanceof Error ? error.name : "Error") : null,
          errorCode: status === "failed" || status === "interrupted" ? errorCodeOf(error) ?? null : null
        };
        this.providerCallTelemetry.push(telemetry);
        await this.recordEvent("collaboration.council.provider.call.recorded", {
          schemaVersion: 1, callId, seatId, providerId, modelId, status, attempt, retryOfCallId,
          startedAt, finishedAt, durationMs: telemetry.durationMs,
          outputChars: telemetry.outputChars, errorName: telemetry.errorName, errorCode: telemetry.errorCode
        });
      };
      await recordCall("started");
      try {
        const output = this.speaker.stream
          ? await this.speaker.stream(seat, nextPrompt, (token) => {
              this.activeSeat = seat;
              this.streamingBySeat.set(seat, (this.streamingBySeat.get(seat) ?? "") + token);
            }, controller.signal)
          : await this.speaker.complete(seat, nextPrompt);
        await recordCall("completed", { outputChars: output.length });
        return output;
      } catch (error) {
        await recordCall(controller.signal.aborted ? "interrupted" : "failed", { error });
        throw error;
      }
    };
    try {
      const first = await complete(prompt, 1, null);
      const firstCallId = lastCallId;
      if (this.droppedForAside(generation)) return "";
      try {
        this.parseForPrompt(prompt, first, seat);
        this.failedSeats.delete(seat);
        await this.recordEvent("council.loop.seat.completed", { seat, prompt, text: first });
        return first;
      } catch {
        this.streamingBySeat.set(seat, "");
        const second = await complete(`${prompt}${FORMAT_RETRY}`, 2, firstCallId);
        if (this.droppedForAside(generation)) return "";
        this.parseForPrompt(prompt, second, seat);
        this.failedSeats.delete(seat);
        await this.recordEvent("council.loop.seat.completed", { seat, prompt: `${prompt}${FORMAT_RETRY}`, text: second });
        return second;
      }
    } catch (error) {
      const aside = this.droppedForAside(generation);
      if (this.liveStatus() === "stopped" || this.liveStatus() === "error" || (controller.signal.aborted && (this.queuedUserMessages.length > 0 || aside))) {
        const partial = this.streamingBySeat.get(seat) ?? "";
        if (partial && this.queuedUserMessages.length > 0) {
          await this.recordEvent("council.loop.seat.delta", { seat, text: partial, interrupted: true });
        }
        return "";
      }
      const phase = promptPhase(prompt);
      const message = safeErrorMessage(error);
      const errorCode = errorCodeOf(error);
      this.failedSeats.add(seat);
      this.log.push({ kind: "failure", seat, phase, message });
      await this.recordEvent("council.loop.seat.failed", {
        seat, phase, message,
        errorName: error instanceof Error ? error.name : "Error",
        ...(errorCode ? { errorCode } : {}),
        partialText: this.streamingBySeat.get(seat) ?? ""
      });
      return "";
    } finally {
      this.activeControllers.delete(controller);
      this.streamingBySeat.delete(seat);
      if (this.activeSeat === seat) this.activeSeat = this.streamingBySeat.keys().next().value ?? null;
    }
  }

  private parseForPrompt(prompt: string, raw: string, seat: CouncilLoopSeat): void {
    if (prompt.startsWith("Write the council end report")) {
      if (!raw.trim()) throw new Error("The end report was empty.");
      return;
    }
    if (prompt.includes("Submit a bid only.")) parseBid(raw, seat);
    else parseStance(raw);
  }

  private async projectProviderTelemetrySummary(): Promise<void> {
    const latest = new Map<string, ProviderCallTelemetry>();
    for (const call of this.providerCallTelemetry) {
      latest.delete(call.callId);
      latest.set(call.callId, call);
    }
    const calls = [...latest.values()];
    if (!calls.length) return;
    const completed = calls.filter((call) => call.status === "completed").length;
    const failed = calls.filter((call) => call.status === "failed" || call.status === "interrupted").length;
    const inFlight = calls.filter((call) => call.status === "started").length;
    const recent = calls.slice(-12).map((call) => `${call.seatId}: ${call.providerId}/${call.modelId} ${call.status}${call.durationMs === null ? "" : ` in ${call.durationMs}ms`}${call.errorCode ? ` (${call.errorCode})` : ""}`).join("\n");
    await this.project({
      seat: "judge",
      text: `Authoritative provider-call telemetry (latest record per call): ${calls.length} calls; completed=${completed}; failed=${failed}; inFlight=${inFlight}.\nRecent calls:\n${recent}\nThis evidence establishes provider-call outcomes only; it does not by itself establish seat-turn completion, run completion, or MVP acceptance.`,
      references: ["provider-call-telemetry"]
    });
  }

  private async project(entry: { seat: string; text: string; references: string[] }): Promise<void> {
    const text = entry.text.trim();
    if (!text) return;
    const projected: BlackboardEntry = {
      id: `b${this.nextBoard}`,
      seat: entry.seat,
      text,
      references: [...entry.references],
      timestamp: Date.now()
    };
    await this.recordEvent("council.loop.blackboard.entry.recorded", { entry: projected });
    this.blackboard.push(projected);
    this.nextBoard += 1;
  }

  private remember(seat: string, line: string): void {
    const next = `${this.scratch[seat] ?? ""}\n${line}`.trim();
    this.scratch[seat] = next.length > SCRATCH_LIMIT ? next.slice(next.length - SCRATCH_LIMIT) : next;
  }

  private clearRound(reason: "user_interjection" | "seat_selection" | "judge_release"): Promise<void> {
    this.round = [];
    return this.recordEvent("collaboration.council.orchestration.round.reset", {
      schemaVersion: 1,
      reason,
      recordedAt: new Date().toISOString()
    });
  }

  private knownTurns(): Turn[] {
    const extras = this.blackboard
      .filter((entry) => !this.transcript.some((turn) => turn.id === entry.id))
      .map((entry) => ({
        id: entry.id,
        seat: "user" as const,
        text: entry.text,
        stance: "",
        confidence: 0,
        move: "pass" as const,
        replyTo: "question"
      }));
    return [...extras, ...this.transcript];
  }

  private interruptedSeat(turn: Turn): CouncilLoopSeat | null {
    if (turn.move !== "challenge" || (turn.urgency ?? 0) < 6 || turn.seat === "user") return null;
    const target = this.transcript.find((item) => item.id === turn.replyTo);
    const board = this.blackboard.find((item) => item.id === turn.replyTo);
    const seat = target?.seat ?? board?.seat;
    if ((seat === "model_a" || seat === "model_b" || seat === "model_c") && seat !== turn.seat) return seat;
    return null;
  }

  private async beginAside(message: string): Promise<void> {
    this.clearSilence();
    this.judgeGeneration += 1;
    const generation = this.judgeGeneration;
    this.judgeMode = "conversing";
    this.judgeDecision = null;
    this.theatrics = portrayPaused();
    try {
      await this.say("user", message);
      await this.project({ seat: "user", text: message, references: ["judge-dialogue"] });
      if (this.judgeBranch?.status === "pending_confirmation") await this.resolveJudgeBranchConfirmation(message);
      this.abortActive("Counsil paused for the Judge.");
      await this.persistCheckpoint();
      if (generation === this.judgeGeneration && this.judgeMode === "conversing") await this.replyAside(message, generation);
    } catch (error) {
      this.fail(error);
    }
  }

  private async replyAside(message: string, generation: number): Promise<void> {
    try {
      if (!this.speaker.judge) throw new Error("Assign a provider to the Judge before it can speak.");
      const raw = await this.speaker.judge(judgeConversationPrompt(this.question, this.blackboard, message, this.dialogue, this.transcript, this.pendingBids, this.judgeNotes));
      if (generation !== this.judgeGeneration || this.judgeMode !== "conversing" || this.status === "stopped" || this.status === "error") return;
      const handoff = parseJudgeHandoff(raw);
      if (handoff.decision) this.judgeDecision = handoff.decision;
      await this.say("judge", handoff.speech);
      if (handoff.decision) await this.recordEvent("council.loop.judge.decision", { decision: handoff.decision, source: "user_aside" });
      this.judgeExchanges += 1;
      if (handoff.done || this.judgeExchanges >= JUDGE_EXCHANGE_CAP || !handoff.speech.trim()) {
        this.beginRelease(handoff.inject, handoff.decision);
        return;
      }
      this.armSilence();
      await this.persistCheckpoint();
    } catch (error) {
      if (generation !== this.judgeGeneration || this.status === "stopped" || this.status === "error") return;
      this.fail(new Error("Mandatory Judge supervisory conversation failed.", { cause: error }));
    }
  }

  private beginRelease(inject: string, decision: JudgeDecision | null = this.judgeDecision): void {
    if (this.judgeMode !== "conversing" || this.status === "stopped" || this.status === "error") return;
    if (this.releasing) return;
    if (decision) this.judgeDecision = decision;
    const job = this.releaseJudge(inject, decision).catch((error: unknown) => {
      this.fail(error);
    });
    this.releasing = job;
    void job.finally(() => {
      if (this.releasing === job) this.releasing = null;
      if (this.advancing) this.openDebateGate();
      else if (this.status === "running" && this.judgeMode === "observing") {
        void this.advance().catch((error: unknown) => this.fail(error));
      } else this.openDebateGate();
    });
  }

  private async releaseJudge(inject: string, decision: JudgeDecision | null): Promise<void> {
    this.clearSilence();
    this.judgeMode = "observing";
    this.judgeExchanges = 0;
    if (this.status === "stopped" || this.status === "error") return;
    const lastUser = [...this.dialogue].reverse().find((line) => line.role === "user");
    const lastJudge = [...this.dialogue].reverse().find((line) => line.role === "judge");
    if (lastJudge) await this.project({ seat: "judge", text: lastJudge.text, references: ["judge-dialogue", ...(lastUser ? [lastUser.id] : [])] });
    const note = inject.trim();
    if (note && !/^empty$/i.test(note)) await this.project({ seat: "judge", text: note, references: ["judge-handoff"] });
    if (decision?.action === "redirect_branch" && decision.branchObjective && (!this.judgeBranch || (this.judgeBranch.status === "rejected" && this.judgeBranch.objective !== decision.branchObjective))) {
      this.judgeBranch = { status: "pending_confirmation", objective: decision.branchObjective, reason: decision.reason };
      await this.recordEvent("council.loop.judge.branch.lifecycle", { ...this.judgeBranch, source: "judge_recommendation" });
      await this.project({ seat: "judge", text: "Proposed branch (confirmation required): " + decision.branchObjective + " — " + decision.reason, references: ["judge-decision"] });
    }
    else if (decision?.action === "request_workflow" && decision.workflow && decision.workflowObjective) this.project({ seat: "judge", text: "Proposed workflow (not activated; confirmation and adapter validation required): " + decision.workflow + " — " + decision.workflowObjective + " — " + decision.reason, references: ["judge-decision"] });
    await this.clearRound("judge_release");
    this.pendingBids = [];
    this.theatrics = portrayRound({ seats: [] });
    if (this.status === "paused") {
      this.status = "running";
      this.pauseReason = undefined;
    }
    const bids = await this.collectBids(councilLoopSeats);
    if (this.liveStatus() !== "running" || this.readMode() === "conversing") return;
    this.pendingBids = bids;
    await this.persistCheckpoint();
  }

  private addressCouncil(message: string): Promise<void> | void {
    this.judgeGeneration += 1;
    this.clearSilence();
    this.judgeMode = "observing";
    this.judgeExchanges = 0;
    this.theatrics = portrayRound({ seats: [] });
    if (this.advancing || this.releasing) {
      this.queuedUserMessages.push(message);
      this.abortActive("Counsil interrupted by user.");
      this.openDebateGate();
      return;
    }
    if (this.status === "paused") return this.userMessage(message);
    this.interrupt(message);
  }

  private async say(role: "user" | "judge", text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    const line = {
      id: this.asideId(),
      role,
      text: trimmed,
      afterTurnId: this.transcript.at(-1)?.id ?? "question"
    } as const;
    this.dialogue.push(line);
    await this.recordEvent("council.loop.dialogue.recorded", { dialogue: { ...line } });
  }

  private armSilence(): void {
    this.clearSilence();
    const generation = this.judgeGeneration;
    const timer = setTimeout(() => {
      if (generation !== this.judgeGeneration || this.judgeMode !== "conversing") return;
      this.beginRelease("");
    }, this.silenceMs);
    if (typeof timer.unref === "function") timer.unref();
    this.silenceTimer = timer;
  }

  private clearSilence(): void {
    if (!this.silenceTimer) return;
    clearTimeout(this.silenceTimer);
    this.silenceTimer = null;
  }

  private async waitOutAside(epoch = this.debateEpoch): Promise<void> {
    if (this.releasing) await this.releasing;
    if (this.status !== "running") return;
    if (this.judgeMode === "conversing") await this.waitForDebate(epoch);
  }

  private waitForDebate(epoch: number): Promise<void> {
    if (this.judgeMode !== "conversing" || this.debateEpoch !== epoch) return Promise.resolve();
    return new Promise((resolve) => {
      this.debateWaiters.push(resolve);
    });
  }

  private openDebateGate(): void {
    this.debateEpoch += 1;
    const waiters = this.debateWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  /** Fresh reads. Other methods change these fields during an await, which control-flow narrowing cannot see. */
  private readMode(): JudgeMode {
    return this.judgeMode;
  }

  private liveStatus(): LoopStatus {
    return this.status;
  }

  private droppedForAside(generation: number): boolean {
    return this.status === "stopped"
      || this.status === "error"
      || this.judgeMode === "conversing"
      || this.judgeGeneration !== generation;
  }

  private abortActive(reason: string): void {
    for (const controller of this.activeControllers) {
      controller.abort(new DOMException(reason, "AbortError"));
    }
  }

  private asideId(): string {
    const id = `a${this.nextAside}`;
    this.nextAside += 1;
    return id;
  }

  private refreshTheatrics(
    seats: Array<{ seat: string; move: string; urgency: number }>,
    interrupted: CouncilLoopSeat | null
  ): void {
    this.theatrics = portrayRound({
      seats,
      interruptedSeat: interrupted,
      prior: this.theatrics.seats
    });
  }

  private id(): string {
    const id = `t${this.nextId}`;
    this.nextId += 1;
    return id;
  }
}

function urgencyFromConfidence(confidence: number): number {
  return Math.max(0, Math.min(10, Math.round(confidence / 10)));
}

function liveLines(streams: ReadonlyMap<string, string>): { liveLines: Array<{ seat: CouncilLoopSeat; text: string }> } | Record<string, never> {
  if (streams.size === 0) return {};
  return {
    liveLines: [...streams.entries()].map(([seat, text]) => ({ seat: seat as CouncilLoopSeat, text }))
  };
}

function promptPhase(prompt: string): string {
  if (prompt.startsWith("Write the council end report")) return "report";
  if (prompt.includes("short opening")) return "opening";
  if (prompt.includes("Submit a bid only.")) return "bid";
  if (prompt.includes("You have the floor.")) return "speaking";
  return "provider_call";
}

function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "Unknown provider error");
  return message.replace(/Bearer\s+[^\s]+/gi, "Bearer [redacted]").slice(0, 300);
}

function errorCodeOf(error: unknown): string | undefined {
  const visited = new Set<unknown>();
  let current: unknown = error;
  while (current && !visited.has(current)) {
    visited.add(current);
    if (typeof current !== "object") break;
    const item = current as { code?: unknown; cause?: unknown };
    if (typeof item.code === "string") return item.code;
    current = item.cause;
  }
  return undefined;
}
