import { searchArxivPapers, type ArxivPace } from "./arxiv.js";
import { collectEvidenceItems, MAX_EVIDENCE_ITEMS, type EvidenceRetrieval } from "./collectEvidence.js";
import { buildSourceQuery } from "./searchText.js";
import { fetchPublicText, SafeFetchError, type ResearchFetch } from "./safeFetch.js";
import type { SearchLead } from "./types.js";

const SEARCH_URL = "https://api.semanticscholar.org/graph/v1/paper/search";
const SCHOLAR_RETRY_MAX_MS = 2_000;
const SCHOLAR_HEADERS = {
  Accept: "application/json",
  "User-Agent": "CounselOfEchoes/0.1 (research; local)"
};

export type ScholarPaper = {
  title: string;
  abstract: string;
  url: string;
  paperId?: string;
  doi?: string;
  arxivId?: string;
  citationCount: number;
  year?: number;
};

export type ScholarSearchRequest = {
  query: string;
};

export type ScholarClient = {
  search?: (input: ScholarSearchRequest) => Promise<ScholarPaper[]>;
  now?: () => string;
  env?: NodeJS.ProcessEnv;
  fetchText?: ResearchFetch;
  sleep?: (ms: number) => Promise<void>;
  arxivPace?: ArxivPace;
};

export function buildScholarSearchText(question: string, claim?: string): string {
  return buildSourceQuery(question, claim);
}

// Analyst retrieval. Semantic Scholar is tried first. An empty or refused
// result falls back to one arXiv search. A caller-supplied search does not.
export async function loadScholarEvidence(input: {
  query: string;
  claim?: string;
  client?: ScholarClient;
}): Promise<EvidenceRetrieval> {
  try {
    const query = buildScholarSearchText(input.query, input.claim);
    if (!query) return { items: [], failed: 0 };

    const search = input.client?.search ?? ((request: ScholarSearchRequest) => defaultSearch(request, input.client));
    const papers = await search({ query });
    const chosen = rankPapers(papers).slice(0, MAX_EVIDENCE_ITEMS);
    const nowIso = input.client?.now?.() ?? new Date().toISOString();
    const leads: SearchLead[] = [];
    let failed = 0;

    for (const paper of chosen) {
      const url = scholarSourceUrl(paper);
      if (!url || !paper.abstract.trim() || !paper.title.trim()) {
        failed += 1;
        continue;
      }
      leads.push({
        title: paper.title.trim(),
        url,
        snippet: paper.abstract
      });
    }

    const collected = await collectEvidenceItems(
      leads,
      "scholar",
      async (lead) => lead.snippet,
      () => nowIso
    );
    return {
      items: collected.items,
      failed: failed + collected.failed
    };
  } catch {
    return { items: [], failed: 0 };
  }
}

export function scholarSourceUrl(paper: Pick<ScholarPaper, "doi" | "arxivId" | "url" | "paperId">): string | undefined {
  const doi = paper.doi?.trim();
  if (doi && /^10\.\d{4,9}\/\S+$/.test(doi)) {
    return `https://doi.org/${doi}`;
  }

  const arxiv = paper.arxivId?.trim().replace(/^arxiv:/i, "");
  if (arxiv && /^(\d{4}\.\d{4,5}(v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(v\d+)?)$/i.test(arxiv)) {
    return `https://arxiv.org/abs/${arxiv}`;
  }

  const page = paper.url?.trim() ?? "";
  if (/^https:\/\/(?:www\.)?semanticscholar\.org\/paper\/\S+$/.test(page)) {
    return page;
  }

  const paperId = paper.paperId?.trim() ?? "";
  if (/^[a-f0-9]{40}$/i.test(paperId)) {
    return `https://www.semanticscholar.org/paper/${paperId}`;
  }

  return undefined;
}

function rankPapers(papers: ScholarPaper[]): ScholarPaper[] {
  return papers
    .filter((paper) => paper.title.trim().length > 0 && paper.abstract.trim().length > 0 && scholarSourceUrl(paper))
    .sort((left, right) => right.citationCount - left.citationCount || (right.year ?? 0) - (left.year ?? 0));
}

async function defaultSearch(input: ScholarSearchRequest, client?: ScholarClient): Promise<ScholarPaper[]> {
  const env = client?.env ?? process.env;
  const fetchText = client?.fetchText ?? fetchPublicText;
  const sleep = client?.sleep ?? delay;
  try {
    const papers = await searchSemanticScholar(input.query, { env, fetchText, sleep });
    if (papers.some(isUsablePaper)) return papers;
  } catch {
    // The public graph often answers 429. arXiv is the alternate paper source.
  }
  return searchArxivPapers(input.query, {
    fetchText,
    sleep,
    pace: client?.arxivPace
  });
}

async function searchSemanticScholar(
  query: string,
  deps: { env: NodeJS.ProcessEnv; fetchText: ResearchFetch; sleep: (ms: number) => Promise<void> }
): Promise<ScholarPaper[]> {
  const headers = scholarHeaders(deps.env);
  try {
    return await requestScholar(query, headers, deps.fetchText);
  } catch (error) {
    const delayMs = scholarRetryDelay(error, headers["x-api-key"] !== undefined);
    if (delayMs === undefined) throw error;
    await deps.sleep(delayMs);
    return requestScholar(query, headers, deps.fetchText);
  }
}

function scholarHeaders(env: NodeJS.ProcessEnv): Record<string, string> {
  const headers: Record<string, string> = { ...SCHOLAR_HEADERS };
  const key = scholarApiKey(env);
  if (key) headers["x-api-key"] = key;
  return headers;
}

function scholarApiKey(env: NodeJS.ProcessEnv): string | undefined {
  const key = env.SEMANTIC_SCHOLAR_API_KEY?.trim();
  if (!key || key.length > 200 || /[\s]/.test(key)) return undefined;
  return key;
}

function scholarRetryDelay(error: unknown, hasKey: boolean): number | undefined {
  if (!hasKey || !(error instanceof SafeFetchError) || error.status !== 429) return undefined;
  const delayMs = error.retryAfterMs;
  if (delayMs === undefined || delayMs <= 0 || delayMs > SCHOLAR_RETRY_MAX_MS) return undefined;
  return delayMs;
}

async function requestScholar(
  query: string,
  headers: Record<string, string>,
  fetchText: ResearchFetch
): Promise<ScholarPaper[]> {
  const url = new URL(SEARCH_URL);
  url.searchParams.set("query", query);
  url.searchParams.set("limit", "10");
  url.searchParams.set("fields", "paperId,title,abstract,url,externalIds,citationCount,year");
  const text = await fetchText(url.toString(), headers);
  return parseScholarPapers(text);
}

function isUsablePaper(paper: ScholarPaper): boolean {
  return paper.title.trim().length > 0
    && paper.abstract.trim().length > 0
    && scholarSourceUrl(paper) !== undefined;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseScholarPapers(text: string): ScholarPaper[] {
  const body = JSON.parse(text) as { data?: Array<Record<string, unknown>> };
  return (body.data ?? []).flatMap((paper) => {
    const title = typeof paper.title === "string" ? paper.title : "";
    if (!title.trim()) return [];
    const externalIds = paper.externalIds && typeof paper.externalIds === "object"
      ? paper.externalIds as Record<string, unknown>
      : {};
    return [{
      title,
      abstract: typeof paper.abstract === "string" ? paper.abstract : "",
      url: typeof paper.url === "string" ? paper.url : "",
      paperId: typeof paper.paperId === "string" ? paper.paperId : undefined,
      doi: typeof externalIds.DOI === "string" ? externalIds.DOI : undefined,
      arxivId: typeof externalIds.ArXiv === "string" ? externalIds.ArXiv : undefined,
      citationCount: typeof paper.citationCount === "number" ? paper.citationCount : 0,
      year: typeof paper.year === "number" ? paper.year : undefined
    }];
  });
}
