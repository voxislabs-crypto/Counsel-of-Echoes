import { z } from "zod";
import { councilSeatIds } from "../providers/seatBindings.js";
import {
  DeliberationStateController,
  replayDeliberationTrace,
  type ControllerEvent,
  type ControllerOptions,
  type DeliberationControllerState
} from "./deliberationController.js";
import {
  contextPlanSchema,
  seatPlanSchema,
  taskIntentSchema,
  type ContextPlan,
  type SeatPlan,
  type TaskIntent
} from "./contracts.js";
import {
  modePlanSchema,
  parentPermissionSchema,
  type ModePlan,
  type ParentModePermissions
} from "./deliberationModes.js";
import {
  executeConversationalRoundTable,
  prepareConversationalRoundTableRound,
  prepareModeExecution,
  type ModeExecutionInput,
  type RoundTableSeatExecutor,
  type RoundTableTurn
} from "./executionAdapters.js";

const sessionExecutionSchema = z.object({
  modePlan: modePlanSchema,
  intent: taskIntentSchema,
  seatPlan: seatPlanSchema,
  contextPlan: contextPlanSchema,
  question: z.string().trim().min(10).max(4000),
  context: z.string().max(12000).default(""),
  parentPermissions: parentPermissionSchema.prefault({})
}).strict();

const sessionTurnSchema = z.object({
  round: z.number().int().min(1).max(40),
  seatId: z.enum(councilSeatIds),
  stage: z.enum(["respond", "explore"]),
  content: z.string().trim().min(1).max(12000)
}).strict();

export const roundTableSessionSnapshotSchema = z.object({
  version: z.literal(1),
  sessionId: z.string().trim().min(1).max(120),
  execution: sessionExecutionSchema,
  controllerOptions: z.object({
    maxDurationMs: z.number().int().min(1000).max(7_200_000),
    maxEvents: z.number().int().min(10).max(500)
  }).strict(),
  controllerTrace: z.array(z.unknown()).max(500),
  turns: z.array(sessionTurnSchema).max(120),
  createdAtMs: z.number().int().nonnegative(),
  updatedAtMs: z.number().int().nonnegative()
}).strict().superRefine((snapshot, context) => {
  if (snapshot.updatedAtMs < snapshot.createdAtMs) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Session update time cannot precede creation time.", path: ["updatedAtMs"] });
  }
});

export type RoundTableSessionExecution = z.infer<typeof sessionExecutionSchema>;
export type RoundTableSessionTurn = z.infer<typeof sessionTurnSchema>;
export type RoundTableSessionSnapshot = z.infer<typeof roundTableSessionSnapshotSchema>;

export type RoundTableSessionPersistence = {
  save(snapshot: RoundTableSessionSnapshot): Promise<void>;
};

export type RoundTableSessionOptions = {
  controller?: ControllerOptions;
  now?: () => number;
  persistence?: RoundTableSessionPersistence;
};

export type RoundTableSessionStatus = {
  controller: DeliberationControllerState;
  awaitingUserDirection: boolean;
  turns: RoundTableSessionTurn[];
};

function toExecutionInput(input: RoundTableSessionExecution): ModeExecutionInput {
  return {
    modePlan: input.modePlan,
    intent: input.intent,
    seatPlan: input.seatPlan,
    contextPlan: input.contextPlan,
    question: input.question,
    context: input.context,
    parentPermissions: input.parentPermissions
  };
}

function asRoundTableTurn(turn: RoundTableSessionTurn): RoundTableTurn {
  return { seatId: turn.seatId, stage: turn.stage, content: turn.content };
}

export class RoundTableSessionManager {
  private readonly execution: RoundTableSessionExecution;
  private readonly controller: DeliberationStateController;
  private readonly now: () => number;
  private readonly persistence?: RoundTableSessionPersistence;
  private readonly controllerOptions: { maxDurationMs: number; maxEvents: number };
  private readonly createdAtMs: number;
  private updatedAtMs: number;
  private turns: RoundTableSessionTurn[];
  private inFlight: Promise<unknown> | null = null;
  private activeAbort: AbortController | null = null;

  private constructor(input: {
    sessionId: string;
    execution: RoundTableSessionExecution;
    executor: RoundTableSeatExecutor;
    options?: RoundTableSessionOptions;
    restored?: {
      controllerTrace: ControllerEvent[];
      turns: RoundTableSessionTurn[];
      createdAtMs: number;
      updatedAtMs: number;
    };
  }) {
    this.execution = sessionExecutionSchema.parse(input.execution);
    const prepared = prepareModeExecution(toExecutionInput(this.execution));
    if (prepared.kind !== "conversational_round_table") {
      throw new Error("Round Table Session Manager only supports Conversational Round Table mode.");
    }
    this.now = input.options?.now ?? Date.now;
    this.persistence = input.options?.persistence;
    this.controllerOptions = {
      maxDurationMs: input.options?.controller?.maxDurationMs ?? 30 * 60 * 1000,
      maxEvents: input.options?.controller?.maxEvents ?? 500
    };
    this.createdAtMs = input.restored?.createdAtMs ?? this.validNow();
    this.updatedAtMs = input.restored?.updatedAtMs ?? this.createdAtMs;
    this.turns = (input.restored?.turns ?? []).map((turn) => sessionTurnSchema.parse(turn));
    this.controller = new DeliberationStateController({
      runId: input.sessionId,
      modePlan: this.execution.modePlan,
      options: this.controllerOptions,
      ...(input.restored ? { initialTrace: input.restored.controllerTrace } : {})
    });
    this.validateTranscriptAgainstTrace();
    this.executor = input.executor;
  }

  private readonly executor: RoundTableSeatExecutor;

  static create(input: {
    sessionId: string;
    execution: ModeExecutionInput;
    executor: RoundTableSeatExecutor;
    options?: RoundTableSessionOptions;
  }): RoundTableSessionManager {
    const prepared = prepareModeExecution(input.execution);
    if (prepared.kind !== "conversational_round_table") {
      throw new Error("Session creation requires a resolved Conversational Round Table mode.");
    }
    const execution = sessionExecutionSchema.parse({
      modePlan: input.execution.modePlan,
      intent: input.execution.intent,
      seatPlan: input.execution.seatPlan,
      contextPlan: input.execution.contextPlan,
      question: input.execution.question,
      context: input.execution.context ?? "",
      parentPermissions: input.execution.parentPermissions ?? {}
    });
    return new RoundTableSessionManager({
      sessionId: input.sessionId,
      execution,
      executor: input.executor,
      options: input.options
    });
  }

  static restore(input: {
    snapshot: RoundTableSessionSnapshot;
    executor: RoundTableSeatExecutor;
    options?: Omit<RoundTableSessionOptions, "controller">;
  }): RoundTableSessionManager {
    const snapshot = roundTableSessionSnapshotSchema.parse(input.snapshot);
    const trace = snapshot.controllerTrace.map((event) => event as ControllerEvent);
    replayDeliberationTrace({
      runId: snapshot.sessionId,
      modePlan: snapshot.execution.modePlan,
      events: trace,
      options: snapshot.controllerOptions
    });
    return new RoundTableSessionManager({
      sessionId: snapshot.sessionId,
      execution: snapshot.execution,
      executor: input.executor,
      options: { ...input.options, controller: snapshot.controllerOptions },
      restored: {
        controllerTrace: trace,
        turns: snapshot.turns,
        createdAtMs: snapshot.createdAtMs,
        updatedAtMs: snapshot.updatedAtMs
      }
    });
  }

  status(): RoundTableSessionStatus {
    const controller = this.controller.snapshot();
    return {
      controller,
      awaitingUserDirection: controller.status === "running" && controller.currentStage === "soft_close",
      turns: this.turns.map((turn) => ({ ...turn }))
    };
  }

  snapshot(): RoundTableSessionSnapshot {
    return roundTableSessionSnapshotSchema.parse({
      version: 1,
      sessionId: this.controller.snapshot().runId,
      execution: structuredClone(this.execution),
      controllerOptions: this.controllerOptions,
      controllerTrace: this.controller.trace(),
      turns: this.turns.map((turn) => ({ ...turn })),
      createdAtMs: this.createdAtMs,
      updatedAtMs: this.updatedAtMs
    });
  }

  async start(): Promise<RoundTableSessionSnapshot> {
    if (!this.inFlight) this.activeAbort = new AbortController();
    return this.exclusive(async () => {
      const started = this.controller.start(this.validNow());
      this.requireAccepted(started.accepted, started.reason);
      const entered = this.controller.transition({
        targetStage: "respond",
        source: "controller",
        reason: "Initial orientation complete; begin the first conversational round.",
        nowMs: this.validNow()
      });
      this.requireAccepted(entered.accepted, entered.reason);
      await this.persist();
      await this.executeCurrentStage();
      return this.snapshot();
    });
  }

  async continueByUser(stage: "respond" | "explore"): Promise<RoundTableSessionSnapshot> {
    if (!this.inFlight) this.activeAbort = new AbortController();
    return this.exclusive(async () => {
      const current = this.controller.snapshot();
      if (current.status !== "running" || current.currentStage !== "soft_close") {
        throw new Error("User continuation is only accepted while the session is paused at soft-close.");
      }
      const transition = this.controller.transition({
        targetStage: stage,
        source: "user",
        reason: "User explicitly directed the session to continue.",
        nowMs: this.validNow()
      });
      this.requireAccepted(transition.accepted, transition.reason);
      await this.persist();
      await this.executeCurrentStage();
      return this.snapshot();
    });
  }

  async close(reason = "User closed the discussion."): Promise<RoundTableSessionSnapshot> {
    return this.exclusive(async () => {
      const current = this.controller.snapshot();
      if (current.status !== "running" || !current.currentStage) {
        throw new Error("Only a running session can be closed.");
      }
      const transition = this.controller.transition({
        targetStage: "close",
        source: "user",
        reason,
        nowMs: this.validNow()
      });
      this.requireAccepted(transition.accepted, transition.reason);
      await this.persist();
      return this.snapshot();
    });
  }

  async cancel(reason = "Cancelled by user."): Promise<RoundTableSessionSnapshot> {
    if (this.inFlight) {
      this.activeAbort?.abort(reason);
      await this.inFlight.catch(() => undefined);
      return this.snapshot();
    }
    return this.exclusive(async () => {
      const result = this.controller.cancel({ reason, nowMs: this.validNow() });
      this.requireAccepted(result.accepted, result.reason);
      await this.persist();
      return this.snapshot();
    });
  }

  private async executeCurrentStage(): Promise<void> {
    const state = this.controller.snapshot();
    if (state.status !== "running" || (state.currentStage !== "respond" && state.currentStage !== "explore")) {
      throw new Error("The session is not positioned at an executable conversational stage.");
    }
    const stage = state.currentStage;
    const prepared = prepareConversationalRoundTableRound(
      toExecutionInput(this.execution),
      stage,
      state.round,
      this.turns.map(asRoundTableTurn)
    );
    const abort = this.activeAbort ?? new AbortController();
    this.activeAbort = abort;
    try {
      if (abort.signal.aborted) throw abortError();
      await executeConversationalRoundTable(prepared, async (seatId, input) => {
        if (abort.signal.aborted) throw abortError();
        const content = await this.executor(seatId, { ...input, signal: abort.signal });
        if (abort.signal.aborted) throw abortError();
        const normalized = content.trim();
        if (!normalized || normalized.length > state.maxOutputCharsPerSeat) {
          throw new Error(`Seat ${seatId} returned empty output or exceeded the session output budget.`);
        }
        const recordedAt = this.validNow();
        const recorded = this.controller.recordOutput({
          seatId,
          chars: normalized.length,
          nowMs: recordedAt
        });
        this.requireAccepted(recorded.accepted, recorded.reason);
        this.turns.push({ round: state.round, seatId, stage, content: normalized });
        await this.persist();
        return normalized;
      }, { signal: abort.signal });

      if (abort.signal.aborted) throw abortError();
      const paused = this.controller.transition({
        targetStage: "soft_close",
        source: "controller",
        reason: "Conversational stage complete; awaiting explicit user direction.",
        nowMs: this.validNow()
      });
      this.requireAccepted(paused.accepted, paused.reason);
      await this.persist();
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Unknown seat execution failure.";
      const current = this.controller.snapshot();
      if (current.status === "running") {
        const nowMs = this.validNow();
        const terminal = abort.signal.aborted
          ? this.controller.cancel({ reason: "Cancelled by user.", nowMs })
          : this.controller.failRun({ reason: reason.slice(0, 500), nowMs });
        this.requireAccepted(terminal.accepted, terminal.reason);
      }
      await this.persist();
    } finally {
      this.activeAbort = null;
    }
  }

  private validateTranscriptAgainstTrace(): void {
    const state = replayDeliberationTrace({
      runId: this.controller.snapshot().runId,
      modePlan: this.execution.modePlan,
      events: this.controller.trace(),
      options: this.controllerOptions
    });
    const outputEvents = this.controller.trace().filter((event) => event.type === "output.recorded");
    if (outputEvents.length !== this.turns.length) {
      throw new Error("Session transcript does not match the controller's recorded output count.");
    }
    for (let index = 0; index < this.turns.length; index++) {
      const turn = this.turns[index]!;
      const event = outputEvents[index]!;
      if (event.seatId !== turn.seatId || event.stage !== turn.stage ||
          event.round !== turn.round || event.chars !== turn.content.length) {
        throw new Error("Session transcript content, ordering, or accounting does not match its controller trace.");
      }
    }
    if (state.eventCount !== this.controller.snapshot().eventCount) {
      throw new Error("Session controller trace failed replay validation.");
    }
  }

  private async persist(): Promise<void> {
    this.updatedAtMs = this.validNow();
    if (this.persistence) await this.persistence.save(this.snapshot());
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (this.inFlight) throw new Error("Another session operation is already in progress.");
    const task = Promise.resolve().then(operation);
    this.inFlight = task;
    try {
      return await task as T;
    } finally {
      this.inFlight = null;
      this.activeAbort = null;
    }
  }

  private validNow(): number {
    const value = this.now();
    if (!Number.isSafeInteger(value) || value < 0) throw new Error("Session clock must return a nonnegative safe integer timestamp.");
    return value;
  }

  private requireAccepted(accepted: boolean, reason: string): void {
    if (!accepted) throw new Error(reason);
  }
}

function abortError(): Error {
  const error = new Error("Round-table session cancelled.");
  error.name = "AbortError";
  return error;
}
