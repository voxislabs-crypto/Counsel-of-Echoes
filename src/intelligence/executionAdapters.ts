import { z } from "zod";
import { councilSeatIds } from "../providers/seatBindings.js";

type CouncilSeatId = (typeof councilSeatIds)[number];
import { runRequestSchema, type RunRecord, type RunRequest } from "../core/schemas.js";
import type { ProviderMode } from "../providers/types.js";
import {
  composeSeatBriefs,
  type SeatBrief,
  type SeatBriefSet
} from "./seatBriefs.js";
import {
  parentPermissionSchema,
  type DeliberationStage,
  type ModePlan,
  type ParentModePermissions
} from "./deliberationModes.js";
import {
  contextPlanSchema,
  seatPlanSchema,
  taskIntentSchema,
  type ContextPlan,
  type SeatPlan,
  type TaskIntent
} from "./contracts.js";

const roundTableTurnSchema = z.object({
  seatId: z.enum(councilSeatIds),
  stage: z.enum(["respond", "explore"]),
  content: z.string().trim().min(1).max(12000)
}).strict();

export type RoundTableTurn = z.infer<typeof roundTableTurnSchema>;

export type ModeExecutionInput = {
  modePlan: ModePlan;
  intent: TaskIntent;
  seatPlan: SeatPlan;
  contextPlan: ContextPlan;
  question: string;
  context?: string;
  parentPermissions?: ParentModePermissions;
  researchRequested?: boolean;
  providerMode?: ProviderMode;
  lens?: "general" | "code";
  critiqueRounds?: 1 | 2;
};

export type EngineeringCouncilExecution = {
  kind: "engineering_council";
  modePlan: ModePlan;
  runRequest: RunRequest;
  stageBriefs: {
    independent: SeatBriefSet;
    challenge: SeatBriefSet;
  };
};

export type ConversationalRoundTableExecution = {
  kind: "conversational_round_table";
  modePlan: ModePlan;
  question: string;
  context: string;
  stage: "respond" | "explore";
  round: number;
  briefSet: SeatBriefSet;
  previousTurns: RoundTableTurn[];
  formalVote: false;
  research: false;
  repositoryAccess: false;
};

export type PreparedModeExecution = EngineeringCouncilExecution | ConversationalRoundTableExecution;

export type CouncilRunPort = {
  runAndWait(input: unknown): Promise<RunRecord>;
};

export type RoundTableSeatExecutor = (
  seatId: CouncilSeatId,
  input: {
    question: string;
    context: string;
    brief: SeatBrief;
    previousTurns: RoundTableTurn[];
    signal?: AbortSignal;
  }
) => Promise<string>;

export function prepareModeExecution(input: ModeExecutionInput): PreparedModeExecution {
  const modePlan = input.modePlan;
  const intent = taskIntentSchema.parse(input.intent);
  const seatPlan = seatPlanSchema.parse(input.seatPlan);
  const contextPlan = contextPlanSchema.parse(input.contextPlan);
  const parentPermissions = parentPermissionSchema.parse(input.parentPermissions ?? {});
  const question = z.string().trim().min(10).max(4000).parse(input.question);
  const context = z.string().max(12000).parse(input.context ?? "");

  if (modePlan.taskKind !== intent.kind) throw new Error("Mode plan and task intent kinds do not match.");
  if (modePlan.taskId.trim().length === 0) throw new Error("Mode plan requires a task ID.");

  const compose = (stage: DeliberationStage, round = 1) => composeSeatBriefs({
    modePlan,
    intent,
    seatPlan,
    contextPlan,
    stage,
    round,
    parentPermissions
  }).briefSet;

  if (modePlan.modeId === "engineering_council") {
    if (context.length > 3000) {
      throw new Error("Engineering adapter context plus seat briefs exceeds the safe 4,000-character per-seat context limit; reduce or explicitly summarize context upstream.");
    }
    const independent = compose("independent");
    const challenge = compose("challenge");
    const seatContexts = Object.fromEntries(councilSeatIds.map((seatId) => {
      const independentBrief = independent.briefs.find((brief) => brief.seatId === seatId)!;
      const challengeBrief = challenge.briefs.find((brief) => brief.seatId === seatId)!;
      const combined = [
        context,
        "MODE-SPECIFIC SEAT BRIEF — PROPOSAL / INDEPENDENT STAGE",
        JSON.stringify(independentBrief),
        "MODE-SPECIFIC SEAT BRIEF — CRITIQUE / CHALLENGE STAGE",
        JSON.stringify(challengeBrief)
      ].filter(Boolean).join("\n\n");
      if (combined.length > 4000) {
        throw new Error(`Seat context for ${seatId} exceeds the 4,000-character council contract limit.`);
      }
      return [seatId, combined];
    }));

    const mayResearch = input.researchRequested === true &&
      modePlan.permissions.mayResearch &&
      parentPermissions.mayResearch;
    const runRequest = runRequestSchema.parse({
      question,
      context,
      ...(input.providerMode ? { mode: input.providerMode } : {}),
      research: mayResearch,
      lens: input.lens ?? (modePlan.subprofileId === "code_review" ? "code" : "general"),
      critiqueRounds: input.critiqueRounds ?? 1,
      disableVoxisIntegration: true,
      seatContexts
    });
    return { kind: "engineering_council", modePlan: structuredClone(modePlan), runRequest, stageBriefs: { independent, challenge } };
  }

  if (modePlan.modeId === "conversational_round_table") {
    if (modePlan.permissions.formalVote) throw new Error("Conversational Round Table cannot execute with formal voting enabled.");
    if (input.researchRequested) throw new Error("Conversational Round Table cannot acquire research through the council execution adapter.");
    if (context.length > 12000) throw new Error("Conversational context exceeds its hard limit.");
    return {
      kind: "conversational_round_table",
      modePlan: structuredClone(modePlan),
      question,
      context,
      stage: "respond",
      round: 1,
      briefSet: compose("respond"),
      previousTurns: [],
      formalVote: false,
      research: false,
      repositoryAccess: false
    };
  }

  throw new Error(`No W4.4 execution adapter is registered for mode ${modePlan.modeId}.`);
}

/** Builds a later conversational round with fresh stage briefs and a validated prior-turn transcript. */
export function prepareConversationalRoundTableRound(
  input: ModeExecutionInput,
  stage: "respond" | "explore",
  round: number,
  previousTurns: RoundTableTurn[]
): ConversationalRoundTableExecution {
  const initial = prepareModeExecution(input);
  if (initial.kind !== "conversational_round_table") {
    throw new Error("Only Conversational Round Table can prepare conversational rounds.");
  }
  if (!Number.isInteger(round) || round < 1 || round > initial.modePlan.roundPolicy.maxRounds) {
    throw new Error("Requested conversational round exceeds the mode's hard round budget.");
  }
  if (previousTurns.length > (round - 1) * councilSeatIds.length) {
    throw new Error("Prior-turn transcript exceeds the number of completed rounds.");
  }
  const validatedTurns = previousTurns.map((turn) => roundTableTurnSchema.parse(turn));
  const briefSet = composeSeatBriefs({
    modePlan: initial.modePlan,
    intent: input.intent,
    seatPlan: input.seatPlan,
    contextPlan: input.contextPlan,
    stage,
    round,
    parentPermissions: input.parentPermissions
  }).briefSet;
  return {
    ...initial,
    stage,
    round,
    briefSet,
    previousTurns: validatedTurns.map((turn) => ({ ...turn }))
  };
}

/** Delegates the structured mode to the existing CouncilService pipeline; it does not create a second council. */
export async function executeEngineeringCouncil(
  execution: EngineeringCouncilExecution,
  council: CouncilRunPort
): Promise<RunRecord> {
  return council.runAndWait(execution.runRequest);
}

/**
 * Executes one conversational round through three stable seat responders.
 * Calls are sequential so each later seat can respond to earlier contributions.
 * The caller owns session persistence, continuation, and controller transitions.
 */
export async function executeConversationalRoundTable(
  execution: ConversationalRoundTableExecution,
  respond: RoundTableSeatExecutor,
  options: { signal?: AbortSignal } = {}
): Promise<RoundTableTurn[]> {
  const turns = [...execution.previousTurns];
  const outputs: RoundTableTurn[] = [];
  for (const seatId of councilSeatIds) {
    if (options.signal?.aborted) {
      const error = new Error("Round-table execution cancelled.");
      error.name = "AbortError";
      throw error;
    }
    const brief = execution.briefSet.briefs.find((item) => item.seatId === seatId);
    if (!brief) throw new Error(`Round-table brief missing for ${seatId}.`);
    const content = await respond(seatId, {
      question: execution.question,
      context: execution.context,
      brief,
      previousTurns: turns.map((turn) => ({ ...turn })),
      signal: options.signal
    });
    const turn = roundTableTurnSchema.parse({ seatId, stage: execution.stage, content });
    if (turn.content.length > execution.modePlan.roundPolicy.maxOutputCharsPerSeat) {
      throw new Error(`Seat ${seatId} exceeded the mode's per-seat output budget.`);
    }
    turns.push(turn);
    outputs.push(turn);
  }
  return outputs;
}
