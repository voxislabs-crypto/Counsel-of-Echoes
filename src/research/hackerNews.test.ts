import assert from "node:assert/strict";
import test from "node:test";
import { buildHackerNewsSearchText, loadHackerNewsEvidence } from "./hackerNews.js";

test("Hacker News retrieval turns live comments into provenance-tagged evidence", async () => {
  const retrieval = await loadHackerNewsEvidence({
    query: "persistent agent memory",
    client: {
      now: () => "2026-12-29T12:00:00.000Z",
      search: async ({ query }) => {
        assert.match(query, /persistent agent memory/);
        return [
          {
            objectID: "51099675",
            story_id: 51099000,
            story_title: "Agent memory architecture",
            comment_text: "Persistent state should be explicit and auditable."
          },
          {
            objectID: "51099676",
            story_id: 51099001,
            title: "Memory systems",
            story_text: "A second useful observation."
          }
        ];
      }
    }
  });

  assert.equal(retrieval.failed, 0);
  assert.deepEqual(retrieval.items.map((item) => item.id), ["hackernews:1", "hackernews:2"]);
  assert.equal(retrieval.items[0]?.sourceKind, "hackernews");
  assert.equal(retrieval.items[0]?.sourceUrl, "https://news.ycombinator.com/item?id=51099000");
  assert.match(retrieval.items[0]?.excerpt ?? "", /explicit and auditable/);
});

test("Hacker News transport failures remain visible instead of becoming empty success", async () => {
  const retrieval = await loadHackerNewsEvidence({
    query: "agent memory",
    client: { search: async () => { throw new Error("HTTP 503"); } }
  });
  assert.equal(retrieval.items.length, 0);
  assert.equal(retrieval.failed, 1);
  assert.match(retrieval.error ?? "", /HTTP 503/);
});

test("Hacker News query shaping preserves the operator's question", () => {
  assert.equal(buildHackerNewsSearchText("agent memory", "persistent state"), "agent memory persistent state");
});
