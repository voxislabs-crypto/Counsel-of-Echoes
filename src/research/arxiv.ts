import type { ResearchFetch } from "./safeFetch.js";
import type { ScholarPaper } from "./scholar.js";

const ARXIV_URL = "https://export.arxiv.org/api/query";
const ARXIV_GAP_MS = 3_000;
const MAX_TERMS = 8;

const ARXIV_HEADERS = {
  Accept: "application/atom+xml, application/xml, text/xml",
  "User-Agent": "CounselOfEchoes/0.1 (research; local)"
};

const STOP_WORDS = new Set([
  "a", "an", "the", "of", "is", "are", "was", "were", "be", "to", "for", "in", "on",
  "and", "or", "vs", "by", "at", "as", "it", "its", "if", "from", "with", "that",
  "this", "what", "how", "why", "who", "which", "when", "where", "should", "would",
  "could", "does", "did", "do", "than", "then", "into", "over", "under", "about",
  "between", "versus"
]);

const ARXIV_ID = /^(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)$/i;

export type ArxivPace = { lastAt: number };

const processPace: ArxivPace = { lastAt: 0 };

export function arxivSearchExpression(text: string): string | undefined {
  const words: string[] = [];
  for (const word of text.replace(/[^A-Za-z0-9]+/g, " ").split(" ")) {
    const term = word.trim();
    if (term.length < 3 || STOP_WORDS.has(term.toLowerCase())) continue;
    if (words.some((existing) => existing.toLowerCase() === term.toLowerCase())) continue;
    words.push(term);
    if (words.length === MAX_TERMS) break;
  }
  if (words.length === 0) return undefined;

  const phrase = longestProperRun(words);
  if (phrase.length >= 2) return `all:"${phrase.join(" ")}"`;
  const chosen = phrase.length === 1
    ? [phrase[0], ...words.filter((word) => word !== phrase[0]).slice(-2)]
    : words.slice(-3);
  return chosen.map((term) => `all:${term}`).join(" AND ");
}

function longestProperRun(words: string[]): string[] {
  let best: string[] = [];
  let current: string[] = [];
  for (const word of words) {
    if (word[0] === word[0].toUpperCase() && word[0] !== word[0].toLowerCase()) {
      current.push(word);
      if (current.length > best.length) best = [...current];
      continue;
    }
    current = [];
  }
  return best;
}

export function arxivSearchUrl(text: string): string | undefined {
  const expression = arxivSearchExpression(text);
  if (!expression) return undefined;
  const url = new URL(ARXIV_URL);
  url.searchParams.set("search_query", expression);
  url.searchParams.set("start", "0");
  url.searchParams.set("max_results", "8");
  return url.toString();
}

export function parseArxivAtom(xml: string): ScholarPaper[] {
  const entries = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
  return entries.flatMap((entry) => {
    const id = tagText(entry, "id");
    const arxivId = id.match(/arxiv\.org\/abs\/([^<\s"]+)/i)?.[1];
    if (!arxivId || !ARXIV_ID.test(arxivId)) return [];
    const title = collapse(tagText(entry, "title"));
    const abstract = collapse(tagText(entry, "summary"));
    if (!title || !abstract) return [];
    const published = tagText(entry, "published") || tagText(entry, "updated");
    const year = Number(published.slice(0, 4));
    const doi = tagText(entry, "arxiv:doi") || undefined;
    return [{
      title,
      abstract,
      url: `https://arxiv.org/abs/${arxivId}`,
      arxivId,
      doi,
      citationCount: 0,
      year: Number.isInteger(year) ? year : undefined
    }];
  });
}

// One arXiv request. The export API asks for at least three seconds between calls.
export async function searchArxivPapers(
  query: string,
  deps: {
    fetchText: ResearchFetch;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    pace?: ArxivPace;
  }
): Promise<ScholarPaper[]> {
  const url = arxivSearchUrl(query);
  if (!url) return [];

  const pace = deps.pace ?? processPace;
  const now = deps.now ?? Date.now;
  const elapsed = pace.lastAt > 0 ? now() - pace.lastAt : ARXIV_GAP_MS;
  const wait = Math.min(ARXIV_GAP_MS, Math.max(0, ARXIV_GAP_MS - elapsed));
  if (wait > 0) await (deps.sleep ?? delay)(wait);
  pace.lastAt = now();

  const xml = await deps.fetchText(url, ARXIV_HEADERS);
  return parseArxivAtom(xml);
}

function tagText(entry: string, name: string): string {
  const match = entry.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  return match ? decode(match[1]) : "";
}

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function decode(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
