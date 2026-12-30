import { isRunCancellation, throwIfAborted } from "../providers/providerSignal.js";
import { collectEvidenceItems, type EvidenceRetrieval } from "./collectEvidence.js";
import { buildSourceQuery } from "./searchText.js";
import { htmlToText, safeFetch } from "./safeFetch.js";
import type { SearchLead, SearchProvider } from "./types.js";

export type WikipediaClient = {
  search?: (query: string, signal?: AbortSignal) => Promise<SearchLead[]>;
  excerpt?: (title: string, signal?: AbortSignal) => Promise<string>;
  now?: () => string;
};

const API_URL = "https://en.wikipedia.org/w/api.php";

export const wikipediaSearch: SearchProvider = {
  async search(query: string, signal?: AbortSignal): Promise<SearchLead[]> {
    const url = new URL(API_URL);
    url.searchParams.set("action", "query");
    url.searchParams.set("list", "search");
    url.searchParams.set("srsearch", query.slice(0, 300));
    url.searchParams.set("srlimit", "3");
    url.searchParams.set("format", "json");
    url.searchParams.set("utf8", "1");

    const response = await safeFetch(url.toString(), signal);
    const body = JSON.parse(response.text) as {
      query?: {
        search?: Array<{ title?: string; snippet?: string }>;
      };
    };

    return (body.query?.search ?? []).flatMap((hit) => {
      const title = hit.title?.trim();
      if (!title) {
        return [];
      }

      return [{
        title,
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`,
        snippet: htmlToText(hit.snippet ?? "")
      }];
    });
  }
};

export async function fetchWikipediaExcerpt(title: string, signal?: AbortSignal): Promise<string> {
  const url = new URL(API_URL);
  url.searchParams.set("action", "query");
  url.searchParams.set("prop", "extracts");
  url.searchParams.set("explaintext", "1");
  url.searchParams.set("exchars", "800");
  url.searchParams.set("redirects", "1");
  url.searchParams.set("titles", title);
  url.searchParams.set("format", "json");
  url.searchParams.set("utf8", "1");

  const response = await safeFetch(url.toString(), signal);
  const body = JSON.parse(response.text) as {
    query?: {
      pages?: Record<string, { extract?: string; missing?: string }>;
    };
  };
  const page = Object.values(body.query?.pages ?? {}).find((candidate) => candidate.extract && !candidate.missing);
  const extract = page?.extract?.replace(/\s+/g, " ").trim() ?? "";

  if (!extract) {
    throw new Error(`Wikipedia returned no extract for ${title}`);
  }

  return extract;
}

// Strategist retrieval. Source failures are surfaced so production runs cannot confuse an outage with an empty search.
export async function loadWikipediaEvidence(
  query: string,
  client?: WikipediaClient,
  claim?: string,
  signal?: AbortSignal
): Promise<EvidenceRetrieval> {
  throwIfAborted(signal);
  try {
    const search = client?.search ?? ((value: string, requestSignal?: AbortSignal) => wikipediaSearch.search(value, requestSignal));
    const excerpt = client?.excerpt ?? fetchWikipediaExcerpt;
    const leads = await search(buildSourceQuery(query, claim), signal);
    throwIfAborted(signal);
    return collectEvidenceItems(leads, "wikipedia", (lead) => excerpt(lead.title, signal), client?.now);
  } catch (error) {
    if (isRunCancellation(error)) throw error;
    return { items: [], failed: 1, error: error instanceof Error ? error.message : "Wikipedia retrieval failed." };
  }
}
