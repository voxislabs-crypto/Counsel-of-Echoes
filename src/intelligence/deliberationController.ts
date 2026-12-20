import { z } from "zod";
import { councilSeatIds } from "../providers/seatBindings.js";
import { deliberationModeIdSchema, deliberationStages, modePlanSchema, type DeliberationStage, type ModePlan } from "./deliberationModes.js";

export const controllerStatuses = ["ready", "running", "closed", "cancelled", "budget_exhausted", "failed"] as const;
export const transitionSources = ["user", "moderator", "controller"] as const;

const boundedText = (max: number) => z.string().trim().min(1).max(max);

export const moderatorRecommendationSchema = z.object({
  targetStage: z.enum(deliberationStages),
  reason: boundedText(500),
  confidence: z.number().min(0).max(1),
  signal: z.enum(["progress", "unresolved_challenge", "repetition", "natural_pause", "new_question"])
}).strict();

export const controllerEventSchema = z.object({
  seq: z.number().int().nonnegative(),
  eventId: boundedText(120),
  type: z.enum([
    "run.started",
    "stage.entered",
    "stage.transitioned",
    "transition.rejected",
    "output.recorded",
    "run.closed",
    "run.cancelled",
    "run.budget_exhausted",
    "run.deadline_exceeded",
    "run.failed"
  ]),
  atMs: z.number().int().nonnegative(),
  stage: z.enum(deliberationStages).nullable(),
  fromStage: z.enum(deliberationStages).nullable(),
  toStage: z.enum(deliberationStages).nullable(),
  round: z.number().int().nonnegative(),
  source: z.enum(transitionSources).nullable(),
  reason: z.string().max(500),
  seatId: z.enum(councilSeatIds).nullable(),
  chars: z.number().int().nonnegative()
}).strict();

export const deliberationControllerStateSchema = z.object({
  runId: boundedText(120),
  modeId: deliberationModeIdSchema,
  modeVersion: boundedText(20),
  taskId: boundedText(120),
  status: z.enum(controllerStatuses),
  currentStage: z.enum(deliberationStages).nullable(),
  round: z.number().int().nonnegative().max(40),
  maxRounds: z.number().int().min(1).max(40),
  maxOutputCharsPerSeat: z.number().int().min(100).max(12000),
  maxTotalOutputChars: z.number().int().positive(),
  consumedOutputChars: z.number().int().nonnegative(),
  currentRoundSeatOutputChars: z.record(z.enum(councilSeatIds), z.number().int().nonnegative()),
  startedAtMs: z.number().int().nonnegative().nullable(),
  deadlineAtMs: z.number().int().nonnegative().nullable(),
  eventCount: z.number().int().nonnegative(),
  terminalReason: z.string().max(500).nullable()
}).strict();

export type ModeratorRecommendation = z.infer<typeof moderatorRecommendationSchema>;
export type ControllerEvent = z.infer<typeof controllerEventSchema>;
export type DeliberationControllerState = z.infer<typeof deliberationControllerStateSchema>;
export type TransitionSource = (typeof transitionSources)[number];

export type ControllerActionResult = {
  accepted: boolean;
  reason: string;
  state: DeliberationControllerState;
};

export type ControllerOptions = {
  maxDurationMs?: number;
  maxEvents?: number;
};

const MAX_DURATION_MS = 2 * 60 * 60 * 1000;
const DEFAULT_DURATION_MS = 30 * 60 * 1000;
const MAX_EVENTS = 500;

const TRANSITIONS: Record<ModePlan["modeId"], Partial<Record<DeliberationStage, DeliberationStage[]>>> = {
  conversational_round_table: {
    orient: ["respond", "close"],
    respond: ["explore", "soft_close", "close"],
    explore: ["respond", "soft_close", "close"],
    soft_close: ["respond", "explore", "close"]
  },
  engineering_council: {
    orient: ["independent", "close"],
    independent: ["respond", "close"],
    respond: ["challenge", "reconcile", "close"],
    challenge: ["rebut", "reconcile", "close"],
    rebut: ["challenge", "reconcile", "close"],
    reconcile: ["synthesize", "close"],
    synthesize: ["close"]
  },
  voxis_reflection: {
    orient: ["independent", "close"],
    independent: ["challenge", "close"],
    challenge: ["reconcile", "close"],
    reconcile: ["synthesize", "close"],
    synthesize: ["close"]
  },
  research_deliberation: {
    orient: ["independent", "close"],
    independent: ["respond", "close"],
    respond: ["challenge", "reconcile", "close"],
    challenge: ["rebut", "reconcile", "close"],
    rebut: ["challenge", "reconcile", "close"],
    reconcile: ["synthesize", "close"],
    synthesize: ["close"]
  }
};

function zeroSeatOutput(): Record<(typeof councilSeatIds)[number], number> {
  return { gpt: 0, claude: 0, grok: 0 };
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class DeliberationStateController {
  private readonly plan: ModePlan;
  private readonly maxDurationMs: number;
  private readonly maxEvents: number;
  private state: DeliberationControllerState;
  private readonly events: ControllerEvent[] = [];

  constructor(input: {
    runId: string;
    modePlan: ModePlan;
    options?: ControllerOptions;
    initialTrace?: ControllerEvent[];
  }) {
    this.plan = modePlanSchema.parse(input.modePlan);
    validateStagePlan(this.plan);
    if (!input.runId.trim() || input.runId.length > 120) throw new Error("runId must contain 1-120 characters.");
    this.maxDurationMs = boundedInteger(input.options?.maxDurationMs ?? DEFAULT_DURATION_MS, 1000, MAX_DURATION_MS, "maxDurationMs");
    this.maxEvents = boundedInteger(input.options?.maxEvents ?? MAX_EVENTS, 10, MAX_EVENTS, "maxEvents");
    this.state = deliberationControllerStateSchema.parse({
      runId: input.runId,
      modeId: this.plan.modeId,
      modeVersion: this.plan.modeVersion,
      taskId: this.plan.taskId,
      status: "ready",
      currentStage: null,
      round: 0,
      maxRounds: this.plan.roundPolicy.maxRounds,
      maxOutputCharsPerSeat: this.plan.roundPolicy.maxOutputCharsPerSeat,
      maxTotalOutputChars: this.plan.roundPolicy.maxRounds * this.plan.roundPolicy.maxOutputCharsPerSeat * councilSeatIds.length,
      consumedOutputChars: 0,
      currentRoundSeatOutputChars: zeroSeatOutput(),
      startedAtMs: null,
      deadlineAtMs: null,
      eventCount: 0,
      terminalReason: null
    });
    if (input.initialTrace) {
      const restored = replayDeliberationTrace({
        runId: input.runId,
        modePlan: this.plan,
        events: input.initialTrace,
        options: { maxDurationMs: this.maxDurationMs, maxEvents: this.maxEvents }
      });
      this.state = restored;
      this.events.push(...input.initialTrace.map(clone));
    }
  }

  snapshot(): DeliberationControllerState {
    return clone(this.state);
  }

  trace(afterSeq = -1): ControllerEvent[] {
    if (!Number.isInteger(afterSeq) || afterSeq < -1) throw new Error("afterSeq must be an integer greater than or equal to -1.");
    return this.events.filter((event) => event.seq > afterSeq).map(clone);
  }

  start(nowMs: number): ControllerActionResult {
    if (this.state.status !== "ready") return this.reject("A run can only be started once.", nowMs, "controller");
    if (!validNow(nowMs) || nowMs > Number.MAX_SAFE_INTEGER - this.maxDurationMs) return this.reject("Invalid controller timestamp or deadline overflow.", 0, "controller");
    if (!this.ensureEventCapacity(2, nowMs)) return this.reject("Trace event budget reached.", nowMs, "controller");
    const firstStage = this.plan.stages[0];
    if (!firstStage) return this.fail("The mode has no initial stage.", nowMs);
    this.state = {
      ...this.state,
      status: "running",
      currentStage: firstStage,
      round: 1,
      startedAtMs: nowMs,
      deadlineAtMs: nowMs + this.maxDurationMs
    };
    this.appendEvent("run.started", nowMs, "controller", "Run started under the immutable mode plan.");
    this.appendEvent("stage.entered", nowMs, "controller", `Entered initial stage: ${firstStage}.`);
    return this.accept("Run started.", nowMs);
  }

  transition(input: {
    targetStage: DeliberationStage;
    source: TransitionSource;
    reason: string;
    nowMs: number;
  }): ControllerActionResult {
    if (this.state.status !== "running") return this.reject("Only a running deliberation can transition.", input.nowMs, input.source);
    if (!transitionSources.includes(input.source)) return this.reject("Invalid transition source.", input.nowMs, "controller");
    if (!deliberationStages.includes(input.targetStage)) return this.reject("Invalid target stage.", input.nowMs, "controller");
    if (typeof input.reason !== "string") return this.reject("Transition reason must be text.", input.nowMs, input.source);
    if (!this.validActionTime(input.nowMs)) return this.reject("Invalid or non-monotonic controller timestamp.", input.nowMs, input.source);
    if (this.checkDeadline(input.nowMs)) return this.reject("The run deadline has been reached.", input.nowMs, input.source);
    const reason = (typeof input.reason === "string" ? input.reason.trim() : "").slice(0, 500);
    if (!reason) return this.reject("A transition reason is required.", input.nowMs, input.source);
    if (!this.plan.stages.includes(input.targetStage)) return this.reject("Target stage is not part of this mode plan.", input.nowMs, input.source);

    const current = this.state.currentStage;
    if (!current) return this.fail("Running state has no current stage.", input.nowMs);
    const permitted = TRANSITIONS[this.plan.modeId][current] ?? [];
    if (!permitted.includes(input.targetStage)) {
      return this.reject(`Transition ${current} -> ${input.targetStage} is not allowed for this mode.`, input.nowMs, input.source);
    }
    if (input.source === "moderator" && current === "soft_close" && input.targetStage !== "close") {
      return this.reject("A moderator cannot continue a session after soft-close; user direction is required.", input.nowMs, input.source);
    }

    const startsNewRound = isRoundBoundary(current, input.targetStage);
    const nextRound = this.state.round + (startsNewRound ? 1 : 0);
    const requiredEvents = input.targetStage === "close" ? 3 : 2;
    if (!this.ensureEventCapacity(requiredEvents, input.nowMs)) return this.reject("Trace event budget reached.", input.nowMs, input.source);
    if (nextRound > this.state.maxRounds) {
      this.exhaust("Maximum deliberation rounds reached.", input.nowMs);
      return this.reject("Maximum deliberation rounds reached.", input.nowMs, input.source);
    }

    const previousStage = current;
    this.state = {
      ...this.state,
      currentStage: input.targetStage,
      round: nextRound,
      currentRoundSeatOutputChars: startsNewRound ? zeroSeatOutput() : this.state.currentRoundSeatOutputChars
    };
    this.appendEvent("stage.transitioned", input.nowMs, input.source, reason, null, 0, previousStage, input.targetStage);
    this.appendEvent("stage.entered", input.nowMs, input.source, `Entered stage: ${input.targetStage}.`);
    if (input.targetStage === "close") {
      this.state = { ...this.state, status: "closed", terminalReason: reason };
      this.appendEvent("run.closed", input.nowMs, input.source, reason);
    }
    return this.accept(`Transitioned to ${input.targetStage}.`, input.nowMs);
  }

  applyModeratorRecommendation(input: {
    recommendation: ModeratorRecommendation;
    nowMs: number;
  }): ControllerActionResult {
    const parsed = moderatorRecommendationSchema.safeParse(input.recommendation);
    if (!parsed.success) return this.reject("Moderator recommendation failed schema validation.", input.nowMs, "moderator");
    const recommendation = parsed.data;
    return this.transition({
      targetStage: recommendation.targetStage,
      source: "moderator",
      reason: `Moderator recommendation (${recommendation.signal}, confidence ${recommendation.confidence.toFixed(2)}): ${recommendation.reason}`,
      nowMs: input.nowMs
    });
  }

  recordOutput(input: {
    seatId: (typeof councilSeatIds)[number];
    chars: number;
    nowMs: number;
  }): ControllerActionResult {
    if (this.state.status !== "running") return this.reject("Output can only be recorded during a running deliberation.", input.nowMs, "controller");
    if (!councilSeatIds.includes(input.seatId)) return this.reject("Unknown deliberative seat.", input.nowMs, "controller");
    if (!this.validActionTime(input.nowMs)) return this.reject("Invalid or non-monotonic controller timestamp.", input.nowMs, "controller");
    if (this.checkDeadline(input.nowMs)) return this.reject("The run deadline has been reached.", input.nowMs, "controller");
    if (!Number.isInteger(input.chars) || input.chars < 1 || input.chars > this.state.maxOutputCharsPerSeat) {
      return this.reject("Output character count must be a positive integer within the per-seat hard limit.", input.nowMs, "controller");
    }
    if (!this.ensureEventCapacity(1, input.nowMs)) return this.reject("Trace event budget reached.", input.nowMs, "controller");
    const nextSeatChars = (this.state.currentRoundSeatOutputChars[input.seatId] ?? 0) + input.chars;
    if (nextSeatChars > this.state.maxOutputCharsPerSeat) {
      this.exhaust(`Seat ${input.seatId} exceeded its per-round output budget.`, input.nowMs);
      return this.reject("Per-seat output budget exceeded.", input.nowMs, "controller");
    }
    if (this.state.consumedOutputChars + input.chars > this.state.maxTotalOutputChars) {
      this.exhaust("Total deliberation output budget reached.", input.nowMs);
      return this.reject("Total output budget exceeded.", input.nowMs, "controller");
    }
    this.state = {
      ...this.state,
      consumedOutputChars: this.state.consumedOutputChars + input.chars,
      currentRoundSeatOutputChars: { ...this.state.currentRoundSeatOutputChars, [input.seatId]: nextSeatChars }
    };
    this.appendEvent("output.recorded", input.nowMs, "controller", "Seat output budget consumed.", input.seatId, input.chars);
    return this.accept("Output recorded.", input.nowMs);
  }

  failRun(input: { reason: string; nowMs: number }): ControllerActionResult {
    if (this.state.status !== "running") return this.reject("Only a running deliberation can fail.", input.nowMs, "controller");
    if (!this.validActionTime(input.nowMs)) return this.reject("Invalid or non-monotonic controller timestamp.", input.nowMs, "controller");
    const reason = (typeof input.reason === "string" ? input.reason.trim() : "").slice(0, 500) || "Execution failed.";
    if (!this.ensureEventCapacity(1, input.nowMs)) return this.reject("Trace event budget reached.", input.nowMs, "controller");
    const failed = this.fail(reason, input.nowMs);
    return { ...failed, accepted: true };
  }

  cancel(input: { reason: string; nowMs: number }): ControllerActionResult {
    if (!["ready", "running"].includes(this.state.status)) return this.reject("The run is already terminal.", input.nowMs, "user");
    if (!validNow(input.nowMs)) return this.reject("Invalid controller timestamp.", 0, "user");
    const reason = (typeof input.reason === "string" ? input.reason.trim() : "").slice(0, 500) || "Cancelled by user.";
    const lastEventAt = this.events.at(-1)?.atMs ?? input.nowMs;
    const eventTime = Math.max(input.nowMs, lastEventAt);
    this.state = { ...this.state, status: "cancelled", terminalReason: reason };
    if (this.events.length < this.maxEvents) this.appendEvent("run.cancelled", eventTime, "user", reason);
    return this.accept("Run cancelled.", input.nowMs);
  }

  private validActionTime(nowMs: number): boolean {
    if (!validNow(nowMs)) return false;
    const lastEventAt = this.events.at(-1)?.atMs;
    return (lastEventAt === undefined || nowMs >= lastEventAt) &&
      (this.state.startedAtMs === null || nowMs >= this.state.startedAtMs);
  }

  private ensureEventCapacity(required: number, nowMs: number): boolean {
    if (this.events.length + required <= this.maxEvents - 1) return true;
    if (this.state.status === "running" && this.events.length < this.maxEvents) {
      const reason = "Maximum trace event budget reached.";
      this.state = { ...this.state, status: "budget_exhausted", terminalReason: reason };
      this.appendEvent("run.budget_exhausted", nowMs, "controller", reason);
    }
    return false;
  }

  private checkDeadline(nowMs: number): boolean {
    if (this.state.status !== "running" || this.state.deadlineAtMs === null || nowMs < this.state.deadlineAtMs) return false;
    this.state = { ...this.state, status: "budget_exhausted", terminalReason: "Maximum session duration reached." };
    this.appendEvent("run.deadline_exceeded", nowMs, "controller", "Maximum session duration reached.");
    return true;
  }

  private exhaust(reason: string, nowMs: number): void {
    if (this.state.status !== "running") return;
    this.state = { ...this.state, status: "budget_exhausted", terminalReason: reason };
    this.appendEvent("run.budget_exhausted", nowMs, "controller", reason);
  }

  private fail(reason: string, nowMs: number): ControllerActionResult {
    this.state = { ...this.state, status: "failed", terminalReason: reason };
    this.appendEvent("run.failed", nowMs, "controller", reason);
    return { accepted: false, reason, state: this.snapshot() };
  }

  private reject(reason: string, nowMs: number, source: TransitionSource): ControllerActionResult {
    if (this.state.status === "running" && this.validActionTime(nowMs)) {
      if (this.events.length < this.maxEvents - 1) this.appendEvent("transition.rejected", nowMs, source, reason);
      else this.exhaust("Maximum trace event budget reached.", nowMs);
    }
    return { accepted: false, reason, state: this.snapshot() };
  }

  private accept(reason: string, _nowMs: number): ControllerActionResult {
    return { accepted: true, reason, state: this.snapshot() };
  }

  private appendEvent(
    type: ControllerEvent["type"],
    atMs: number,
    source: TransitionSource,
    reason: string,
    seatId: ControllerEvent["seatId"] = null,
    chars = 0,
    fromStage: DeliberationStage | null = null,
    toStage: DeliberationStage | null = null
  ): void {
    if (this.events.length >= this.maxEvents) {
      if (this.state.status === "running") {
        this.state = { ...this.state, status: "budget_exhausted", terminalReason: "Maximum trace event budget reached." };
      }
      return;
    }
    const event = controllerEventSchema.parse({
      seq: this.events.length,
      eventId: `${this.state.runId}:evt:${this.events.length}`,
      type,
      atMs,
      stage: this.state.currentStage,
      fromStage,
      toStage,
      round: this.state.round,
      source,
      reason: reason.slice(0, 500),
      seatId,
      chars
    });
    this.events.push(event);
    this.state = { ...this.state, eventCount: this.events.length };
  }
}

export function replayDeliberationTrace(input: {
  runId: string;
  modePlan: ModePlan;
  events: ControllerEvent[];
  options?: ControllerOptions;
}): DeliberationControllerState {
  const plan = modePlanSchema.parse(input.modePlan);
  validateStagePlan(plan);
  if (!input.runId.trim() || input.runId.length > 120) throw new Error("runId must contain 1-120 characters.");
  const maxDurationMs = boundedInteger(input.options?.maxDurationMs ?? DEFAULT_DURATION_MS, 1000, MAX_DURATION_MS, "maxDurationMs");
  const maxEvents = boundedInteger(input.options?.maxEvents ?? MAX_EVENTS, 10, MAX_EVENTS, "maxEvents");
  if (input.events.length > maxEvents) throw new Error("Trace exceeds the configured event budget.");

  let state = deliberationControllerStateSchema.parse({
    runId: input.runId,
    modeId: plan.modeId,
    modeVersion: plan.modeVersion,
    taskId: plan.taskId,
    status: "ready",
    currentStage: null,
    round: 0,
    maxRounds: plan.roundPolicy.maxRounds,
    maxOutputCharsPerSeat: plan.roundPolicy.maxOutputCharsPerSeat,
    maxTotalOutputChars: plan.roundPolicy.maxRounds * plan.roundPolicy.maxOutputCharsPerSeat * councilSeatIds.length,
    consumedOutputChars: 0,
    currentRoundSeatOutputChars: zeroSeatOutput(),
    startedAtMs: null,
    deadlineAtMs: null,
    eventCount: 0,
    terminalReason: null
  });

  let previousAtMs = -1;
  for (let index = 0; index < input.events.length; index++) {
    const event = controllerEventSchema.parse(input.events[index]);
    if (event.seq !== index || event.eventId !== `${input.runId}:evt:${index}`) {
      throw new Error("Trace sequence or event identity is invalid.");
    }
    if (event.atMs < previousAtMs) throw new Error("Trace timestamps must be monotonic.");
    previousAtMs = event.atMs;

    if (event.type === "run.started") {
      if (index !== 0 || state.status !== "ready" || event.stage !== plan.stages[0] || event.round !== 1) {
        throw new Error("Trace contains an invalid run.started event.");
      }
      state = {
        ...state,
        status: "running",
        currentStage: plan.stages[0],
        round: 1,
        startedAtMs: event.atMs,
        deadlineAtMs: event.atMs + maxDurationMs
      };
      continue;
    }

    if (event.type === "stage.entered" || event.type === "transition.rejected") {
      if (state.status !== "running" || event.stage !== state.currentStage || event.round !== state.round) {
        throw new Error("Trace contains a stage event inconsistent with controller state.");
      }
      continue;
    }

    if (event.type === "stage.transitioned") {
      if (state.status !== "running" || !state.currentStage || !event.fromStage || !event.toStage ||
          event.fromStage !== state.currentStage || event.stage !== event.toStage || !event.source ||
          !plan.stages.includes(event.toStage) ||
          !(TRANSITIONS[plan.modeId][event.fromStage] ?? []).includes(event.toStage)) {
        throw new Error("Trace contains an invalid or unauthorized stage transition.");
      }
      if (event.source === "moderator" && event.fromStage === "soft_close" && event.toStage !== "close") {
        throw new Error("Trace contains a moderator continuation after soft-close.");
      }
      const startsNewRound = isRoundBoundary(event.fromStage, event.toStage);
      const nextRound = state.round + (startsNewRound ? 1 : 0);
      if (nextRound > state.maxRounds || event.round !== nextRound) {
        throw new Error("Trace exceeds or misstates the round budget.");
      }
      state = {
        ...state,
        currentStage: event.toStage,
        round: nextRound,
        currentRoundSeatOutputChars: startsNewRound ? zeroSeatOutput() : state.currentRoundSeatOutputChars
      };
      continue;
    }

    if (event.type === "output.recorded") {
      if (state.status !== "running" || !event.seatId || event.chars < 1 ||
          event.stage !== state.currentStage || event.round !== state.round) {
        throw new Error("Trace contains invalid output accounting.");
      }
      const nextSeatChars = (state.currentRoundSeatOutputChars[event.seatId] ?? 0) + event.chars;
      if (nextSeatChars > state.maxOutputCharsPerSeat ||
          state.consumedOutputChars + event.chars > state.maxTotalOutputChars) {
        throw new Error("Trace exceeds the output budget.");
      }
      state = {
        ...state,
        consumedOutputChars: state.consumedOutputChars + event.chars,
        currentRoundSeatOutputChars: { ...state.currentRoundSeatOutputChars, [event.seatId]: nextSeatChars }
      };
      continue;
    }

    if (state.status !== "running" && !(event.type === "run.cancelled" && state.status === "ready")) {
      throw new Error("Trace contains events after a terminal state.");
    }
    if (event.stage !== state.currentStage || event.round !== state.round) {
      throw new Error("Terminal event does not match the current controller state.");
    }
    if (event.type === "run.closed") {
      if (state.currentStage !== "close") throw new Error("A run can only close from the close stage.");
      state = { ...state, status: "closed", terminalReason: event.reason };
    } else if (event.type === "run.cancelled") {
      state = { ...state, status: "cancelled", terminalReason: event.reason };
    } else if (event.type === "run.budget_exhausted" || event.type === "run.deadline_exceeded") {
      if (event.type === "run.deadline_exceeded" && (state.deadlineAtMs === null || event.atMs < state.deadlineAtMs)) {
        throw new Error("Deadline event occurred before the configured deadline.");
      }
      state = { ...state, status: "budget_exhausted", terminalReason: event.reason };
    } else if (event.type === "run.failed") {
      state = { ...state, status: "failed", terminalReason: event.reason };
    } else {
      throw new Error(`Unsupported trace event: ${event.type}.`);
    }
  }

  return deliberationControllerStateSchema.parse({ ...state, eventCount: input.events.length });
}

function validateStagePlan(plan: ModePlan): void {
  if (plan.stages[0] !== "orient" || plan.stages.at(-1) !== "close") {
    throw new Error("Mode stage plan must begin at orient and terminate at close.");
  }
  const graph = TRANSITIONS[plan.modeId];
  const allowed = new Set(plan.stages);
  const visited = new Set<DeliberationStage>(["orient"]);
  const queue: DeliberationStage[] = ["orient"];
  while (queue.length) {
    const stage = queue.shift()!;
    for (const next of graph[stage] ?? []) {
      if (allowed.has(next) && !visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  const unreachable = plan.stages.filter((stage) => !visited.has(stage));
  if (unreachable.length) {
    throw new Error(`Mode stage plan contains unreachable stages: ${unreachable.join(", ")}.`);
  }
}

function isRoundBoundary(from: DeliberationStage, to: DeliberationStage): boolean {
  return (from === "soft_close" && (to === "respond" || to === "explore")) ||
    (from === "rebut" && to === "challenge");
}

function validNow(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function boundedInteger(value: number, min: number, max: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}
