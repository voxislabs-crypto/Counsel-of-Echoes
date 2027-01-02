import assert from "node:assert/strict";
import test from "node:test";
import { CouncilLoop } from "./session.js";
import { judgeConversationPrompt, judgePrompt } from "./prompts.js";
import { SeatBindingStore } from "../providers/seatBindings.js";
import type { ProviderCallTelemetry } from "./types.js";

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
  assert.match(prompt, /non-voting liaison between the three voting seats and the user/);
  assert.match(prompt, /Use an adapter/);
  assert.match(prompt, /Can you explain/);
  assert.match(prompt, /The adapter translates intent/);
  assert.match(prompt, /model_b: challenge/);
  assert.match(prompt, /scope remains unresolved/);
});

test("both Judge prompts contain the liaison role and default no-target instruction", () => {
  const observation = judgePrompt("Choose an approach.", [], [], [], [], null, [], null);
  const aside = judgeConversationPrompt("Choose an approach.", [], "What did that mean?");
  for (const prompt of [observation, aside]) {
    assert.match(prompt, /ROLE: You are the Judge, a non-voting liaison between the three voting seats and the user\./);
    assert.match(prompt, /Your default action is continue_deliberation without targeting a seat\./);
    assert.match(prompt, /Intervene only when:/);
    assert.match(prompt, /the debate is clearly off the user's stated objective or boundaries;/);
    assert.match(prompt, /a human decision or confirmation is required;/);
    assert.match(prompt, /a host-provided stopping boundary is satisfied\./);
    assert.match(prompt, /Do not author the technical approach, critique code in depth, or substitute your judgment for the voting seats\./);
    assert.match(prompt, /For continue_deliberation, the default is targetSeat=null\./);
    assert.doesNotMatch(prompt, /supervisory and public-facing intelligence/);
    assert.doesNotMatch(prompt, /Council supervisory intelligence/);
  }
});

test("Judge seat descriptor uses the liaison and boundary-monitor wording", () => {
  const judge = new SeatBindingStore().list().find((seat) => seat.seatId === "judge");
  assert.equal(judge?.role, "Liaison and boundary monitor; non-voting. Keeps seats on-point and surfaces decisions to the user.");
});

test("duplicate started and completed telemetry records collapse to the latest status before Judge prompts", () => {
  const calls: ProviderCallTelemetry[] = [
    {
      callId: "call-duplicate", seatId: "architect", providerId: "openrouter", modelId: "test-model",
      status: "started", attempt: 1, durationMs: null, outputChars: null, errorName: null, errorCode: null
    },
    {
      callId: "call-duplicate", seatId: "architect", providerId: "openrouter", modelId: "test-model",
      status: "completed", attempt: 1, durationMs: 15, outputChars: 42, errorName: null, errorCode: null
    }
  ];
  const observation = judgePrompt("Choose an approach.", [], [], [], [], null, calls);
  assert.equal((observation.match(/call-duplicate/g) ?? []).length, 1);
  assert.match(observation, /call-duplicate \| architect \| openrouter\/test-model \| completed \| attempt 1/);
  assert.doesNotMatch(observation, /call-duplicate \| architect \| openrouter\/test-model \| started/);

  const aside = judgeConversationPrompt("Choose an approach.", [], "What happened?", [], [], [], [], calls);
  assert.equal((aside.match(/call-duplicate/g) ?? []).length, 1);
  assert.match(aside, /call-duplicate \| architect \| openrouter\/test-model \| completed \| attempt 1/);
  assert.doesNotMatch(aside, /call-duplicate \| architect \| openrouter\/test-model \| started/);
  assert.match(aside, /HOST-DERIVED SEAT-TURN COMPLETION:/);
  assert.match(aside, /EVIDENCE CONTRACT:/);
  assert.match(aside, /evidence\.turnIds/);
});
