import assert from "node:assert/strict";
import test from "node:test";
import { classifyCouncilInput } from "./router.js";

test("opinion questions stay in the council", () => {
  const seashells = classifyCouncilInput("Why are there three seashells in Demolition Man?");
  assert.equal(seashells.lane, "conversational");
  assert.equal(seashells.confidence, "high");
  assert.equal(seashells.needsOverride, false);

  const pineapple = classifyCouncilInput("Should pineapple belong on pizza?");
  assert.equal(pineapple.lane, "conversational");
  assert.equal(pineapple.confidence, "high");
});

test("an implementation request routes to coding", () => {
  const decision = classifyCouncilInput("Refactor the sort function in src/app.ts and fix the bug.");
  assert.equal(decision.lane, "coding");
  assert.equal(decision.confidence, "high");
  assert.equal(decision.needsOverride, false);
  assert.ok(decision.reasons.some((reason) => reason.startsWith("code:")));
});

test("mixed signals stay low confidence for a manual override", () => {
  const decision = classifyCouncilInput("Should I refactor the sort function in src/app.ts?");
  assert.equal(decision.confidence, "low");
  assert.equal(decision.needsOverride, true);
  assert.ok(decision.reasons.some((reason) => reason.startsWith("talk:")));
  assert.ok(decision.reasons.some((reason) => reason.startsWith("code:")));
});

test("text with no signal is a low-confidence conversational hold", () => {
  const decision = classifyCouncilInput("Tell me about the recording.");
  assert.equal(decision.lane, "conversational");
  assert.equal(decision.needsOverride, true);
});
