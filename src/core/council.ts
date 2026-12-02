import type { AgentId } from "./agents.js";
import {
  runRequestSchema,
  type Critique,
  type Proposal,
  type RunRequest,
  type RunRecord,
  type Synthesis
} from "./schemas.js";
import { bundleHasThreeSources, compareCritiqueRounds, priorCritiqueNote } from "./critiqueRounds.js";
import { buildHeuristicJudgeSynthesis, buildResolutionTrace } from "./judge.js";
import { settleSeatTasks } from "./proposalStage.js";
import { outputFailurePayload, type OutputTrace } from "../providers/outputRecovery.js";
import type { CouncilProvider, ProviderMode } from "../providers/types.js";
import { createBoundProviders, createProviders, providerModeFor, type RuntimeConfig } from "../providers/index.js";
import type { ProviderRegistry } from "../providers/registry.js";
import type { SeatBindingStore } from "../providers/seatBindings.js";
import { RunStore } from "../store/runStore.js";
import { gatherForRun, researchRequested, stripUnknownEvidenceIds, stripUnknownFindings, type SeatClaimText } from "../research/service.js";
import { seatClaimText } from "../research/searchText.js";
import type { EvidenceBundle } from "../research/schemas.js";
import {
  createVoxisContextClient,
  loadSeatContexts,
  moodDeltaForBand,
  type VoxisContextClient
} from "../providers/voxisContext.js";

function contextForSeat(request: RunRequest, agentId: string): string {
  const overlay = request.seatContexts?.[agentId];
  if (typeof overlay === "string" && overlay.length > 0) return overlay;
  return request.context;
}

export class CouncilService {
  private readonly voxis: VoxisContextClient;

  constructor(
    private readonly store: RunStore,
    private readonly config: RuntimeConfig,
    voxis: VoxisContextClient = createVoxisContextClient(config),
    private readonly providerRegistry?: ProviderRegistry,
    private readonly seatBindings?: SeatBindingStore
  ) {
    this.voxis = voxis;
  }

  async startRun(input: unknown): Promise<{ runId: string; mode: ProviderMode; agents: AgentId[] }> {
    const request = runRequestSchema.parse(input);
    const providers = this.createRunProviders(request.mode);
    const mode = providerModeFor(providers);
    const snapshot = configurationSnapshot(providers);
    const record = this.store.createRun({ ...request, mode }, snapshot);

    await this.store.appendEvent(record.runId, {
      runId: record.runId,
      type: "run.started",
      payload: {
        question: request.question,
        context: request.context,
        requestedMode: request.mode ?? this.config.providerMode,
        configurationSnapshot: snapshot
      }
    });

    void this.execute(record.runId, request, providers, mode);

    return {
      runId: record.runId,
      mode,
      agents: providers.map((provider) => provider.agentId)
    };
  }

  async runAndWait(input: unknown): Promise<RunRecord> {
    const request = runRequestSchema.parse(input);
    const providers = this.createRunProviders(request.mode);
    const mode = providerModeFor(providers);
    const snapshot = configurationSnapshot(providers);
    const record = this.store.createRun({ ...request, mode }, snapshot);

    await this.store.appendEvent(record.runId, {
      runId: record.runId,
      type: "run.started",
      payload: {
        question: request.question,
        context: request.context,
        requestedMode: request.mode ?? this.config.providerMode,
        configurationSnapshot: snapshot
      }
    });

    await this.execute(record.runId, request, providers, mode);

    return this.store.getRun(record.runId) ?? record;
  }

  private async execute(
    runId: string,
    request: RunRequest,
    providers: CouncilProvider[],
    mode: ProviderMode
  ): Promise<void> {
    try {
      await this.store.setStatus(runId, "running");
      await this.store.appendEvent(runId, {
        runId,
        type: "route.selected",
        payload: {
          mode,
          providers: providers.map((provider) => ({
            agentId: provider.agentId,
            providerName: provider.providerName,
            modelName: provider.modelName,
            mode: provider.mode
          }))
        }
      });

      let unknownEvidenceIdsStripped = 0;
      const topic = [request.question, request.context].filter(Boolean).join("\n");
      const voxisContexts = await loadSeatContexts(
        this.voxis,
        providers.map((provider) => provider.agentId),
        topic,
        mode === "ollama" && this.config.voxisContext
      );

      if (mode === "ollama") {
        await this.store.appendEvent(runId, {
          runId,
          type: "voxis.context",
          payload: {
            seats: providers.map((provider) => ({
              agentId: provider.agentId,
              chars: (voxisContexts.get(provider.agentId) || "").length,
              context: voxisContexts.get(provider.agentId) || ""
            }))
          }
        });
      }

      const proposals = await settleSeatTasks(
        providers.map((provider) => ({
          agentId: provider.agentId,
          modelName: provider.modelName,
          run: async () => {
            const voxisContext = voxisContexts.get(provider.agentId) || "";
            await this.store.appendEvent(runId, {
              runId,
              type: "proposal.started",
              agentId: provider.agentId,
              payload: {
                providerName: provider.providerName,
                modelName: provider.modelName,
                voxisContext
              }
            });

            let outputTrace: OutputTrace | undefined;
            let proposed;
            try {
              proposed = await provider.propose({
                question: request.question,
                context: contextForSeat(request, provider.agentId),
                peers: providers.map((candidate) => candidate.agentId).filter((agentId) => agentId !== provider.agentId),
                voxisContext,
                lens: request.lens,
                onOutputTrace: (trace) => {
                  outputTrace = trace;
                }
              });
            } catch (error) {
              const failure = outputFailurePayload(error);
              await this.store.appendEvent(runId, {
                runId,
                type: "proposal.failed",
                agentId: provider.agentId,
                payload: {
                  message: failure.message,
                  ...(failure.outputTrace ? { outputTrace: failure.outputTrace } : {})
                }
              });
              throw error;
            }
            const sanitized = stripUnknownEvidenceIds(proposed.claims, undefined);
            unknownEvidenceIdsStripped += sanitized.stripped;
            const proposal = {
              ...proposed,
              claims: sanitized.claims
            };

            await this.streamText(runId, provider.agentId, proposal.summary);
            await this.store.appendEvent(runId, {
              runId,
              type: "proposal.completed",
              agentId: provider.agentId,
              payload: {
                proposal,
                ...(outputTrace ? { outputTrace } : {}),
                unknownEvidenceIdsStripped: sanitized.stripped
              }
            });

            return proposal;
          }
        })),
        "Proposal stage",
        { sequential: mode === "ollama" }
      );

      const evidence = await this.gatherEvidence(runId, request, mode, proposals);

      const firstPass = await this.collectCritiques(runId, providers, proposals, request, evidence, 1, "");
      unknownEvidenceIdsStripped += firstPass.stripped;
      let critiques = firstPass.critiques;
      if ((request.critiqueRounds ?? 1) > 1) {
        if (!bundleHasThreeSources(evidence)) {
          await this.store.appendEvent(runId, {
            runId,
            type: "critique.round",
            payload: {
              requested: 2,
              ran: false,
              kept: "first",
              reason: "A second critique waits for Wikipedia, Reddit, and Semantic Scholar in the same bundle."
            }
          });
        } else {
          const secondPass = await this.collectCritiques(
            runId,
            providers,
            proposals,
            request,
            evidence,
            2,
            priorCritiqueNote(critiques)
          );
          unknownEvidenceIdsStripped += secondPass.stripped;
          const comparison = compareCritiqueRounds(critiques, secondPass.critiques, evidence);
          const keepSecond = comparison.addedRebuttals > 0;
          if (keepSecond) critiques = secondPass.critiques;
          await this.store.appendEvent(runId, {
            runId,
            type: "critique.round",
            payload: {
              requested: 2,
              ran: true,
              kept: keepSecond ? "second" : "first",
              addedRebuttals: comparison.addedRebuttals,
              restated: comparison.restated,
              reason: keepSecond
                ? "Round 2 added a cross-source rebuttal."
                : "Round 2 restated the first pass, so the first critiques stay."
            }
          });
        }
      }

      const judgeProvider = chooseJudgeProvider(providers);
      await this.store.appendEvent(runId, {
        runId,
        type: "synthesis.started",
        payload: {
          proposalCount: proposals.length,
          critiqueCount: critiques.length,
          judgeAgentId: judgeProvider.agentId,
          unknownEvidenceIdsStripped
        }
      });

      const resolutionTrace = buildResolutionTrace(proposals, critiques, evidence);
      let synthesis: Synthesis;
      try {
        synthesis = await judgeProvider.synthesize({
          question: request.question,
          context: request.context,
          proposals,
          critiques,
          resolutionTrace,
          evidence,
          lens: request.lens
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Judge synthesis failed";
        await this.store.appendEvent(runId, {
          runId,
          type: "synthesis.fallback",
          payload: {
            judgeAgentId: judgeProvider.agentId,
            message
          }
        });
        synthesis = buildHeuristicJudgeSynthesis(request.question, proposals, critiques, resolutionTrace, evidence);
      }

      await this.store.appendEvent(runId, {
        runId,
        type: "synthesis.completed",
        payload: {
          synthesis
        }
      });

      if (mode === "ollama" && this.config.voxisContext) {
        void this.voxis.writeRound({
          topic: request.question,
          outcome: synthesis.finalAnswer,
          moodDelta: moodDeltaForBand(synthesis.confidenceBand),
          seats: providers.map((provider) => provider.agentId)
        }).then((result) => {
          void this.store.appendEvent(runId, {
            runId,
            type: "voxis.write",
            payload: result
          }).catch(() => undefined);
        });
      }

      await this.store.appendEvent(runId, {
        runId,
        type: "run.completed",
        payload: {
          confidenceBand: synthesis.confidenceBand
        }
      });
      await this.store.setStatus(runId, "completed");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown council failure";
      await this.store.appendEvent(runId, {
        runId,
        type: "run.failed",
        payload: {
          message
        }
      });
      await this.store.setStatus(runId, "failed", message);
    }
  }

  private createRunProviders(modeOverride?: ProviderMode): CouncilProvider[] {
    const bindings = this.seatBindings?.getBindings() ?? [];
    if (modeOverride === undefined && bindings.length > 0 && this.providerRegistry) {
      return createBoundProviders(this.config, this.providerRegistry, bindings);
    }
    return createProviders(this.config, modeOverride);
  }

  private async gatherEvidence(
    runId: string,
    request: RunRequest,
    mode: ProviderMode,
    proposals: Proposal[]
  ): Promise<EvidenceBundle | undefined> {
    if (!researchRequested(request.research)) {
      return undefined;
    }

    const claims = claimTextBySeat(proposals);
    await this.store.appendEvent(runId, {
      runId,
      type: "research.started",
      payload: {
        query: request.question,
        claimSeats: Object.keys(claims)
      }
    });

    const evidence = await gatherForRun({
      research: true,
      query: request.question,
      mode,
      claims,
      overrides: request.researchOptions
    });
    if (!evidence) {
      return undefined;
    }
    await this.store.setEvidence(runId, evidence);

    if (evidence.status === "empty") {
      await this.store.appendEvent(runId, {
        runId,
        type: "research.failed",
        payload: {
          query: evidence.query,
          status: evidence.status
        }
      });
      return evidence;
    }

    await this.store.appendEvent(runId, {
      runId,
      type: "research.completed",
      payload: {
        query: evidence.query,
        status: evidence.status,
        itemCount: evidence.items.length
      }
    });

    return evidence;
  }

  private async collectCritiques(
    runId: string,
    providers: CouncilProvider[],
    proposals: Proposal[],
    request: RunRequest,
    evidence: EvidenceBundle | undefined,
    round: number,
    priorNote: string
  ): Promise<{ critiques: Critique[]; stripped: number }> {
    let stripped = 0;
    const critiques = await settleSeatTasks(
      providers.map((provider, index) => ({
        agentId: provider.agentId,
        modelName: provider.modelName,
        run: async () => {
          const target = proposals[(index + 1) % proposals.length];
          await this.store.appendEvent(runId, {
            runId,
            type: "critique.started",
            agentId: provider.agentId,
            payload: {
              targetAgentId: target.agentId,
              round
            }
          });

          let outputTrace: OutputTrace | undefined;
          let drafted;
          try {
            drafted = await provider.critique({
              question: request.question,
              context: [contextForSeat(request, provider.agentId), priorNote].filter(Boolean).join("\n\n").slice(0, 12000),
              target,
              peers: proposals.filter((proposal) => proposal.agentId !== provider.agentId),
              evidence,
              lens: request.lens,
              onOutputTrace: (trace) => {
                outputTrace = trace;
              }
            });
          } catch (error) {
            const failure = outputFailurePayload(error);
            await this.store.appendEvent(runId, {
              runId,
              type: "critique.failed",
              agentId: provider.agentId,
              payload: {
                message: failure.message,
                ...(failure.outputTrace ? { outputTrace: failure.outputTrace } : {})
              }
            });
            throw error;
          }
          const sanitizedFindings = stripUnknownFindings(drafted.evidenceFindings, evidence);
          stripped += sanitizedFindings.stripped;
          const critique = {
            ...drafted,
            evidenceFindings: sanitizedFindings.findings
          };

          await this.store.appendEvent(runId, {
            runId,
            type: "critique.completed",
            agentId: provider.agentId,
            payload: {
              critique,
              round,
              ...(outputTrace ? { outputTrace } : {}),
              unknownEvidenceIdsStripped: sanitizedFindings.stripped
            }
          });

          return critique;
        }
      })),
      "Critique stage"
    );

    return { critiques, stripped };
  }

  private async streamText(runId: string, agentId: AgentId, text: string): Promise<void> {
    const words = text.split(/\s+/).filter(Boolean);
    const chunkSize = 10;

    for (let index = 0; index < words.length; index += chunkSize) {
      const chunk = `${words.slice(index, index + chunkSize).join(" ")} `;
      await this.store.appendEvent(runId, {
        runId,
        type: "proposal.delta",
        agentId,
        payload: {
          delta: chunk
        }
      });

      await wait(40);
    }
  }
}

function claimTextBySeat(proposals: Proposal[]): SeatClaimText {
  const claims: SeatClaimText = {};
  for (const seat of ["gpt", "claude", "grok"] as const) {
    const proposal = proposals.find((item) => item.agentId === seat);
    const text = seatClaimText(proposal?.claims.map((claim) => claim.statement) ?? []);
    if (text) claims[seat] = text;
  }
  return claims;
}

function configurationSnapshot(providers: CouncilProvider[]) {
  return providers.map((provider) => ({
    seatId: provider.agentId,
    providerId: provider.providerName,
    modelId: provider.modelName
  }));
}

function chooseJudgeProvider(providers: CouncilProvider[]): CouncilProvider {
  const preferredOrder: AgentId[] = ["claude", "gpt", "grok", "voxis"];

  for (const preferred of preferredOrder) {
    const provider = providers.find((candidate) => candidate.agentId === preferred);
    if (provider) {
      return provider;
    }
  }

  return providers[0];
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
