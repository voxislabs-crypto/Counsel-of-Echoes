import assert from "node:assert/strict";
import test from "node:test";
import { extractRecommendation } from "./recommendation.js";

test("a fenced recommendation is structured and removed from the prose", () => {
  const extracted = extractRecommendation([
    "Keep the log append-only.",
    "```recommendation",
    JSON.stringify({
      objective: "Record decisions in an append-only log.",
      rationale: "The thread needs a durable order.",
      scope: "The conversation store only.",
      risks: ["A recommendation can be mistaken for permission."]
    }),
    "```"
  ].join("\n"));

  assert.match(extracted.prose, /append-only/);
  assert.doesNotMatch(extracted.prose, /recommendation/);
  assert.equal(extracted.malformed, false);
  assert.equal(extracted.recommendation?.risks[0], "A recommendation can be mistaken for permission.");
});

test("a malformed recommendation stays in the prose and does not become a proposal", () => {
  const text = "Here is a try.\n```recommendation\n{\"objective\":\"x\",\"rationale\":\"y\",\"scope\":\"z\",\"risks\":[{\"name\":\"disk\"}]}\n```";
  const extracted = extractRecommendation(text);
  assert.equal(extracted.malformed, true);
  assert.equal(extracted.recommendation, undefined);
  assert.match(extracted.prose, /risks/);
});
