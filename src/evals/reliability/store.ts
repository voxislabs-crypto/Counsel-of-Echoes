import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { RELIABILITY_CATEGORIES } from "./types.js";
import type { ReliabilitySuite } from "./types.js";

const armIdSchema = z.enum(["baseline", "council", "council-research"]);
const labelSchema = z.enum(["A", "B", "C"]);

const axisSchema = z.object({
  id: z.enum([
    "accuracy",
    "evidenceFidelity",
    "contradictionDetection",
    "unsupportedClaims",
    "relevance",
    "calibration",
    "critiqueUtility"
  ]),
  kind: z.enum(["objective", "heuristic", "measurement"]),
  value: z.number().nullable(),
  note: z.string()
});

const critiqueEffectSchema = z.object({
  identifiedWeakness: z.boolean().nullable(),
  identifiedUnsupportedAssumption: z.boolean().nullable(),
  identifiedEvidenceGap: z.boolean().nullable(),
  identifiedContradiction: z.boolean().nullable(),
  synthesisImproved: z.boolean().nullable(),
  introducedError: z.boolean().nullable()
});

const armScoreSchema = z.object({
  arm: armIdSchema,
  status: z.enum(["completed", "failed", "missing"]),
  axes: z.array(axisSchema).length(7),
  objectiveMean: z.number().nullable(),
  heuristicMean: z.number().nullable(),
  critiqueEffect: critiqueEffectSchema,
  latencyMs: z.number().nullable(),
  tokenCount: z.number().nullable(),
  estimatedCostUsd: z.number().nullable()
});

const labelScoresSchema = z.object({
  A: z.number().nullable(),
  B: z.number().nullable(),
  C: z.number().nullable()
});

const blindSlotSchema = z.object({
  label: labelSchema,
  available: z.boolean(),
  text: z.string().nullable()
});

const caseEvaluationSchema = z.object({
  caseId: z.string().min(1),
  category: z.enum(RELIABILITY_CATEGORIES),
  researchAppropriate: z.boolean(),
  status: z.enum(["completed", "partial", "failed"]),
  winner: z.enum(["baseline", "council", "council-research", "tie", "unscored"]),
  arms: z.object({
    baseline: armScoreSchema,
    council: armScoreSchema,
    "council-research": armScoreSchema
  }),
  blind: z.object({
    order: z.tuple([armIdSchema, armIdSchema, armIdSchema]),
    presentation: z.tuple([blindSlotSchema, blindSlotSchema, blindSlotSchema]),
    humanScores: labelScoresSchema,
    humanNote: z.string(),
    heuristicScores: labelScoresSchema,
    heuristicSource: z.literal("phrase-and-trace-check")
  })
});

const armRollupSchema = z.object({
  objectiveMean: z.number().nullable(),
  heuristicMean: z.number().nullable(),
  wins: z.number().int().nonnegative(),
  latencyMsMean: z.number().nullable(),
  tokenCountMean: z.number().nullable(),
  estimatedCostUsd: z.number().nullable()
});

export const reliabilitySuiteSchema = z.object({
  benchmarkVersion: z.string().min(1),
  criteriaFingerprint: z.string().min(1),
  evalId: z.string().min(1),
  createdAt: z.string().min(1),
  mode: z.enum(["mock", "live", "ollama"]),
  providerNote: z.string(),
  summary: z.object({
    casesRun: z.number().int().nonnegative(),
    completedCases: z.number().int().nonnegative(),
    partialCases: z.number().int().nonnegative(),
    failedCases: z.number().int().nonnegative(),
    byArm: z.object({
      baseline: armRollupSchema,
      council: armRollupSchema,
      "council-research": armRollupSchema
    }),
    byCategory: z.array(z.object({
      category: z.enum(RELIABILITY_CATEGORIES),
      cases: z.number().int().nonnegative(),
      byArm: z.object({
        baseline: z.object({ objectiveMean: z.number().nullable(), heuristicMean: z.number().nullable() }),
        council: z.object({ objectiveMean: z.number().nullable(), heuristicMean: z.number().nullable() }),
        "council-research": z.object({ objectiveMean: z.number().nullable(), heuristicMean: z.number().nullable() })
      })
    })),
    researchContrast: z.object({
      appropriateCases: z.number().int().nonnegative(),
      researchHigher: z.number().int().nonnegative(),
      researchLower: z.number().int().nonnegative(),
      researchTied: z.number().int().nonnegative(),
      notAppropriateCases: z.number().int().nonnegative(),
      unscoredAppropriateCases: z.number().int().nonnegative()
    }),
    critique: z.object({
      measuredCases: z.number().int().nonnegative(),
      identifiedWeakness: z.number().int().nonnegative(),
      identifiedUnsupportedAssumption: z.number().int().nonnegative(),
      identifiedEvidenceGap: z.number().int().nonnegative(),
      identifiedContradiction: z.number().int().nonnegative(),
      synthesisImproved: z.number().int().nonnegative(),
      synthesisNotImproved: z.number().int().nonnegative(),
      introducedError: z.number().int().nonnegative(),
      unmeasured: z.number().int().nonnegative()
    })
  }),
  results: z.array(caseEvaluationSchema).min(1),
  regression: z.object({
    previousEvalId: z.string().min(1),
    previousBenchmarkVersion: z.string().min(1),
    comparable: z.boolean(),
    reason: z.string(),
    objectiveDelta: z.number().nullable(),
    disappearedCaseIds: z.array(z.string()),
    caseDeltas: z.array(z.object({
      caseId: z.string().min(1),
      objectiveDelta: z.number().nullable(),
      winnerChanged: z.boolean()
    }))
  }).optional()
});

export class ReliabilityStore {
  private readonly baseDir: string;

  constructor(baseDir = path.resolve(process.cwd(), "data", "reliability")) {
    this.baseDir = baseDir;
  }

  async initialize(): Promise<void> {
    await mkdir(this.baseDir, { recursive: true });
  }

  createId(): string {
    return randomUUID();
  }

  async persist(result: ReliabilitySuite): Promise<void> {
    const evalId = safeEvalId(result.evalId);
    if (!evalId) throw new Error("Reliability eval id must be a plain file name.");
    const parsed = reliabilitySuiteSchema.parse(result);
    if (parsed.evalId !== evalId) throw new Error("Reliability eval id must be a plain file name.");
    await this.initialize();
    await writeFile(path.join(this.baseDir, `${evalId}.json`), JSON.stringify(parsed, null, 2), "utf8");
  }

  async latest(mode?: ReliabilitySuite["mode"]): Promise<ReliabilitySuite | undefined> {
    const listed = await this.list();
    const match = listed.find((item) => !mode || item.mode === mode);
    if (!match) return undefined;
    return this.get(match.evalId);
  }

  async list(): Promise<Array<Pick<ReliabilitySuite, "evalId" | "createdAt" | "mode" | "benchmarkVersion">>> {
    await this.initialize();
    const entries = await readdir(this.baseDir, { withFileTypes: true });
    const results: Array<Pick<ReliabilitySuite, "evalId" | "createdAt" | "mode" | "benchmarkVersion">> = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const record = await this.get(path.basename(entry.name, ".json"));
      if (!record) continue;
      results.push({
        evalId: record.evalId,
        createdAt: record.createdAt,
        mode: record.mode,
        benchmarkVersion: record.benchmarkVersion
      });
    }
    return results.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async get(evalId: string): Promise<ReliabilitySuite | undefined> {
    const safeId = safeEvalId(evalId);
    if (!safeId) return undefined;
    try {
      const content = await readFile(path.join(this.baseDir, `${safeId}.json`), "utf8");
      return reliabilitySuiteSchema.parse(JSON.parse(content));
    } catch {
      return undefined;
    }
  }
}

function safeEvalId(evalId: string): string | undefined {
  return /^[A-Za-z0-9-]{8,80}$/.test(evalId) ? evalId : undefined;
}
