import type { AgentId } from "../core/agents.js";
import type { Critique, Proposal, ResolutionTraceItem, Synthesis } from "../core/schemas.js";
import type { CouncilLens } from "./codeLens.js";
import type { OutputTrace } from "./outputRecovery.js";
import type { EvidenceBundle } from "../research/schemas.js";

export type ProviderMode = "mock" | "live" | "ollama";

export type ProposalInput = {
  question: string;
  context: string;
  peers: AgentId[];
  evidence?: EvidenceBundle;
  voxisContext?: string;
  lens?: CouncilLens;
  signal?: AbortSignal;
  onOutputTrace?: (trace: OutputTrace) => void;
};

export type CritiqueInput = {
  question: string;
  context: string;
  target: Proposal;
  peers: Proposal[];
  evidence?: EvidenceBundle;
  lens?: CouncilLens;
  signal?: AbortSignal;
  onOutputTrace?: (trace: OutputTrace) => void;
};

export type SynthesisInput = {
  question: string;
  context: string;
  proposals: Proposal[];
  critiques: Critique[];
  resolutionTrace: ResolutionTraceItem[];
  evidence?: EvidenceBundle;
  lens?: CouncilLens;
  signal?: AbortSignal;
  onOutputTrace?: (trace: OutputTrace) => void;
};

export interface CouncilProvider {
  agentId: AgentId;
  providerName: string;
  modelName: string;
  mode: ProviderMode;
  // Non-secret origin captured for the run snapshot. Credentials stay off this field.
  endpoint: string;
  propose(input: ProposalInput): Promise<Proposal>;
  critique(input: CritiqueInput): Promise<Critique>;
  synthesize(input: SynthesisInput): Promise<Synthesis>;
  // Raw text for a caller-supplied contract. Diff review parses this itself.
  // Proposal recovery must not run on it.
  respond(prompt: string, signal?: AbortSignal): Promise<string>;
}