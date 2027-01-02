import assert from "node:assert/strict";
import test from "node:test";
import { bidPrompt, openingPrompt, seatContracts, speakingPrompt } from "./prompts.js";
import { SEAT_SYSTEM } from "./seatCall.js";
import { councilLoopSeats, type Bid, type CouncilLoopSeat } from "./types.js";

const QUESTION = "Draft a safe implementation approach for the shared service.";

function bidFor(seat: CouncilLoopSeat): Bid {
  return {
    seat,
    move: "extend",
    replyTo: "question",
    urgency: 7,
    why: "Add concrete implementation detail."
  };
}

test("opening, bid, and speaking prompts carry each seat name and persistent mandate", () => {
  for (const seat of councilLoopSeats) {
    const contract = seatContracts[seat];
    const prompts = [
      openingPrompt(QUESTION, seat),
      bidPrompt(QUESTION, [], [], seat),
      speakingPrompt(QUESTION, bidFor(seat), [], "")
    ];
    for (const prompt of prompts) {
      assert.match(prompt, new RegExp(`SEAT CONTRACT — ${contract.name}:`));
      assert.ok(prompt.includes(contract.mandate), `${seat} prompt is missing its mandate`);
    }
  }
});

test("Architect prompts explicitly authorize drafting implementation detail when the task calls for it", () => {
  const prompts = [
    openingPrompt(QUESTION, "model_a"),
    bidPrompt(QUESTION, [], [], "model_a"),
    speakingPrompt(QUESTION, bidFor("model_a"), [], "")
  ];
  for (const prompt of prompts) {
    assert.match(prompt, /Architect/);
    assert.match(prompt, /implementation approach/);
    assert.match(prompt, /Draft code or technical detail when the task calls for it\./);
  }
});

test("shared seat system message authorizes text authoring without claiming external actions", () => {
  assert.doesNotMatch(SEAT_SYSTEM, /Do not claim capabilities or actions that were not provided\./);
  assert.match(SEAT_SYSTEM, /Follow the role identity, mandate, and task instructions supplied in the user message\./);
  assert.match(SEAT_SYSTEM, /authorizes you to perform that analytical or authoring task in text/);
  assert.match(SEAT_SYSTEM, /Do not claim you cannot perform a task merely because you lack tools or because a role is described as advisory\./);
  assert.match(SEAT_SYSTEM, /Do not claim to have executed tools, edited repository files, or taken external actions unless the orchestrator explicitly provided that result\./);
});
