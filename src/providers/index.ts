import { agentProfiles } from "../core/agents.js";
import type { AgentId } from "../core/agents.js";
import type { CouncilProvider, ProviderMode } from "./types.js";
import { LiveProvider } from "./liveProvider.js";
import { MockProvider } from "./mockProvider.js";
import { createOllamaProvider } from "./ollamaProvider.js";
import { ProviderRegistry } from "./registry.js";
import type { SeatBinding } from "./seatBindings.js";

const councilSeats = ["gpt", "claude", "grok"] as const;

export type RuntimeConfig = {
  port: number;
  providerMode: ProviderMode;
  // Retained for configuration compatibility. It does not add a council seat.
  includeVoxis: boolean;
  ollamaUrl: string;
  openAiKey?: string;
  openAiModel: string;
  anthropicKey?: string;
  anthropicModel: string;
  xAiKey?: string;
  xAiModel: string;
  groqKey?: string;
  groqModel?: string;
  nvidiaKey?: string;
  nvidiaModel?: string;
  openrouterKey?: string;
  openrouterModel?: string;
  cohereKey?: string;
  cohereModel?: string;
  cloudflareKey?: string;
  cloudflareModel?: string;
  baselineAgent: AgentId;
  voxisContext: boolean;
  voxisUrl: string;
  voxisSecret?: string;
  voxisTimeoutMs: number;
  voxisMaxChars: number;
};

export function readRuntimeConfig(): RuntimeConfig {
  return {
    port: Number(process.env.PORT ?? 5000),
    providerMode: readProviderMode(process.env.COE_PROVIDER_MODE),
    includeVoxis: process.env.COE_INCLUDE_VOXIS === "true",
    ollamaUrl: process.env.OLLAMA_URL ?? "http://localhost:11434",
    openAiKey: process.env.OPENAI_API_KEY,
    openAiModel: process.env.OPENAI_MODEL ?? "gpt-4.1-mini",
    anthropicKey: process.env.ANTHROPIC_API_KEY,
    anthropicModel: process.env.ANTHROPIC_MODEL ?? "claude-3-7-sonnet-latest",
    xAiKey: process.env.XAI_API_KEY,
    xAiModel: process.env.XAI_MODEL ?? "grok-3-mini",
    groqKey: process.env.GROQ_API_KEY,
    groqModel: process.env.GROQ_MODEL ?? "openai/gpt-oss-120b",
    nvidiaKey: process.env.NVIDIA_API_KEY,
    nvidiaModel: process.env.NVIDIA_MODEL ?? "nvidia/nemotron-nano-9b-v2",
    openrouterKey: process.env.OPENROUTER_API_KEY,
    openrouterModel: process.env.OPENROUTER_MODEL ?? "openrouter/auto",
    cohereKey: process.env.COHERE_API_KEY,
    cohereModel: process.env.COHERE_MODEL ?? "command-a-plus-05-2026",
    cloudflareKey: process.env.CLOUDFLARE_API_TOKEN,
    cloudflareModel: process.env.CLOUDFLARE_MODEL ?? "@cf/zai-org/glm-4.7-flash",
    baselineAgent: readBaselineAgent(process.env.COE_BASELINE_AGENT),
    voxisContext: process.env.VOXIS_CONTEXT !== "false",
    voxisUrl: process.env.VOXIS_URL ?? "http://127.0.0.1:3101",
    voxisSecret: process.env.VOXIS_INTERNAL_SECRET,
    voxisTimeoutMs: readBoundedInt(process.env.VOXIS_TIMEOUT_MS, 1200, 200, 4000),
    voxisMaxChars: readBoundedInt(process.env.VOXIS_MAX_CHARS, 700, 500, 800)
  };
}

export function readProviderMode(value: string | undefined): ProviderMode {
  if (value === undefined || value.trim() === "") return "live";
  if (value === "live" || value === "ollama" || value === "mock") return value;
  throw new Error(`Unsupported COE_PROVIDER_MODE '${value}'. Use live or ollama; mock is reserved for explicit test/experimental runs.`);
}

export function createProviders(config: RuntimeConfig, modeOverride?: ProviderMode): CouncilProvider[] {
  const mode = modeOverride ?? config.providerMode;

  if (mode === "ollama") {
    // Three local seats only. Voxis stays a context supplier, not a fourth inference.
    return assertCouncilSeats(councilSeats.map((agentId) => createOllamaProvider({
      agentId,
      baseUrl: config.ollamaUrl,
      systemPrompt: seatSystemPrompt(agentId)
    })));
  }

  if (mode === "live") {
    const providers = councilSeats.map((agentId) => {
      const provider = liveProviderFor(config, agentId);
      if (!provider) {
        throw new Error(`Live provider credentials are missing for the ${agentId} seat. Configure its provider binding and credential; production never substitutes a mock seat.`);
      }
      return provider;
    });
    return assertCouncilSeats(providers);
  }

  if (mode === "mock") {
    return assertCouncilSeats(councilSeats.map((agentId) => new MockProvider(agentId)));
  }

  throw new Error("Ollama providers must be created through explicit seat bindings.");
}

export function createProviderForAgent(
  config: RuntimeConfig,
  agentId: AgentId,
  modeOverride?: ProviderMode
): CouncilProvider {
  const providers = createProviders(config, modeOverride);
  return providers.find((provider) => provider.agentId === agentId) ?? providers[0];
}

export function createBoundProviders(
  config: RuntimeConfig,
  registry: ProviderRegistry,
  bindings: SeatBinding[]
): CouncilProvider[] {
  const expectedSeats = ["gpt", "claude", "grok"] as const;
  const voting = bindings.filter((binding): binding is SeatBinding & { seatId: (typeof expectedSeats)[number] } =>
    binding.seatId === "gpt" || binding.seatId === "claude" || binding.seatId === "grok");
  if (voting.length !== expectedSeats.length || expectedSeats.some((seatId) => !voting.some((item) => item.seatId === seatId))) {
    throw new Error("Assign a configured provider and model to each of the three Council seats before starting a run.");
  }

  const providers = voting.map((binding) => {
    const provider = registry.get(binding.providerId, config);
    if (!provider.enabled) throw new Error(`${binding.providerId} is disabled but assigned to ${binding.seatId}.`);
    if (binding.providerId === "ollama") {
      return createOllamaProvider({
        agentId: binding.seatId,
        baseUrl: provider.endpoint,
        systemPrompt: seatSystemPrompt(binding.seatId)
      }, binding.modelId);
    }
    if (!provider.apiKey) throw new Error(`${binding.providerId} has no configured API key.`);
    return new LiveProvider({
      kind: binding.providerId,
      apiKey: provider.apiKey,
      endpoint: provider.endpoint,
      modelName: binding.modelId,
      agentId: binding.seatId
    });
  });

  return assertCouncilSeats(providers);
}

function liveProviderFor(config: RuntimeConfig, agentId: (typeof councilSeats)[number]): LiveProvider | undefined {
  if (agentId === "gpt" && config.openAiKey) {
    return new LiveProvider({
      kind: "openai",
      apiKey: config.openAiKey,
      modelName: config.openAiModel,
      agentId
    });
  }
  if (agentId === "claude" && config.anthropicKey) {
    return new LiveProvider({
      kind: "anthropic",
      apiKey: config.anthropicKey,
      modelName: config.anthropicModel,
      agentId
    });
  }
  if (agentId === "grok" && config.xAiKey) {
    return new LiveProvider({
      kind: "xai",
      apiKey: config.xAiKey,
      modelName: config.xAiModel,
      agentId
    });
  }
  return undefined;
}

function assertCouncilSeats(providers: CouncilProvider[]): CouncilProvider[] {
  const ids = providers.map((provider) => provider.agentId);
  const missing = councilSeats.filter((seatId) => !ids.includes(seatId));
  if (providers.length !== councilSeats.length || missing.length > 0 || ids.includes("voxis")) {
    throw new Error("The council must run exactly the three reasoning seats.");
  }
  return providers;
}

export function providerModeFor(providers: CouncilProvider[]): ProviderMode {
  if (providers.every((provider) => provider.mode === "ollama")) return "ollama";
  return providers.every((provider) => provider.mode === "mock") ? "mock" : "live";
}

function seatSystemPrompt(agentId: (typeof councilSeats)[number]): string {
  const profile = agentProfiles[agentId];
  const voice = agentId === "grok"
    ? " Tone: direct, impatient, sarcastic, and brutally honest. Cut bullshit and refuse analysis paralysis."
    : "";

  return `You are ${profile.label}, seat ${profile.seat}. ${profile.role} Critique lens: ${profile.critiqueLens}.${voice}`;
}

function readBoundedInt(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

function readBaselineAgent(value: string | undefined): AgentId {
  switch (value) {
    case "claude":
    case "grok":
    case "voxis":
      return value;
    default:
      return "gpt";
  }
}