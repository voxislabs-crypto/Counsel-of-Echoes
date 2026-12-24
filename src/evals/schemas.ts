import { z } from "zod";
import { agentIdSchema, proposalSchema, runStatusSchema, synthesisSchema } from "../core/schemas.js";

export const evalCaseSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  question: z.string().min(10),
  context: z.string().default(""),
  tags: z.array(z.string().min(1)).min(1),
  requiredSignals: z.array(z.string().min(1)).default([]),
  groundTruth: z.object({
    supportedFacts: z.array(z.string().min(1)).min(1).max(6),
    contradictedClaims: z.array(z.string().min(1)).max(6).default([])
  }).optional()
});

export const baselineResultSchema = z.object({
  agentId: agentIdSchema,
  mode: z.enum(["mock", "live", "ollama"]),
  proposal: proposalSchema,
  answer: z.string().min(1),
  nextActions: z.array(z.string().min(1)).min(1).max(5)
});

export const evalScoreSchema = z.object({
  structure: z.number().min(0).max(5),
  actionability: z.number().min(0).max(5),
  calibration: z.number().min(0).max(5),
  conflictResolution: z.number().min(0).max(5),
  signalCoverage: z.number().min(0).max(5),
  accuracy: z.number().min(0).max(5),
  total: z.number().min(0).max(30),
  notes: z.array(z.string().min(1)).max(8)
});

export const deliberationMetricsSchema = z.object({
  agreementState: z.enum(["full-agreement", "disagreement"]),
  voteRequired: z.boolean(),
  challengeAbsent: z.boolean(),
  minorityOverruled: z.boolean(),
  minorityAgents: z.array(agentIdSchema).max(4),
  minorityCorrectnessProxy: z.enum(["low", "medium", "high"]),
  minoritySignalScore: z.number().min(0).max(1)
});

export const evalCaseResultSchema = z.object({
  case: evalCaseSchema,
  mode: z.enum(["mock", "live", "ollama"]),
  councilRunId: z.string().min(1),
  councilStatus: runStatusSchema,
  council: synthesisSchema,
  baseline: baselineResultSchema,
  councilScore: evalScoreSchema,
  baselineScore: evalScoreSchema,
  deliberationMetrics: deliberationMetricsSchema,
  winner: z.enum(["council", "baseline", "tie"]),
  rationale: z.string().min(1),
  routerAudit: z.object({
    action: z.enum(["converse", "offer", "deliberate", "needs_question", "research", "orchestrate"]),
    outcome: z.enum(["respond", "clarify", "research", "offer", "deliberate", "orchestrate"]).optional(),
    reason: z.string().min(1).max(300),
    aligned: z.boolean()
  }).optional(),
  humanReview: z.object({
    order: z.tuple([z.enum(["council", "baseline"]), z.enum(["council", "baseline"])]),
    texts: z.tuple([z.string().min(1), z.string().min(1)]),
    scores: z.tuple([z.number().min(0).max(5).nullable(), z.number().min(0).max(5).nullable()]),
    note: z.string().max(500)
  }).optional()
});

export const evalSuiteSummarySchema = z.object({
  casesRun: z.number().int().nonnegative(),
  councilWins: z.number().int().nonnegative(),
  baselineWins: z.number().int().nonnegative(),
  ties: z.number().int().nonnegative(),
  agreementRate: z.number().min(0).max(1),
  voteRequiredFrequency: z.number().min(0).max(1),
  challengeAbsentFrequency: z.number().min(0).max(1),
  minorityOverruledFrequency: z.number().min(0).max(1),
  minorityCorrectnessProxyRate: z.number().min(0).max(1),
  averageCouncilScore: z.number().min(0).max(30),
  averageBaselineScore: z.number().min(0).max(30),
  routerAlignmentRate: z.number().min(0).max(1).optional()
});

export const evalSuiteResultSchema = z.object({
  evalId: z.string().min(1),
  createdAt: z.string().min(1),
  mode: z.enum(["mock", "live", "ollama"]),
  baselineAgent: agentIdSchema,
  summary: evalSuiteSummarySchema,
  results: z.array(evalCaseResultSchema).min(1),
  regression: z.object({
    previousEvalId: z.string().min(1),
    councilScoreDelta: z.number(),
    baselineScoreDelta: z.number(),
    councilWinDelta: z.number().int(),
    caseDeltas: z.array(z.object({
      caseId: z.string().min(1),
      councilDelta: z.number(),
      baselineDelta: z.number(),
      winnerChanged: z.boolean()
    })).max(40)
  }).optional()
});

export type EvalCase = z.infer<typeof evalCaseSchema>;
export type BaselineResult = z.infer<typeof baselineResultSchema>;
export type EvalScore = z.infer<typeof evalScoreSchema>;
export type DeliberationMetrics = z.infer<typeof deliberationMetricsSchema>;
export type EvalCaseResult = z.infer<typeof evalCaseResultSchema>;
export type EvalSuiteResult = z.infer<typeof evalSuiteResultSchema>;