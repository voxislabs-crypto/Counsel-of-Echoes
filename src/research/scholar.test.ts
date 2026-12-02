import assert from "node:assert/strict";
import test from "node:test";
import { SafeFetchError } from "./safeFetch.js";
import { buildScholarSearchText, loadScholarEvidence, scholarSourceUrl, type ScholarPaper } from "./scholar.js";
import { gather, gatherForRun } from "./service.js";

const now = "2026-11-01T00:00:00.000Z";
const paperId = "a".repeat(40);

function paper(overrides: Partial<ScholarPaper> = {}): ScholarPaper {
  return {
    title: "A measured result",
    abstract: "The abstract states the finding in one paragraph.",
    url: `https://www.semanticscholar.org/paper/A-measured-result/${paperId}`,
    paperId,
    citationCount: 10,
    year: 2020,
    ...overrides
  };
}

test("scholar retrieval keeps three papers and prefers a DOI", async () => {
  const seen: string[] = [];
  const retrieval = await loadScholarEvidence({
    query: "Should a local council prefer reliability?",
    claim: "A dropped seat hides its reasoning.",
    client: {
      now: () => now,
      search: async (input) => {
        seen.push(input.query);
        return [
          paper({
            title: "ArXiv only",
            arxivId: "1706.03762",
            doi: undefined,
            citationCount: 500,
            url: ""
          }),
          paper({
            title: "No abstract",
            abstract: "   ",
            doi: "10.1000/no-abstract",
            citationCount: 900
          }),
          paper({
            title: "No identifier",
            doi: undefined,
            arxivId: undefined,
            url: "",
            paperId: undefined,
            citationCount: 800
          }),
          paper({
            title: "Most cited DOI",
            doi: "10.1145/3292500.3330701",
            citationCount: 40
          }),
          paper({
            title: "Second DOI",
            doi: "10.1145/3292500.3330702",
            citationCount: 30
          }),
          paper({
            title: "Third DOI",
            doi: "10.1145/3292500.3330703",
            citationCount: 20
          }),
          paper({
            title: "Fourth DOI",
            doi: "10.1145/3292500.3330704",
            citationCount: 5
          })
        ];
      }
    }
  });

  assert.deepEqual(seen, [
    "Should a local council prefer reliability? A dropped seat hides its reasoning."
  ]);
  assert.equal(retrieval.failed, 0);
  assert.deepEqual(retrieval.items.map((item) => item.title), [
    "ArXiv only",
    "Most cited DOI",
    "Second DOI"
  ]);
  assert.deepEqual(retrieval.items.map((item) => item.id), ["scholar:1", "scholar:2", "scholar:3"]);
  assert.equal(retrieval.items[0]?.sourceUrl, "https://arxiv.org/abs/1706.03762");
  assert.equal(retrieval.items[1]?.sourceUrl, "https://doi.org/10.1145/3292500.3330701");
  assert.equal(retrieval.items[0]?.sourceKind, "scholar");
  assert.equal(retrieval.items[0]?.retrievedAt, now);
});

test("an arXiv id and a Semantic Scholar page are kept when no DOI is present", () => {
  assert.equal(
    scholarSourceUrl(paper({ doi: "10.1145/3292500.3330701", arxivId: "1706.03762" })),
    "https://doi.org/10.1145/3292500.3330701"
  );
  assert.equal(
    scholarSourceUrl(paper({ doi: undefined, arxivId: "1706.03762", url: "" })),
    "https://arxiv.org/abs/1706.03762"
  );
  assert.equal(
    scholarSourceUrl(paper({ doi: undefined, arxivId: undefined })),
    `https://www.semanticscholar.org/paper/A-measured-result/${paperId}`
  );
  assert.equal(
    buildScholarSearchText("Should a local council prefer reliability?"),
    "Should a local council prefer reliability?"
  );
});

test("a rate-limited scholar search returns no items", async () => {
  const retrieval = await loadScholarEvidence({
    query: "Should a local council prefer reliability?",
    client: {
      search: async () => {
        throw new Error("Semantic Scholar rate limited");
      }
    }
  });

  assert.deepEqual(retrieval, { items: [], failed: 0 });
});

test("a scholar abstract stays within 800 characters", async () => {
  const longAbstract = Array.from({ length: 200 }, () => "bounded").join(" ");
  const retrieval = await loadScholarEvidence({
    query: "Should a local council prefer reliability?",
    client: {
      now: () => now,
      search: async () => [paper({ abstract: longAbstract, doi: "10.1000/long-abstract" })]
    }
  });

  assert.equal(retrieval.items.length, 1);
  assert.ok((retrieval.items[0]?.excerpt.length ?? 0) <= 800);
  assert.match(retrieval.items[0]?.excerpt ?? "", /^bounded/);
  assert.equal(retrieval.items[0]?.sourceUrl, "https://doi.org/10.1000/long-abstract");
});

test("scholar results follow wikipedia and reddit, and a scholar failure leaves them in place", async () => {
  const question = "Should a local council prefer reliability?";
  const wikipedia = {
    now: () => now,
    search: async () => [{
      title: "Reliability",
      url: "https://en.wikipedia.org/wiki/Reliability",
      snippet: "Reliability snippet"
    }],
    excerpt: async () => "Reliability is the chance a seat finishes."
  };
  const reddit = {
    now: () => now,
    nowMs: Date.parse(now),
    search: async () => [{
      title: "A disagreement worth having",
      selftext: "The post body says the claim is still unsettled.",
      score: 10,
      createdUtc: Math.floor(Date.parse(now) / 1000) - 86_400,
      permalink: "/r/changemyview/comments/abc/a-disagreement/",
      author: "someone",
      removed: false,
      stickied: false
    }],
    comments: async () => []
  };

  const allThree = await gather({
    query: question,
    mode: "ollama",
    wikipedia,
    reddit,
    scholar: {
      now: () => now,
      search: async () => [paper({ doi: "10.1145/3292500.3330701" })]
    }
  });

  assert.equal(allThree.status, "ok");
  assert.deepEqual(allThree.items.map((item) => item.sourceKind), ["wikipedia", "reddit", "scholar"]);
  assert.equal(allThree.items[2]?.id, "scholar:1");
  assert.equal(allThree.items[2]?.sourceUrl, "https://doi.org/10.1145/3292500.3330701");

  const withoutScholar = await gather({
    query: question,
    mode: "ollama",
    wikipedia,
    reddit,
    scholar: {
      search: async () => {
        throw new Error("Semantic Scholar unavailable");
      }
    }
  });

  assert.equal(withoutScholar.status, "ok");
  assert.deepEqual(withoutScholar.items.map((item) => item.sourceKind), ["wikipedia", "reddit"]);
  assert.equal(withoutScholar.items[0]?.id, "wikipedia:1");
  assert.equal(withoutScholar.items[1]?.id, "reddit:1");
});

test("mock mode uses fixtures and does not call semantic scholar", async () => {
  let scholarCalls = 0;
  const bundle = await gather({
    query: "How tall is Mount Everest?",
    mode: "mock",
    scholar: {
      search: async () => {
        scholarCalls += 1;
        throw new Error("Semantic Scholar must not be called in mock mode");
      }
    }
  });

  assert.equal(scholarCalls, 0);
  assert.equal(bundle.items[0]?.sourceKind, "fixture");
  assert.equal(bundle.items[0]?.id, "fixture:1");
});

test("research off skips the scholar adapter entirely", async () => {
  let calls = 0;
  const bundle = await gatherForRun({
    research: false,
    query: "Should a local council prefer reliability?",
    mode: "ollama",
    wikipedia: { search: async () => { calls += 1; return []; } },
    reddit: { search: async () => { calls += 1; return []; } },
    scholar: { search: async () => { calls += 1; return []; } }
  });

  assert.equal(bundle, undefined);
  assert.equal(calls, 0);
});

const arxivFeed = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2401.12345v1</id>
    <published>2024-01-02T00:00:00Z</published>
    <title>Surveyed height</title>
    <summary>The abstract gives a surveyed height.</summary>
  </entry>
</feed>`;

test("a refused scholar search falls back to one arXiv request", async () => {
  const urls: string[] = [];
  const retrieval = await loadScholarEvidence({
    query: "What is the official height of Mount Everest?",
    client: {
      now: () => now,
      env: {},
      arxivPace: { lastAt: 0 },
      fetchText: async (url) => {
        urls.push(url);
        if (url.includes("semanticscholar.org")) {
          throw new SafeFetchError("Fetch failed with 429", { status: 429 });
        }
        return arxivFeed;
      }
    }
  });

  assert.equal(urls.length, 2);
  assert.match(urls[0] ?? "", /api\.semanticscholar\.org/);
  const arxiv = new URL(urls[1] ?? "");
  assert.equal(arxiv.hostname, "export.arxiv.org");
  assert.equal(arxiv.searchParams.get("search_query"), "all:\"Mount Everest\"");
  assert.equal(retrieval.items.length, 1);
  assert.equal(retrieval.items[0]?.sourceKind, "scholar");
  assert.equal(retrieval.items[0]?.sourceUrl, "https://arxiv.org/abs/2401.12345v1");
  assert.equal(retrieval.items[0]?.title, "Surveyed height");
});

test("a scholar API key retries once when Retry-After is short", async () => {
  const sleeps: number[] = [];
  let calls = 0;
  const retrieval = await loadScholarEvidence({
    query: "Mount Everest height",
    client: {
      now: () => now,
      env: { SEMANTIC_SCHOLAR_API_KEY: "test-key-value" },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      fetchText: async (url, headers) => {
        calls += 1;
        assert.equal(headers["x-api-key"], "test-key-value");
        assert.equal(url.includes("test-key-value"), false);
        if (calls === 1) {
          throw new SafeFetchError("Fetch failed with 429", { status: 429, retryAfterMs: 500 });
        }
        return JSON.stringify({
          data: [{
            title: "A measured result",
            abstract: "The abstract states the finding in one paragraph.",
            citationCount: 3,
            year: 2024,
            externalIds: { DOI: "10.1000/example" }
          }]
        });
      }
    }
  });

  assert.deepEqual(sleeps, [500]);
  assert.equal(calls, 2);
  assert.equal(retrieval.items[0]?.sourceUrl, "https://doi.org/10.1000/example");
});

test("a long Retry-After does not sleep and the search moves to arXiv", async () => {
  const sleeps: number[] = [];
  const hosts: string[] = [];
  await loadScholarEvidence({
    query: "Mount Everest height",
    client: {
      env: { SEMANTIC_SCHOLAR_API_KEY: "test-key-value" },
      arxivPace: { lastAt: 0 },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      fetchText: async (url) => {
        hosts.push(new URL(url).hostname);
        if (url.includes("semanticscholar.org")) {
          throw new SafeFetchError("Fetch failed with 429", { status: 429, retryAfterMs: 30_000 });
        }
        return arxivFeed;
      }
    }
  });

  assert.deepEqual(sleeps, []);
  assert.deepEqual(hosts, ["api.semanticscholar.org", "export.arxiv.org"]);
});

test("scholar papers that already have an abstract skip arXiv", async () => {
  let calls = 0;
  await loadScholarEvidence({
    query: "Mount Everest height",
    client: {
      env: {},
      fetchText: async () => {
        calls += 1;
        return JSON.stringify({
          data: [{
            title: "Most cited DOI",
            abstract: "The abstract states the finding in one paragraph.",
            citationCount: 4,
            year: 2021,
            externalIds: { DOI: "10.1000/kept" }
          }]
        });
      }
    }
  });
  assert.equal(calls, 1);
});
