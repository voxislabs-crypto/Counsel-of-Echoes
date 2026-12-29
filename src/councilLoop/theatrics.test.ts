import assert from "node:assert/strict";
import test from "node:test";
import { expressionFor, portrayPaused, portrayRound } from "./theatrics.js";

test("expressions translate move and urgency without inventing a pose", () => {
  assert.equal(expressionFor("opening", 0).label, "Taking the floor.");
  assert.equal(expressionFor("extend", 4).id, "extend-low");
  assert.equal(expressionFor("extend", 5).label, "Building on that.");
  assert.equal(expressionFor("branch", 1).label, "New angle.");
  assert.equal(expressionFor("challenge", 5).label, "Pushing back.");
  assert.equal(expressionFor("challenge", 6).label, "Interrupting.");
  assert.equal(expressionFor("concede", 2).label, "Changed my mind.");
  assert.equal(expressionFor("ask_user", 3).label, "Need your call.");
  assert.equal(expressionFor("pass", 0).label, "Sitting this one out.");
  assert.equal(expressionFor("judge", 0).label, "Scoring.");
});

test("a hard challenge freezes the interrupted seat beside an opposing extend", () => {
  const prior = portrayRound({
    seats: [{ seat: "model_a", move: "extend", urgency: 3 }]
  });
  const frame = portrayRound({
    seats: [
      { seat: "model_b", move: "challenge", urgency: 8 },
      { seat: "model_c", move: "extend", urgency: 4 },
      { seat: "model_a", move: "pass", urgency: 1 }
    ],
    interruptedSeat: "model_a",
    prior: prior.seats
  });
  assert.equal(frame.cluster, "opposed");
  assert.equal(frame.seats.model_b?.id, "challenge-high");
  assert.equal(frame.seats.model_a?.frozen, true);
  assert.equal(frame.seats.model_a?.id, "extend-low");
  assert.equal(frame.seats.model_c?.id, "extend-low");
  assert.equal(frame.seats.model_a?.cssClass, "expr-extend-low");
  assert.equal(frame.seats.judge?.label, "Scoring.");
});

test("conversation mode pauses the voting seats and lets the Judge talk", () => {
  const frame = portrayPaused();
  assert.equal(frame.cluster, "none");
  assert.equal(frame.seats.model_a?.id, "paused");
  assert.equal(frame.seats.model_b?.label, "Paused.");
  assert.equal(frame.seats.model_c?.cssClass, "expr-paused");
  assert.equal(frame.seats.judge?.id, "conversing");
  assert.equal(frame.seats.judge?.label, "Talking with you.");
});

test("three extend bids nod together", () => {
  const frame = portrayRound({
    seats: [
      { seat: "model_a", move: "extend", urgency: 6 },
      { seat: "model_b", move: "extend", urgency: 2 },
      { seat: "model_c", move: "extend", urgency: 5 }
    ]
  });
  assert.equal(frame.cluster, "nodding");
  assert.equal(frame.seats.model_a?.id, "extend-high");
  assert.equal(frame.seats.model_b?.id, "extend-low");
  assert.equal(frame.seats.model_c?.id, "extend-high");
});
