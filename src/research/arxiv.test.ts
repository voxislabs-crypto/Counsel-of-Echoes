import assert from "node:assert/strict";
import test from "node:test";
import { arxivSearchExpression, parseArxivAtom, searchArxivPapers } from "./arxiv.js";

const atom = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:arxiv="http://arxiv.org/schemas/atom" xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/api/errors#bad</id>
    <title>Error</title>
    <summary>This is not a paper.</summary>
  </entry>
  <entry>
    <id>http://arxiv.org/abs/2401.12345v1</id>
    <published>2024-01-02T00:00:00Z</published>
    <title>Height of  Mount &amp; Everest</title>
    <summary>The abstract gives a surveyed height.</summary>
    <arxiv:doi>10.1000/everest</arxiv:doi>
  </entry>
</feed>`;

test("an arXiv query keeps a proper name as a phrase and drops the stop words", () => {
  assert.equal(
    arxivSearchExpression("What is the official height of Mount Everest?"),
    "all:\"Mount Everest\""
  );
  assert.equal(
    arxivSearchExpression("Should a local council prefer reliability?"),
    "all:council AND all:prefer AND all:reliability"
  );
  assert.equal(arxivSearchExpression("the of a"), undefined);
});

test("an arXiv feed keeps the paper and drops the error entry", () => {
  const papers = parseArxivAtom(atom);
  assert.equal(papers.length, 1);
  assert.equal(papers[0]?.title, "Height of Mount & Everest");
  assert.equal(papers[0]?.abstract, "The abstract gives a surveyed height.");
  assert.equal(papers[0]?.arxivId, "2401.12345v1");
  assert.equal(papers[0]?.doi, "10.1000/everest");
  assert.equal(papers[0]?.year, 2024);
  assert.equal(papers[0]?.url, "https://arxiv.org/abs/2401.12345v1");
});

test("a second arXiv call waits out the three second gap", async () => {
  const pace = { lastAt: 0 };
  const sleeps: number[] = [];
  let now = 1_000;
  const fetchText = async () => "<feed></feed>";
  await searchArxivPapers("Everest height", {
    fetchText,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: () => now,
    pace
  });
  now = 1_500;
  await searchArxivPapers("Everest height", {
    fetchText,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    now: () => now,
    pace
  });
  assert.deepEqual(sleeps, [2_500]);
});
