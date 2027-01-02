import { createHash, randomUUID } from "node:crypto";
import type { Express } from "express";
import { RunStore } from "../store/runStore.js";
import type { CouncilEvent } from "../core/schemas.js";
import { classifyCouncilInput, type RouteDecision } from "./router.js";
import { CouncilLoop } from "./session.js";
import { isBranchSource, type BranchSource, type JudgeDialogueLine, type LoopSnapshot, type SeatSpeaker, type Turn } from "./types.js";
import type { ConversationalBlackboard, ConversationalCouncilWorkspace } from "../intelligence/collaborationFabricContracts.js";

const idleSnapshot: LoopSnapshot = {
  status: "idle",
  question: "",
  transcript: [],
  pendingBids: [],
  log: [],
  activeSeat: null
};

export class CouncilLoopHost {
  private loop: CouncilLoop | null = null;
  private runId: string | null = null;
  private routing: RouteDecision | null = null;
  private held: LoopSnapshot | null = null;

  constructor(
    private readonly createSpeaker: () => SeatSpeaker,
    private readonly store?: RunStore,
    private readonly blackboard?: ConversationalBlackboard
  ) {}

  snapshot(): LoopSnapshot {
    const base = this.loop?.snapshot() ?? this.held ?? idleSnapshot;
    return this.routing ? { ...base, routing: this.routing } : base;
  }

  async conversationalWorkspace(runId: string): Promise<ConversationalCouncilWorkspace> {
    if (!this.blackboard) throw namedError("The conversational Blackboard is unavailable.", "WorkspaceError");
    return this.blackboard.readConversationalWorkspace({ runId });
  }

  async publicSnapshot(snapshot: LoopSnapshot = this.snapshot()): Promise<Record<string, unknown>> {
    if (!snapshot.runId) return projectPublicLoopSnapshot(snapshot);
    if (!this.blackboard) throw namedError("The conversational Blackboard is unavailable.", "WorkspaceError");
    const workspace = await this.blackboard.readConversationalWorkspace({ runId: snapshot.runId });
    return projectPublicLoopSnapshot(snapshot, workspace);
  }

  reset(): LoopSnapshot {
    this.loop?.abandon();
    this.loop = null;
    this.runId = null;
    this.routing = null;
    this.held = null;
    return idleSnapshot;
  }

  recoverableRuns(): Array<{ runId: string; question: string; updatedAt: string; checkpointSeq: number }> {
    if (!this.store || (this.loop && (this.loop.status === "running" || this.loop.status === "paused"))) return [];
    return this.store.listRuns().flatMap((run) => {
      const terminal = run.events.some((event) =>
        event.type === "council.loop.completed" || event.type === "council.loop.failed");
      const checkpoint = [...run.events].reverse().find((event) => event.type === "council.loop.checkpoint");
      const started = run.events.some((event) => event.type === "council.loop.started");
      if (run.status !== "running" || terminal || !started || !checkpoint) return [];
      return [{
        runId: run.runId,
        question: run.request.question,
        updatedAt: run.updatedAt,
        checkpointSeq: checkpoint.seq
      }];
    });
  }

  async recover(runId: string): Promise<LoopSnapshot> {
    if (!this.store) throw namedError("RunStore recovery is unavailable.", "RecoveryError");
    if (this.loop && (this.loop.status === "running" || this.loop.status === "paused")) {
      throw namedError("Another Counsil session is already active.", "BusyError");
    }
    const run = await this.store.readRun(runId);
    if (!run || run.status !== "running" ||
        run.events.some((event) => event.type === "council.loop.completed" || event.type === "council.loop.failed")) {
      throw namedError("This Council run is not recoverable.", "RecoveryError");
    }
    const checkpoint = [...run.events].reverse().find((event) => event.type === "council.loop.checkpoint");
    const checkpointSnapshot = checkpoint?.payload.snapshot as Partial<LoopSnapshot> | undefined;
    const assignmentEvent = [...run.events].reverse().find((event) =>
      event.type === "collaboration.council.provider.assignments.recorded");
    const recoveredAssignments = assignmentEvent && Array.isArray(assignmentEvent.payload.assignments)
      ? assignmentEvent.payload.assignments as LoopSnapshot["providerAssignments"]
      : checkpointSnapshot?.providerAssignments;
    if (!checkpoint || !checkpointSnapshot || typeof checkpointSnapshot.question !== "string") {
      throw namedError("The run has no valid recovery checkpoint.", "RecoveryError");
    }
    const retainedLog = checkpoint.payload.retainedLog;
    const hasEventSourcedOrchestration = Array.isArray(retainedLog);
    if (!hasEventSourcedOrchestration &&
        (!Array.isArray(checkpointSnapshot.pendingBids) || !Array.isArray(checkpointSnapshot.log))) {
      throw namedError("The run has no valid recovery checkpoint.", "RecoveryError");
    }
    let snapshot = {
      ...checkpointSnapshot,
      providerAssignments: recoveredAssignments,
      pendingBids: checkpointSnapshot.pendingBids ?? [],
      log: checkpointSnapshot.log ?? []
    } as LoopSnapshot;
    if (hasEventSourcedOrchestration) {
      const indexedLog = new Map<number, import("./types.js").LoopLogEntry>();
      for (const item of retainedLog as Array<{ index: number; entry: import("./types.js").LoopLogEntry }>) {
        if (Number.isInteger(item.index) && item.index >= 0 && item.entry) indexedLog.set(item.index, item.entry);
      }
      let pendingBids: import("./types.js").Bid[] = [];
      let round: Turn[] = [];
      let replayedBlackboard: import("./types.js").BlackboardEntry[] = [];
      let hasBlackboardEvents = false;
      const failedSeats = new Set<import("./types.js").CouncilLoopSeat>();
      for (const event of run.events) {
        if (event.type === "council.loop.judge.branch.lifecycle") {
          const status = event.payload.status;
          const objective = event.payload.objective;
          const reason = event.payload.reason;
          if ((status === "pending_confirmation" || status === "confirmed" || status === "rejected")
            && typeof objective === "string" && typeof reason === "string") {
            const branchSource: BranchSource = isBranchSource(event.payload.branchSource)
              ? event.payload.branchSource
              : event.payload.source === "judge_recommendation"
                ? "judge"
                : snapshot.judgeBranch?.source ?? (isBranchSource(event.payload.seat) ? event.payload.seat : "judge");
            snapshot = { ...snapshot, judgeBranch: { status, objective, reason, source: branchSource } };
          }
        }
        if (event.type === "council.loop.blackboard.entry.recorded") {
          hasBlackboardEvents = true;
          const entry = event.payload.entry as import("./types.js").BlackboardEntry;
          const replayed = { ...entry, references: [...entry.references] };
          const existingIndex = replayedBlackboard.findIndex((item) => item.id === replayed.id);
          if (existingIndex >= 0) replayedBlackboard[existingIndex] = replayed;
          else replayedBlackboard.push(replayed);
        }
        if (event.type === "collaboration.council.orchestration.round.reset") {
          round = [];
        } else if (event.type === "council.loop.turn.recorded" && event.payload.turn && typeof event.payload.turn === "object") {
          round.push({ ...(event.payload.turn as Turn) });
        } else if (event.type === "collaboration.conversation.turn.recorded") {
          const actor = event.payload.actorId;
          const seat = actor === "gpt" ? "model_a" : actor === "claude" ? "model_b" : actor === "grok" ? "model_c" : actor === "user" ? "user" : null;
          if (seat) round.push({
            id: event.payload.turnId as string,
            seat,
            text: event.payload.text as string,
            stance: event.payload.stance as string,
            confidence: event.payload.confidence as number,
            move: event.payload.move as Turn["move"],
            replyTo: event.payload.replyTo as string,
            ...(typeof event.payload.urgency === "number" ? { urgency: event.payload.urgency } : {})
          });
        }
        if (event.type === "council.loop.seat.failed" &&
            (event.payload.seat === "model_a" || event.payload.seat === "model_b" || event.payload.seat === "model_c")) {
          failedSeats.add(event.payload.seat);
        } else if (event.type === "council.loop.seat.completed" &&
                   (event.payload.seat === "model_a" || event.payload.seat === "model_b" || event.payload.seat === "model_c")) {
          failedSeats.delete(event.payload.seat);
        }
        if (event.type === "collaboration.council.orchestration.bids.recorded") {
          const bids = event.payload.bids as import("./types.js").Bid[];
          const indexes = event.payload.logIndexes as number[];
          bids.forEach((bid, index) => {
            pendingBids.push({ ...bid });
            indexedLog.set(indexes[index]!, { kind: "bid", bid: { ...bid } });
          });
        } else if (event.type === "collaboration.council.orchestration.preference.recorded") {
          const preferredSeat = event.payload.preferredSeat;
          snapshot = { ...snapshot, preferredNextSeat:
            preferredSeat === "model_a" || preferredSeat === "model_b" || preferredSeat === "model_c"
              ? preferredSeat : null };
        } else if (event.type === "collaboration.council.orchestration.selection.recorded") {
          snapshot = { ...snapshot, preferredNextSeat: null };
          const bid = event.payload.bid as import("./types.js").Bid;
          indexedLog.set(event.payload.logIndex as number, {
            kind: "selection",
            bid: { ...bid },
            reason: event.payload.reason as string,
            protocolAssigned: event.payload.protocolAssigned as boolean
          });
          pendingBids = pendingBids.filter((item) =>
            !(item.seat === bid.seat && item.move === bid.move && item.replyTo === bid.replyTo));
        } else if (event.type === "council.loop.user.interjected" ||
                   event.type === "collaboration.conversation.turn.recorded" ||
                   event.type === "council.loop.turn.recorded") {
          pendingBids = [];
        }
      }
      snapshot = {
        ...snapshot,
        round,
        pendingBids,
        ...(hasBlackboardEvents ? { blackboard: replayedBlackboard } : {}),
        failedSeats: [...failedSeats],
        log: [...indexedLog.entries()].sort(([left], [right]) => left - right).map(([, entry]) => entry)
      };
    }
    if (this.blackboard) {
      const workspace = await this.blackboard.readConversationalWorkspace({ runId });
      const savedCursor = checkpoint.payload.canonicalCursor as { seq?: number } | undefined;
      if (typeof savedCursor?.seq === "number" && workspace.cursor.seq < savedCursor.seq) {
        throw namedError("Canonical conversation history is behind the recovery checkpoint.", "RecoveryError");
      }
      const seatByActor = { gpt: "model_a", claude: "model_b", grok: "model_c" } as const;
      const canonicalTurns: Turn[] = workspace.turns.map((turn) => ({
        id: turn.turnId,
        seat: turn.actorId === "user" ? "user" : seatByActor[turn.actorId],
        text: turn.text,
        stance: turn.stance,
        confidence: turn.confidence,
        move: turn.move,
        replyTo: turn.replyTo,
        ...(turn.urgency !== null ? { urgency: turn.urgency } : {})
      }));
      const canonicalDialogue: JudgeDialogueLine[] = workspace.dialogue.map((line) => ({
        id: line.dialogueId,
        role: line.actorId,
        text: line.text,
        afterTurnId: line.afterTurnId
      }));
      const seatPrivateNotes = await Promise.all((["gpt", "claude", "grok"] as const).map((seatId) =>
        this.blackboard!.readSeatPrivateNotes({ runId, seatId, requesterSeatId: seatId })
      ));
      const scratch: Record<string, string> = {};
      const runtimeSeatByActor = { gpt: "model_a", claude: "model_b", grok: "model_c" } as const;
      for (let index = 0; index < seatPrivateNotes.length; index += 1) {
        const latestScratch = seatPrivateNotes[index]?.filter((note) => note.kind === "scratch").at(-1);
        const seatId = (["gpt", "claude", "grok"] as const)[index]!;
        if (latestScratch) scratch[runtimeSeatByActor[seatId]] = latestScratch.body;
      }
      const judgePrivateNotes = await this.blackboard.readJudgePrivateNotes({ runId, access: "judge_audit" });
      const judgeDecisions = await this.blackboard.readJudgeDecisions({ runId, access: "judge_audit" });
      snapshot = {
        ...snapshot,
        transcript: canonicalTurns.length ? canonicalTurns : (snapshot.transcript ?? []),
        dialogue: canonicalDialogue.length ? canonicalDialogue : (snapshot.dialogue ?? []),
        scratch,
        judgeNotes: judgePrivateNotes.map((note) => note.body),
        ...(judgeDecisions.length ? { judgeDecision: judgeDecisions[judgeDecisions.length - 1]!.decision } : {})
      };
    } else if (!Array.isArray(snapshot.transcript)) {
      throw namedError("The legacy run has no transcript recovery data.", "RecoveryError");
    }
    const loop = new CouncilLoop(this.createSpeaker(), runId, async (type, payload) => {
      if (type === "council.loop.turn.recorded" && this.blackboard) {
        await this.appendCanonicalTurn(runId, payload.turn as Turn);
        return;
      }
      if (type === "council.loop.dialogue.recorded" && this.blackboard) {
        await this.appendCanonicalDialogue(runId, payload.dialogue as JudgeDialogueLine);
        return;
      }
      if (type === "collaboration.council.provider.call.recorded" && this.store) {
        await this.store.appendEvent(runId, {
          type: "collaboration.council.provider.call.recorded",
          payload
        });
        return;
      }
      if (type === "collaboration.council.orchestration.bids.recorded" && this.store) {
        await this.store.appendEvent(runId, {
          type: "collaboration.council.orchestration.bids.recorded",
          payload: { schemaVersion: 1, ...payload, recordedAt: new Date().toISOString() }
        });
        return;
      }
      if (type === "collaboration.council.orchestration.selection.recorded" && this.store) {
        await this.store.appendEvent(runId, {
          type: "collaboration.council.orchestration.selection.recorded",
          payload: { schemaVersion: 1, ...payload, recordedAt: new Date().toISOString() }
        });
        return;
      }
      if (type === "collaboration.council.orchestration.preference.recorded" && this.store) {
        await this.store.appendEvent(runId, {
          type: "collaboration.council.orchestration.preference.recorded",
          payload: { schemaVersion: 1, ...payload, recordedAt: new Date().toISOString() }
        });
        return;
      }
      if (type === "council.loop.blackboard.entry.recorded" && this.store) {
        await this.store.appendEvent(runId, {
          type: "council.loop.blackboard.entry.recorded",
          payload: { schemaVersion: 1, ...payload, recordedAt: new Date().toISOString() }
        });
        return;
      }
      if (type === "council.loop.judge.decision") {
        const decision = payload.decision;
        const source = payload.source;
        if (this.blackboard && decision && (source === "deliberation_observer" || source === "user_aside")) {
          await this.blackboard.appendJudgeDecision({
            runId,
            record: { decision: decision as import("./judgeDecision.js").JudgeDecision, source }
          });
        } else if (this.store) {
          await this.store.appendEvent(runId, { type: type as CouncilEvent["type"], payload });
        }
        return;
      }
      if (type === "council.loop.checkpoint" && this.blackboard) {
        await this.appendRuntimeCheckpoint(runId, payload.snapshot as LoopSnapshot);
        return;
      }
      await this.store!.appendEvent(runId, { type: type as CouncilEvent["type"], payload });
      if (type === "council.loop.failed") {
        await this.store!.setStatus(runId, "failed", typeof payload.message === "string" ? payload.message : "Council supervisory failure.");
      }
    }, snapshot);
    this.loop = loop;
    this.runId = runId;
    await this.store.appendEvent(runId, {
      type: "council.loop.recovered",
      payload: { checkpointSeq: checkpoint.seq, resumedAt: new Date().toISOString() }
    });
    await this.appendRuntimeCheckpoint(runId, loop.snapshot());
    return loop.snapshot();
  }

  start(question: string, route?: "conversational" | "coding"): LoopSnapshot {
    const trimmed = question.trim();
    if (trimmed.length < 10) throw namedError("Write a question with at least 10 characters.", "ValidationError");
    if (this.loop?.status === "running" || this.loop?.status === "paused") {
      throw namedError("The counsil loop is already running or paused. Continue or recover it before starting another.", "BusyError");
    }

    const decision = classifyCouncilInput(trimmed);
    const lane = route ?? decision.lane;
    if (!route && decision.needsOverride) {
      this.loop = null;
      this.runId = null;
      this.routing = decision;
      this.held = {
        ...idleSnapshot,
        status: "review",
        question: trimmed,
        pauseReason: "Classification is low confidence. Choose the Council or the coding workspace."
      };
      return this.snapshot();
    }
    if (lane === "coding") {
      const payload = {
        question: trimmed,
        classification: decision,
        override: route ?? null,
        note: "Coding workspace is not built. Council flow stopped."
      };
      console.log(JSON.stringify({
        type: "routed_to_coding",
        ts: new Date().toISOString(),
        payload
      }));
      this.loop = null;
      this.runId = null;
      this.routing = { ...decision, lane: "coding", needsOverride: false };
      this.held = {
        ...idleSnapshot,
        status: "routed",
        question: trimmed,
        stopReason: "Routed to the coding workspace. Council flow stopped."
      };
      return this.snapshot();
    }

    this.held = null;
    this.routing = { ...decision, lane: "conversational", needsOverride: false };
    const speaker = this.createSpeaker();
    const run = this.store?.createRun({ question: trimmed, context: "", research: false, lens: "general" });
    const runId = run?.runId ?? randomUUID();
    this.runId = runId;
    const recordEvent = async (type: string, payload: Record<string, unknown>) => {
      if (type === "council.loop.turn.recorded" && this.blackboard) {
        await this.appendCanonicalTurn(runId, payload.turn as Turn);
        return;
      }
      if (type === "council.loop.dialogue.recorded" && this.blackboard) {
        await this.appendCanonicalDialogue(runId, payload.dialogue as JudgeDialogueLine);
        return;
      }
      if (type === "collaboration.council.provider.call.recorded" && this.store) {
        await this.store.appendEvent(runId, {
          type: "collaboration.council.provider.call.recorded",
          payload
        });
        return;
      }
      if (type === "collaboration.council.orchestration.bids.recorded" && this.store) {
        await this.store.appendEvent(runId, {
          type: "collaboration.council.orchestration.bids.recorded",
          payload: { schemaVersion: 1, ...payload, recordedAt: new Date().toISOString() }
        });
        return;
      }
      if (type === "collaboration.council.orchestration.selection.recorded" && this.store) {
        await this.store.appendEvent(runId, {
          type: "collaboration.council.orchestration.selection.recorded",
          payload: { schemaVersion: 1, ...payload, recordedAt: new Date().toISOString() }
        });
        return;
      }
      if (type === "collaboration.council.orchestration.preference.recorded" && this.store) {
        await this.store.appendEvent(runId, {
          type: "collaboration.council.orchestration.preference.recorded",
          payload: { schemaVersion: 1, ...payload, recordedAt: new Date().toISOString() }
        });
        return;
      }
      if (type === "council.loop.blackboard.entry.recorded" && this.store) {
        await this.store.appendEvent(runId, {
          type: "council.loop.blackboard.entry.recorded",
          payload: { schemaVersion: 1, ...payload, recordedAt: new Date().toISOString() }
        });
        return;
      }
      if (type === "council.loop.judge.decision") {
        const decision = payload.decision;
        const source = payload.source;
        if (this.blackboard && decision && (source === "deliberation_observer" || source === "user_aside")) {
          await this.blackboard.appendJudgeDecision({
            runId,
            record: { decision: decision as import("./judgeDecision.js").JudgeDecision, source }
          });
        } else if (this.store) {
          await this.store.appendEvent(runId, { type: type as CouncilEvent["type"], payload });
        }
        return;
      }
      if (type === "council.loop.checkpoint" && this.blackboard) {
        await this.appendRuntimeCheckpoint(runId, payload.snapshot as LoopSnapshot);
        return;
      }
      if (this.store) {
        if (type === "council.loop.started") {
          const { providerAssignments, ...publicStart } = payload;
          await this.store.appendEvent(runId, {
            type: "council.loop.started",
            payload: { ...publicStart, routing: this.routing }
          });
          if (Array.isArray(providerAssignments) && providerAssignments.length === 4) {
            await this.store.appendEvent(runId, {
              type: "collaboration.council.provider.assignments.recorded",
              payload: { schemaVersion: 1, assignments: providerAssignments, recordedAt: new Date().toISOString() }
            });
          }
          return;
        }
        await this.store.appendEvent(runId, { type: type as CouncilEvent["type"], payload });
        if (type === "council.loop.failed") {
          await this.store.setStatus(runId, "failed", typeof payload.message === "string" ? payload.message : "Council supervisory failure.");
        }
      }
    };
    const loop = new CouncilLoop(speaker, runId, recordEvent);
    this.loop = loop;
    loop.status = "running";
    if (this.store) void this.store.setStatus(runId, "running")
      .then(() => this.run(loop, runId, trimmed))
      .catch((error: unknown) => this.fail(loop, error, runId));
    else void this.run(loop, runId, trimmed);
    return this.snapshot();
  }

  interject(text: string): LoopSnapshot {
    const trimmed = text.trim();
    if (!trimmed) throw namedError("Write a message first.", "ValidationError");
    if (!this.loop || (this.loop.status !== "paused" && this.loop.status !== "running")) {
      throw namedError("The counsil loop is not active.", "BusyError");
    }
    const loop = this.loop;
    const pending = loop.receiveUser(trimmed);
    if (pending) void Promise.resolve(pending).then(() => this.settle(loop)).catch((error: unknown) => this.fail(loop, error));
    return loop.snapshot();
  }

  stop(): LoopSnapshot {
    if (!this.loop || (this.loop.status !== "paused" && this.loop.status !== "running")) {
      throw namedError("The counsil loop is not active.", "BusyError");
    }
    const loop = this.loop;
    loop.halt();
    if (this.store && this.runId) void this.store.setStatus(this.runId, "completed").catch(() => undefined);
    return loop.snapshot();
  }

  private async appendCanonicalTurn(runId: string, turn: Turn): Promise<void> {
    if (!this.blackboard) return;
    const actorId = turn.seat === "model_a" ? "gpt"
      : turn.seat === "model_b" ? "claude"
      : turn.seat === "model_c" ? "grok"
      : turn.seat;
    if (actorId !== "gpt" && actorId !== "claude" && actorId !== "grok" && actorId !== "user") {
      throw new Error(`Unknown conversational actor: ${turn.seat}`);
    }
    await this.blackboard.appendTurn({
      runId,
      turn: {
        turnId: turn.id,
        actorId,
        text: turn.text,
        stance: turn.stance,
        confidence: turn.confidence,
        move: turn.move,
        replyTo: turn.replyTo,
        urgency: turn.urgency ?? null,
        references: [turn.replyTo]
      }
    });
  }

  private async appendRuntimeCheckpoint(runId: string, snapshot: LoopSnapshot): Promise<void> {
    if (!this.store) throw namedError("RunStore checkpoint persistence is unavailable.", "RecoveryError");
    if (this.blackboard) await this.persistPrivateRuntimeNotes(runId, snapshot);
    const workspace = this.blackboard
      ? await this.blackboard.readConversationalWorkspace({ runId })
      : undefined;
    const retainedLog = snapshot.log.flatMap((entry, index) =>
      entry.kind === "bid" || entry.kind === "selection" ? [] : [{ index, entry }]);
    const {
      transcript: _transcript,
      dialogue: _dialogue,
      round: _round,
      scratch: _scratch,
      judgeNotes: _judgeNotes,
      judgeDecision: _judgeDecision,
      providerAssignments: _providerAssignments,
      pendingBids: _pendingBids,
      log: _log,
      theatrics: _theatrics,
      judgeMode: _judgeMode,
      activeSeat: _activeSeat,
      failedSeats: _failedSeats,
      liveLines: _liveLines,
      streamingText: _streamingText,
      ...runtimeState
    } = snapshot;
    await this.store.appendEvent(runId, {
      type: "council.loop.checkpoint",
      payload: {
        snapshot: runtimeState as unknown as Record<string, unknown>,
        retainedLog,
        ...(workspace ? { canonicalCursor: workspace.cursor } : {})
      }
    });
  }

  private async persistPrivateRuntimeNotes(runId: string, snapshot: LoopSnapshot): Promise<void> {
    if (!this.blackboard) return;
    const scopeId = "council-loop:" + runId;
    const createdAt = this.store?.getRun(runId)?.createdAt ?? new Date().toISOString();
    const seatByRuntime = { model_a: "gpt", model_b: "claude", model_c: "grok" } as const;
    for (const [runtimeSeat, body] of Object.entries(snapshot.scratch ?? {})) {
      if (typeof body !== "string" || !body.trim()) continue;
      if (!(runtimeSeat in seatByRuntime)) continue;
      const seatId = seatByRuntime[runtimeSeat as keyof typeof seatByRuntime];
      await this.blackboard.appendSeatPrivateNote({
        runId,
        note: {
          noteId: stablePrivateNoteId(runId, "seat:" + seatId, body),
          scopeId,
          seatId,
          kind: "scratch",
          body: body.slice(-1900),
          draft: null,
          createdAt
        }
      });
    }
    for (const [index, body] of (snapshot.judgeNotes ?? []).entries()) {
      if (!body.trim()) continue;
      await this.blackboard.appendJudgePrivateNote({
        runId,
        note: {
          noteId: stablePrivateNoteId(runId, "judge:" + index, body),
          scopeId,
          kind: "observation",
          body: body.slice(0, 1900),
          createdAt
        }
      });
    }
  }

  private async appendCanonicalDialogue(runId: string, line: JudgeDialogueLine): Promise<void> {
    if (!this.blackboard) return;
    await this.blackboard.appendDialogue({
      runId,
      dialogue: {
        dialogueId: line.id,
        actorId: line.role,
        text: line.text,
        afterTurnId: line.afterTurnId
      }
    });
  }

  private async run(loop: CouncilLoop, runId: string, question: string): Promise<void> {
    try {
      await loop.start(question);
      await this.settle(loop, runId);
    } catch (error) {
      this.fail(loop, error, runId);
    }
  }

  private async settle(loop: CouncilLoop, runId = this.runId ?? ""): Promise<void> {
    if (loop.status === "stopped" && this.store) await this.store.setStatus(runId, "completed");
  }

  private fail(loop: CouncilLoop, error: unknown, _runId = this.runId ?? ""): void {
    loop.fail(error);
  }
}

export function attachCouncilLoop(app: Express, host: CouncilLoopHost): void {
  app.get("/api/council-loop", async (_request, response) => {
    try {
      response.json(await host.publicSnapshot());
    } catch (error) {
      response.status(503).json({ message: error instanceof Error ? error.message : "The public Council snapshot is unavailable." });
    }
  });

  app.post("/api/council-loop/reset", async (_request, response) => {
    response.json(await host.publicSnapshot(host.reset()));
  });

  app.get("/api/council-loop/recoverable", (_request, response) => {
    response.json({ runs: host.recoverableRuns() });
  });

  app.get("/api/council-loop/:runId/workspace", async (request, response) => {
    try {
      response.json(await host.conversationalWorkspace(request.params.runId));
    } catch (error) {
      const unavailable = error instanceof Error && error.name === "WorkspaceError";
      response.status(unavailable ? 503 : 404).json({
        message: error instanceof Error ? error.message : "The conversational workspace could not be read."
      });
    }
  });

  app.post("/api/council-loop/:runId/recover", async (request, response) => {
    try {
      const snapshot = await host.recover(request.params.runId);
      response.json(await host.publicSnapshot(snapshot));
    } catch (error) {
      const busy = error instanceof Error && error.name === "BusyError";
      const invalid = error instanceof Error && error.name === "RecoveryError";
      response.status(busy ? 409 : invalid ? 404 : 400).json({
        message: error instanceof Error ? error.message : "The Council session could not be recovered."
      });
    }
  });

  app.post("/api/council-loop", async (request, response) => {
    try {
      const route = request.body?.route === "conversational" || request.body?.route === "coding"
        ? request.body.route
        : undefined;
      const snapshot = host.start(typeof request.body?.question === "string" ? request.body.question : "", route);
      response.status(202).json(await host.publicSnapshot(snapshot));
    } catch (error) {
      response.status(error instanceof Error && error.name === "BusyError" ? 409 : 400).json({
        message: error instanceof Error ? error.message : "The counsil loop could not start."
      });
    }
  });

  app.post("/api/council-loop/message", async (request, response) => {
    try {
      const snapshot = host.interject(typeof request.body?.text === "string" ? request.body.text : "");
      response.status(202).json(await host.publicSnapshot(snapshot));
    } catch (error) {
      const busy = error instanceof Error && error.name === "BusyError";
      response.status(busy ? 409 : 400).json({
        message: error instanceof Error ? error.message : "The message could not enter the counsil loop."
      });
    }
  });

  app.post("/api/council-loop/stop", async (_request, response) => {
    try {
      const snapshot = host.stop();
      response.status(202).json(await host.publicSnapshot(snapshot));
    } catch (error) {
      const busy = error instanceof Error && error.name === "BusyError";
      response.status(busy ? 409 : 400).json({
        message: error instanceof Error ? error.message : "The counsil loop could not be stopped."
      });
    }
  });
}

export function projectPublicLoopSnapshot(
  snapshot: LoopSnapshot,
  workspace?: ConversationalCouncilWorkspace
): Record<string, unknown> {
  const seatByActor = { gpt: "model_a", claude: "model_b", grok: "model_c" } as const;
  const canonicalTurns = (workspace?.turns ?? []).map((turn) => ({
    id: turn.turnId,
    seat: turn.actorId === "user" ? "user" : seatByActor[turn.actorId],
    text: turn.text,
    stance: turn.stance,
    confidence: turn.confidence,
    move: turn.move,
    replyTo: turn.replyTo,
    ...(turn.urgency !== null ? { urgency: turn.urgency } : {})
  }));
  const canonicalDialogue = (workspace?.dialogue ?? []).map((line) => ({
    id: line.dialogueId,
    role: line.actorId,
    text: line.text,
    afterTurnId: line.afterTurnId
  }));
  // Compatibility for runs created before canonical conversational events existed.
  const transcript = canonicalTurns.length || !snapshot.transcript.length ? canonicalTurns : snapshot.transcript;
  const dialogue = canonicalDialogue.length || !snapshot.dialogue?.length ? canonicalDialogue : snapshot.dialogue;

  return {
    status: snapshot.status,
    ...(snapshot.runId ? { runId: snapshot.runId } : {}),
    question: workspace?.objective ?? snapshot.question,
    transcript,
    dialogue,
    pendingBids: snapshot.pendingBids.map((bid) => ({ seat: bid.seat })),
    activeSeat: snapshot.activeSeat,
    ...(snapshot.failedSeats ? { failedSeats: [...snapshot.failedSeats] } : {}),
    ...(snapshot.liveLines ? { liveLines: snapshot.liveLines.map((line) => ({ ...line })) } : {}),
    ...(snapshot.streamingText ? { streamingText: snapshot.streamingText } : {}),
    ...(snapshot.judgeMode ? { judgeMode: snapshot.judgeMode } : {}),
    ...(snapshot.theatrics ? { theatrics: structuredClone(snapshot.theatrics) } : {}),
    ...(snapshot.routing ? { routing: structuredClone(snapshot.routing) } : {}),
    ...(snapshot.pauseReason ? { pauseReason: snapshot.pauseReason } : {}),
    ...(snapshot.stopReason ? { stopReason: snapshot.stopReason } : {}),
    ...(snapshot.report ? { report: snapshot.report } : {}),
    ...(snapshot.error ? { error: snapshot.error } : {}),
    log: []
  };
}

function namedError(message: string, name: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

function stablePrivateNoteId(runId: string, owner: string, body: string): string {
  return createHash("sha256").update(runId + "\\0" + owner + "\\0" + body).digest("hex");
}
