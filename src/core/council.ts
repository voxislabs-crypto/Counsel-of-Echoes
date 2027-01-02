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
import { isProviderAbort, throwIfAborted } from "../providers/providerSignal.js";
import { createBoundProviders, createProviders, providerModeFor, type RuntimeConfig } from "../providers/index.js";
import type { ProviderRegistry } from "../providers/registry.js";
import type { SeatBindingStore } from "../providers/seatBindings.js";
import { RunStore } from "../store/runStore.js";
import { gatherForRun, researchRequested, stripUnknownEvidenceIds, stripUnknownFindings, type SeatClaimText } from "../research/service.js";
import { seatClaimText } from "../research/searchText.js";
import type { EvidenceBundle } from "../research/schemas.js";
import { prepareAdvisoryContext } from "../intelligence/advisory.js";
import { renderSeatContext, voxisMaterialsForSeat } from "../intelligence/contextAdapters.js";
import {
  createVoxisContextClient,
  loadSeatContexts,
  moodDeltaForBand,
  type VoxisContextClient
} from "../providers/voxisContext.js";
import {
  closeChamberWorkspace,
  noteWorkspaceRead,
  openChamberWorkspace,
  publishBundleEvidence,
  publishCritique,
  recordPrivateDraft,
  releasePrivateDrafts
} from "../intelligence/chamberWorkspace.js";

function prepareRunRequest(input: unknown): RunRequest {
  const request = runRequestSchema.parse(input);
  if (!request.advisory) return request;
  const maxContextChars = request.contextBudgetChars ?? 12000;
  return {
    ...request,
    context: prepareAdvisoryContext(request.context, request.advisory, maxContextChars),
    ...(request.seatContexts ? {
      seatContexts: Object.fromEntries(
        Object.entries(request.seatContexts).map(([seatId, context]) => [
          seatId,
          prepareAdvisoryContext(context, request.advisory!, maxContextChars)
        ])
      )
    } : {})
  };
}

function contextForSeat(request: RunRequest, agentId: string): string {
  const overlay = request.seatContexts?.[agentId];
  if (typeof overlay === "string" && overlay.length > 0) return overlay;
  return request.context;
}

export class CouncilService {
  private readonly voxis: VoxisContextClient;
  private readonly runControllers = new Map<string, AbortController>();

  constructor(
    private readonly store: RunStore,
    private readonly config: RuntimeConfig,
    voxis: VoxisContextClient = createVoxisContextClient(config),
    private readonly providerRegistry?: ProviderRegistry,
    private readonly seatBindings?: SeatBindingStore,
    private readonly providerSource?: (mode?: ProviderMode) => CouncilProvider[]
  ) {
    this.voxis = voxis;
  }

  createCollaborationProviders(modeOverride?: ProviderMode): CouncilProvider[] {
    return this.createRunProviders(modeOverride);
  }

  cancelRun(runId: string): boolean {
    const controller = this.runControllers.get(runId);
    if (!controller || controller.signal.aborted) return false;
    controller.abort();
    return true;
  }

  async startRun(input: unknown): Promise<{ runId: string; mode: ProviderMode; agents: AgentId[] }> {
    const request = prepareRunRequest(input);
    const providers = this.createRunProviders(request.mode);
    const mode = providerModeFor(providers);
    const snapshot = configurationSnapshot(providers);
    const record = this.store.createRun({ ...request, mode }, snapshot);
    const controller = this.beginRun(record.runId);

    try {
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
    } catch (error) {
      this.finishRun(record.runId, controller);
      throw error;
    }

    void this.execute(record.runId, request, providers, mode, controller.signal, controller);

    return {
      runId: record.runId,
      mode,
      agents: providers.map((provider) => provider.agentId)
    };
  }

  async runAndWait(input: unknown): Promise<RunRecord> {
    const request = prepareRunRequest(input);
    const providers = this.createRunProviders(request.mode);
    const mode = providerModeFor(providers);
    const snapshot = configurationSnapshot(providers);
    const record = this.store.createRun({ ...request, mode }, snapshot);
    const controller = this.beginRun(record.runId);

    try {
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
    } catch (error) {
      this.finishRun(record.runId, controller);
      throw error;
    }

    await this.execute(record.runId, request, providers, mode, controller.signal, controller);

    return this.store.getRun(record.runId) ?? record;
  }

  private async recordAdvisoryInput(runId: string, request: RunRequest): Promise<void> {
    if (!request.advisory) return;
    await this.store.appendEvent(runId, {
      runId,
      type: "advisory.input",
      payload: {
        voting: false,
        authority: "advisory_only",
        count: request.advisory.items.length,
        items: request.advisory.items.map((item) => ({
          id: item.id,
          sourceKind: item.sourceKind,
          sourceRef: item.sourceRef,
          author: item.author,
          trust: item.trust,
          receivedAt: item.receivedAt
        }))
      }
    });
  }

  private beginRun(runId: string): AbortController {
    const controller = new AbortController();
    this.runControllers.set(runId, controller);
    return controller;
  }

  private finishRun(runId: string, controller: AbortController): void {
    if (this.runControllers.get(runId) === controller) {
      this.runControllers.delete(runId);
    }
  }

  private async execute(
    runId: string,
    request: RunRequest,
    providers: CouncilProvider[],
    mode: ProviderMode,
    signal: AbortSignal,
    controller: AbortController
  ): Promise<void> {
    let synthesisOutputTrace: OutputTrace | undefined;
    try {
      await this.store.setStatus(runId, "running");
      if (request.workspace) await openChamberWorkspace(this.store, runId, request.question);
      await this.recordAdvisoryInput(runId, request);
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
        mode === "ollama" && this.config.voxisContext && !request.disableVoxisIntegration,
        signal
      );
      throwIfAborted(signal);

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
            throwIfAborted(signal);
            const rawVoxisContext = voxisContexts.get(provider.agentId) || "";
            const voxisContext = renderSeatContext(
              voxisMaterialsForSeat(provider.agentId, rawVoxisContext, new Date().toISOString()),
              this.config.voxisMaxChars
            );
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
                signal,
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

            await this.streamText(runId, provider.agentId, proposal.summary, signal);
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
            if (request.workspace) await recordPrivateDraft(this.store, runId, proposal);

            return proposal;
          }
        })),
        "Proposal stage",
        { sequential: mode === "ollama" }
      );

      if (request.workspace) await releasePrivateDrafts(this.store, runId);
      throwIfAborted(signal);
      const evidence = await this.gatherEvidence(runId, request, mode, proposals, signal);
      if (request.workspace) await publishBundleEvidence(this.store, runId, evidence);
      throwIfAborted(signal);

      const firstPass = await this.collectCritiques(runId, providers, proposals, request, evidence, 1, "", signal);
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
            priorCritiqueNote(critiques),
            signal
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

      throwIfAborted(signal);
      const judgeProvider = chooseJudgeProvider(providers, request.judgeAgentId);
      await this.store.appendEvent(runId, {
        runId,
        type: "synthesis.started",
        payload: {
          proposalCount: proposals.length,
          critiqueCount: critiques.length,
          judgeAgentId: judgeProvider.agentId,
          judgeSelection: request.judgeAgentId ? "explicit" : "legacy_preference",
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
          lens: request.lens,
          signal,
          onOutputTrace: (trace) => { synthesisOutputTrace = trace; }
        });
      } catch (error) {
        if (signal.aborted || isProviderAbort(error) || mode !== "mock") throw error;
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
          synthesis,
          ...(synthesisOutputTrace ? { outputTrace: synthesisOutputTrace } : {})
        }
      });
      if (request.workspace) await closeChamberWorkspace(this.store, runId, synthesis);

      if (mode === "ollama" && this.config.voxisContext && !request.disableVoxisIntegration) {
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
      const message = signal.aborted
        ? "Run cancelled."
        : error instanceof Error ? error.message : "Unknown council failure";
      await this.store.appendEvent(runId, {
        runId,
        type: "run.failed",
        payload: {
          message,
          ...(synthesisOutputTrace ? { outputTrace: synthesisOutputTrace } : {})
        }
      });
      await this.store.setStatus(runId, "failed", message);
    } finally {
      this.finishRun(runId, controller);
    }
  }

  private createRunProviders(modeOverride?: ProviderMode): CouncilProvider[] {
    if (this.providerSource) return this.providerSource(modeOverride);
    const bindings = this.seatBindings?.getBindings() ?? [];
    const requestedMode = modeOverride ?? this.config.providerMode;
    if (requestedMode === "live") {
      if (!this.providerRegistry || bindings.length === 0) {
        throw new Error("Zero-cost live mode requires explicit provider and model bindings for every Council seat.");
      }
      const nonFreeBindings = bindings.filter(
        (binding) => binding.providerId !== "openrouter" || !binding.modelId.endsWith(":free")
      );
      if (nonFreeBindings.length > 0) {
        throw new Error("Zero-cost live mode only permits verified OpenRouter :free model bindings.");
      }
      return createBoundProviders(this.config, this.providerRegistry, bindings);
    }
    if (modeOverride === undefined && bindings.length > 0 && this.providerRegistry) {
      return createBoundProviders(this.config, this.providerRegistry, bindings);
    }
    return createProviders(this.config, modeOverride);
  }

  private async gatherEvidence(
    runId: string,
    request: RunRequest,
    mode: ProviderMode,
    proposals: Proposal[],
    signal?: AbortSignal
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
      overrides: request.researchOptions,
      signal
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
    priorNote: string,
    signal: AbortSignal
  ): Promise<{ critiques: Critique[]; stripped: number }> {
    let stripped = 0;
    const critiques = await settleSeatTasks(
      providers.map((provider, index) => ({
        agentId: provider.agentId,
        modelName: provider.modelName,
        run: async () => {
          throwIfAborted(signal);
          const target = proposals[(index + 1) % proposals.length];
          const workspaceDigest = request.workspace
            ? await noteWorkspaceRead(this.store, runId, provider.agentId)
            : "";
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
              context: [contextForSeat(request, provider.agentId), priorNote, workspaceDigest].filter(Boolean).join("\n\n").slice(0, 12000),
              target,
              peers: proposals.filter((proposal) => proposal.agentId !== provider.agentId),
              evidence,
              lens: request.lens,
              signal,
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
          if (request.workspace) await publishCritique(this.store, runId, critique);

          return critique;
        }
      })),
      "Critique stage"
    );

    return { critiques, stripped };
  }

  private async streamText(runId: string, agentId: AgentId, text: string, signal: AbortSignal): Promise<void> {
    const words = text.split(/\s+/).filter(Boolean);
    const chunkSize = 10;

    for (let index = 0; index < words.length; index += chunkSize) {
      throwIfAborted(signal);
      const chunk = `${words.slice(index, index + chunkSize).join(" ")} `;
      await this.store.appendEvent(runId, {
        runId,
        type: "proposal.delta",
        agentId,
        payload: {
          delta: chunk
        }
      });

      await wait(40, signal);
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
    modelId: provider.modelName,
    endpoint: provider.endpoint
  }));
}

function chooseJudgeProvider(providers: CouncilProvider[], requestedAgentId?: AgentId): CouncilProvider {
  if (requestedAgentId) {
    const requested = providers.find((candidate) => candidate.agentId === requestedAgentId);
    if (!requested) throw new Error("Requested synthesis Judge seat '" + requestedAgentId + "' is not present in this run.");
    return requested;
  }

  const preferredOrder: AgentId[] = ["claude", "gpt", "grok"];
  for (const preferred of preferredOrder) {
    const provider = providers.find((candidate) => candidate.agentId === preferred);
    if (provider) return provider;
  }
  return providers[0];
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const error = new Error("Run cancelled.");
      error.name = "AbortError";
      reject(error);
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
