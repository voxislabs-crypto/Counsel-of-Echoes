import assert from "node:assert/strict";
import test from "node:test";
import { CouncilLoop } from "./session.js";
import { judgeConversationPrompt } from "./prompts.js";

test("CouncilLoop snapshots retain immutable provider/model assignments", () => {
  const assignments = [
    { seatId: "architect" as const, providerId: "openrouter", modelId: "reasoner-large" },
    { seatId: "contrarian" as const, providerId: "anthropic", modelId: "claude-small" },
    { seatId: "catalyst" as const, providerId: "openrouter", modelId: "fast-model" },
    { seatId: "judge" as const, providerId: "openrouter", modelId: "reasoner-frontier" }
  ];
  const loop = new CouncilLoop({
    providerAssignments: assignments,
    async complete() { return ""; }
  });
  assert.deepEqual(loop.snapshot().providerAssignments, assignments);
});

test("Judge conversation context contains the complete active reasoning state", () => {
  const prompt = judgeConversationPrompt(
    "Choose an implementation approach.",
    [{ id: "b1", seat: "model_a", text: "Use an adapter.", references: ["question"], timestamp: 1 }],
    "What did that mean?",
    [
      { id: "a1", role: "user", text: "Can you explain?", afterTurnId: "t1" },
      { id: "a2", role: "judge", text: "The adapter translates intent.", afterTurnId: "t1" }
    ],
    [{ id: "t1", seat: "model_a", text: "Use an adapter.", stance: "support", confidence: 80, move: "opening", replyTo: "question" }],
    [{ seat: "model_b", move: "challenge", replyTo: "t1", urgency: 8, why: "Scope is unclear." }],
    ["The scope remains unresolved."]
  );
  assert.match(prompt, /supervisory and public-facing intelligence/);
  assert.match(prompt, /Use an adapter/);
  assert.match(prompt, /Can you explain/);
  assert.match(prompt, /The adapter translates intent/);
  assert.match(prompt, /model_b: challenge/);
  assert.match(prompt, /scope remains unresolved/);
});
