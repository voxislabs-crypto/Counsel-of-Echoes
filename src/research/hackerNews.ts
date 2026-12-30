import { isRunCancellation, throwIfAborted } from "../providers/providerSignal.js";
import { collectEvidenceItems, MAX_EVIDENCE_ITEMS, type EvidenceRetrieval } from "./collectEvidence.js";
import { buildSourceQuery } from "./searchText.js";
import { htmlToText, safeFetch } from "./safeFetch.js";
import type { SearchLead } from "./types.js";

const SEARCH_URL = "https://hn.algolia.com/api/v1/search";
const HEADERS = {
  Accept: "application/json",
  "User-Agent": "CounselOfEchoes/0.1 (research; local)"
};

export type HackerNewsHit = {
  objectID: string;
  title?: string;
  story_title?: string;
  comment_text?: string;
  story_text?: string;
  url?: string;
  story_url?: string;
  story_id?: number;
  points?: number;
  created_at?: string;
};

export type HackerNewsSearchRequest = {
  query: string;
  signal?: AbortSignal;
};

export type HackerNewsClient = {
  search?: (input: HackerNewsSearchRequest) => Promise<HackerNewsHit[]>;
  now?: () => string;
};

export function buildHackerNewsSearchText(question: string, claim?: string): string {
  return buildSourceQuery(question, claim);
}

/** Live community evidence from Hacker News' public Algolia search API. */
export async function loadHackerNewsEvidence(input: {
  query: string;
  claim?: string;
  client?: HackerNewsClient;
  signal?: AbortSignal;
}): Promise<EvidenceRetrieval> {
  try {
    throwIfAborted(input.signal);
    const query = buildHackerNewsSearchText(input.query, input.claim);
    if (!query) return { items: [], failed: 0 };

    const search = input.client?.search ?? defaultSearch;
    const hits = await search({ query, signal: input.signal });
    throwIfAborted(input.signal);

    const leads: SearchLead[] = hits.flatMap((hit) => {
      const title = (hit.story_title ?? hit.title ?? "").trim();
      const comment = htmlToText(hit.comment_text ?? "");
      const story = htmlToText(hit.story_text ?? "");
      const excerpt = comment || story || [
        title,
        hit.story_url ?? hit.url ?? "",
        typeof hit.points === "number" ? `Points: ${hit.points}` : ""
      ].filter(Boolean).join(" — ");
      const id = hit.story_id ?? hit.objectID;
      if (!title || !excerpt || !/^\d+$/.test(String(id))) return [];
      return [{
        title,
        url: `https://news.ycombinator.com/item?id=${id}`,
        snippet: excerpt
      }];
    });

    const nowIso = input.client?.now?.() ?? new Date().toISOString();
    return collectEvidenceItems(leads.slice(0, MAX_EVIDENCE_ITEMS), "hackernews", async (lead) => lead.snippet, () => nowIso);
  } catch (error) {
    if (isRunCancellation(error)) throw error;
    return { items: [], failed: 1, error: error instanceof Error ? error.message : "Hacker News retrieval failed." };
  }
}

async function defaultSearch(input: HackerNewsSearchRequest): Promise<HackerNewsHit[]> {
  const url = new URL(SEARCH_URL);
  url.searchParams.set("query", input.query);
  url.searchParams.set("tags", "comment");
  url.searchParams.set("hitsPerPage", "20");
  const response = await safeFetch(url.toString(), input.signal, HEADERS);
  const body = JSON.parse(response.text) as { hits?: HackerNewsHit[] };
  return Array.isArray(body.hits) ? body.hits : [];
}
