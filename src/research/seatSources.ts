import type { AgentId } from "../core/agents.js";
import type { EvidenceRetrieval } from "./collectEvidence.js";
import { loadRedditEvidence, type RedditClient } from "./reddit.js";
import { loadScholarEvidence, type ScholarClient } from "./scholar.js";
import type { SourceKind } from "./schemas.js";
import { loadWikipediaEvidence, type WikipediaClient } from "./wikipedia.js";

export type SourceClients = {
  wikipedia?: WikipediaClient;
  reddit?: RedditClient;
  scholar?: ScholarClient;
};

export type SeatSourceAdapter = {
  seat: "gpt" | "claude" | "grok";
  sourceKind: SourceKind;
  retrieve(query: string, clients?: SourceClients, claim?: string, signal?: AbortSignal): Promise<EvidenceRetrieval>;
};

// The Strategist reads Wikipedia, the Analyst reads Semantic Scholar,
// and the Chaos Gremlin reads Reddit. One research-on run shares all three.
export const strategistSource: SeatSourceAdapter = {
  seat: "gpt",
  sourceKind: "wikipedia",
  retrieve(query, clients, claim, signal) {
    return loadWikipediaEvidence(query, clients?.wikipedia, claim, signal);
  }
};

export const analystSource: SeatSourceAdapter = {
  seat: "claude",
  sourceKind: "scholar",
  retrieve(query, clients, claim, signal) {
    return loadScholarEvidence({ query, claim, client: clients?.scholar, signal });
  }
};

export const gremlinSource: SeatSourceAdapter = {
  seat: "grok",
  sourceKind: "reddit",
  retrieve(query, clients, claim, signal) {
    return loadRedditEvidence({ query, claim, client: clients?.reddit, signal });
  }
};

const adapters: Partial<Record<SeatSourceAdapter["seat"], SeatSourceAdapter>> = {
  gpt: strategistSource,
  claude: analystSource,
  grok: gremlinSource
};

export function sourceAdapterFor(seat: AgentId): SeatSourceAdapter | undefined {
  if (seat === "voxis") return undefined;
  return adapters[seat];
}
