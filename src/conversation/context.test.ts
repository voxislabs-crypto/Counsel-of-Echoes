import assert from "node:assert/strict";
import test from "node:test";
import { coalesceTurns, foldSummary, prepareContext, RECENT_MESSAGE_LIMIT } from "./context.js";
import type { ConversationMessage } from "./schemas.js";

function message(seq: number, role: "user" | "assistant", content: string): ConversationMessage {
  return {
    messageId: `m${seq}`,
    seq,
    role,
    kind: "chat",
    content,
    createdAt: "2026-01-01T00:00:00.000Z"
  };
}

test("context keeps the recent window and folds older turns once", () => {
  const messages = Array.from({ length: 6 }, (_item, index) => (
    message(index, index % 2 === 0 ? "user" : "assistant", `turn ${index} harbor ballot`)
  ));
  const prepared = prepareContext({ messages, summary: "", summaryThroughSeq: null }, 2);
  assert.equal(prepared.recent.at(-1)?.content, "turn 5 harbor ballot");
  assert.equal(prepared.recent[0]?.role, "user");
  assert.ok(prepared.folded.some((item) => item.content.includes("turn 0")));
  assert.match(prepared.summary, /turn 0 harbor ballot/);
  assert.ok(prepared.recent.every((item) => !item.content.includes("turn 0")));

  const again = prepareContext({
    messages,
    summary: prepared.summary,
    summaryThroughSeq: prepared.summaryThroughSeq
  }, 2);
  assert.equal(again.folded.length, 0);
  assert.equal(again.summary, prepared.summary);
});

test("a long message is trimmed for the model and the fold stays bounded", () => {
  const prepared = prepareContext({
    messages: [message(0, "user", "x".repeat(2500))],
    summary: "",
    summaryThroughSeq: null
  }, RECENT_MESSAGE_LIMIT);
  assert.equal(prepared.trimmed, 1);
  assert.ok(prepared.recent[0].content.length < 2500);
  assert.ok(prepared.recent[0].content.endsWith("x"));

  const folded = foldSummary("y".repeat(2000), [message(1, "assistant", "kept tail")]);
  assert.ok(folded.length <= 1200);
  assert.match(folded, /kept tail/);
});

test("consecutive turns of the same role coalesce and a leading reply gets a user turn", () => {
  const turns = coalesceTurns([
    { role: "assistant", content: "Earlier reply" },
    { role: "user", content: "First" },
    { role: "user", content: "Second" }
  ]);
  assert.equal(turns[0]?.role, "user");
  assert.match(turns.at(-1)?.content ?? "", /First/);
  assert.match(turns.at(-1)?.content ?? "", /Second/);
});
