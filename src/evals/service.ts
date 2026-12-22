import { providerModeFor, type RuntimeConfig } from "../providers/index.js";
import type { CouncilProvider } from "../providers/types.js";
import type { AgentId } from "../core/agents.js";
import type { ProviderMode } from "../providers/types.js";
import { CouncilService } from "../core/council.js";
import type { Critique, Proposal, Synthesis } from "../core/schemas.js";
import type { EvidenceBundle } from "../research/schemas.js";
import { EvalStore } from "./store.js";
import { defaultEvalCases } from "./fixtures.js";
import {
  baselineResultSchema,
  evalCaseResultSchema,
  evalSuiteResultSchema,
  type BaselineResult,
  type DeliberationMetrics,
  type EvalCase,
  type EvalSuiteResult
} from "./schemas.js";
import { chooseWinner, scoreBaseline, scoreCouncil } from "./score.js";
import { assignBlindReview, applyBlindScores } from "./review.js";
import { compareSuites } from "./regression.js";
import { auditRouterDecision } from "./routerAudit.js";

export function formatMissingSynthesis(run: { runId: string; status: string; error?: string }): string {
  const status = run.status === "completed" ? "failed" : run.status;
  const detail = run.error ? `: ${run.error}` : "";
  return `Council run ${run.runId} ${status} before synthesis${detail}`;
}

export class EvalService {
  constructor(
    private readonly council: CouncilService,
    private readonly config: RuntimeConfig,
    private readonly store: EvalStore
  ) {}

  async runSuite(options?: { mode?: ProviderMode; cases?: EvalCase[] }): Promise<EvalSuiteResult> {
    await this.store.initialize();
    const providers = this.council.createCollaborationProviders(options?.mode);
    const mode = providerModeFor(providers);
    const baselineProvider = providers.find((provider) => provider.agentId === this.config.baselineAgent) ?? providers[0];
    const cases = options?.cases ?? defaultEvalCases;
    const results = [];

    for (const caseInput of cases) {
      const councilRun = await this.council.runAndWait({
        question: caseInput.question,
        context: caseInput.context,
        ...(options?.mode ? { mode: options.mode } : {}),
        research: Boolean(caseInput.groundTruth)
      });

      if (!councilRun.synthesis) {
        throw new Error(formatMissingSynthesis(councilRun));
      }

      const baseline = await this.runBaseline(caseInput, baselineProvider, councilRun.evidence);
      const councilScore = scoreCouncil(caseInput, councilRun.synthesis);
      const baselineScore = scoreBaseline(caseInput, baseline);
      const deliberationMetrics = deriveDeliberationMetrics(councilRun.synthesis, councilRun.critiques);
      const comparison = chooseWinner(councilScore, baselineScore);
      const routerAudit = auditRouterDecision(caseInput.question, caseInput.context, comparison.winner);

      results.push(evalCaseResultSchema.parse({
        case: caseInput,
        mode,
        councilRunId: councilRun.runId,
        councilStatus: councilRun.status,
        council: councilRun.synthesis,
        baseline,
        councilScore,
        baselineScore,
        deliberationMetrics,
        winner: comparison.winner,
        rationale: comparison.rationale,
        routerAudit,
        humanReview: assignBlindReview(
          `${caseInput.id}`,
          councilRun.synthesis.finalAnswer,
          baseline.answer
        )
      }));
    }

    const evalId = this.store.createId();
    const previous = await this.store.latest(mode);
    const summary = buildSummary(results);
    const suiteResult = evalSuiteResultSchema.parse({
      evalId,
      createdAt: new Date().toISOString(),
      mode,
      baselineAgent: results[0]?.baseline.agentId ?? this.config.baselineAgent,
      summary,
      results,
      ...(previous ? { regression: compareSuites({
        evalId,
        createdAt: new Date().toISOString(),
        mode,
        baselineAgent: results[0]?.baseline.agentId ?? this.config.baselineAgent,
        summary,
        results
      }, previous) } : {})
    });

    await this.store.persist(suiteResult);
    return suiteResult;
  }

  async listSuites() {
    return this.store.list();
  }

  async getSuite(evalId: string) {
    return this.store.get(evalId);
  }

  async recordBlindScores(
    evalId: string,
    input: { caseId: string; scores: [number | null, number | null]; note?: string }
  ) {
    const suite = await this.store.get(evalId);
    if (!suite) return undefined;
    const target = suite.results.find((result) => result.case.id === input.caseId);
    if (!target?.humanReview) {
      throw new Error("That case has no blind review.");
    }
    target.humanReview = applyBlindScores(target.humanReview, input.scores, input.note ?? "");
    const parsed = evalSuiteResultSchema.parse(suite);
    await this.store.persist(parsed);
    return parsed;
  }

  private async runBaseline(caseInput: EvalCase, provider: CouncilProvider, evidence?: EvidenceBundle): Promise<BaselineResult> {
    const proposal = await provider.propose({
      question: caseInput.question,
      context: caseInput.context,
      peers: [],
      evidence
    });

    return baselineResultSchema.parse({
      agentId: provider.agentId,
      mode: provider.mode,
      proposal,
      answer: renderBaselineAnswer(proposal),
      nextActions: proposal.claims.slice(0, 3).map((claim) => normalizeAction(claim.statement))
    });
  }
}

function renderBaselineAnswer(proposal: Proposal): string {
  return [
    proposal.summary,
    `The baseline's strongest claims are ${proposal.claims.slice(0, 2).map((claim) => claim.statement.toLowerCase()).join("; ")}.`,
    `The main risks it sees are ${proposal.risks.slice(0, 2).join("; ").toLowerCase()}.`
  ].join(" ");
}

function normalizeAction(statement: string): string {
  return statement.endsWith(".") ? statement : `${statement}.`;
}

function buildSummary(results: Array<{ winner: "council" | "baseline" | "tie"; councilScore: { total: number }; baselineScore: { total: number }; deliberationMetrics: DeliberationMetrics; routerAudit?: { aligned: boolean } }>) {
  const casesRun = results.length;
  const councilWins = results.filter((result) => result.winner === "council").length;
  const baselineWins = results.filter((result) => result.winner === "baseline").length;
  const ties = results.filter((result) => result.winner === "tie").length;
  const agreementRate = casesRun === 0
    ? 0
    : Number((results.filter((result) => result.deliberationMetrics.agreementState === "full-agreement").length / casesRun).toFixed(3));
  const voteRequiredFrequency = casesRun === 0
    ? 0
    : Number((results.filter((result) => result.deliberationMetrics.voteRequired).length / casesRun).toFixed(3));
  const challengeAbsentFrequency = casesRun === 0
    ? 0
    : Number((results.filter((result) => result.deliberationMetrics.challengeAbsent).length / casesRun).toFixed(3));
  const minorityOverruledFrequency = casesRun === 0
    ? 0
    : Number((results.filter((result) => result.deliberationMetrics.minorityOverruled).length / casesRun).toFixed(3));
  const minorityCorrectnessProxyRate = casesRun === 0
    ? 0
    : Number((results.filter((result) => result.deliberationMetrics.minorityCorrectnessProxy !== "low").length / casesRun).toFixed(3));
  const averageCouncilScore = casesRun === 0 ? 0 : Number((results.reduce((sum, result) => sum + result.councilScore.total, 0) / casesRun).toFixed(2));
  const averageBaselineScore = casesRun === 0 ? 0 : Number((results.reduce((sum, result) => sum + result.baselineScore.total, 0) / casesRun).toFixed(2));
  const audited = results.filter((result) => result.routerAudit);
  const routerAlignmentRate = audited.length === 0
    ? undefined
    : Number((audited.filter((result) => result.routerAudit?.aligned).length / audited.length).toFixed(3));

  return {
    casesRun,
    councilWins,
    baselineWins,
    ties,
    agreementRate,
    voteRequiredFrequency,
    challengeAbsentFrequency,
    minorityOverruledFrequency,
    minorityCorrectnessProxyRate,
    averageCouncilScore,
    averageBaselineScore,
    ...(routerAlignmentRate === undefined ? {} : { routerAlignmentRate })
  };
}

function deriveDeliberationMetrics(synthesis: Synthesis, critiques: Critique[]): DeliberationMetrics {
  const votes = synthesis.deliberation.votes;
  const minorityAgents = votes
    .filter((vote) => vote.ballot !== synthesis.deliberation.winningDisposition)
    .map((vote) => vote.agentId);
  const minoritySet = new Set(minorityAgents);
  const minoritySignalCount = synthesis.resolutionTrace.filter(
    (item) => item.disposition !== "accepted" && item.challengedBy.some((agentId) => minoritySet.has(agentId))
  ).length;

  const minoritySignalScore = clamp01(
    minoritySignalCount * 0.3 +
      (synthesis.uncertainties.length > 0 ? 0.2 : 0) +
      (synthesis.disagreements.length > 0 ? 0.2 : 0) +
      (synthesis.confidenceBand === "high" ? 0.2 : 0)
  );
  const challengeAbsent = synthesis.deliberation.agreementState === "full-agreement" && !hasMeaningfulChallenge(critiques, synthesis);

  return {
    agreementState: synthesis.deliberation.agreementState,
    voteRequired: synthesis.deliberation.voteRequired,
    challengeAbsent,
    minorityOverruled: minorityAgents.length > 0,
    minorityAgents: uniqAgentIds(minorityAgents),
    minorityCorrectnessProxy: minoritySignalScore >= 0.75 ? "high" : minoritySignalScore >= 0.45 ? "medium" : "low",
    minoritySignalScore
  };
}

function hasMeaningfulChallenge(critiques: Critique[], synthesis: Synthesis): boolean {
  const highPressureCritique = critiques.some((critique) => critique.severity === "high" || critique.severity === "medium");
  const targetedPressure = critiques.some((critique) => critique.challengedClaimIds.length > 0 && critique.severity !== "low");
  const substantiveConcern = critiques.some((critique) =>
    critique.concerns.some((concern) => /risk|assumption|uncertain|unknown|tradeoff|failure|edge|bias|cost|latency|safety|security/i.test(concern))
  );
  const synthesisSignals = synthesis.disagreements.length > 0 || synthesis.uncertainties.length > 0;

  return highPressureCritique || targetedPressure || substantiveConcern || synthesisSignals;
}

function uniqAgentIds(values: AgentId[]): AgentId[] {
  return [...new Set(values)];
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number(value.toFixed(2))));
}