import assert from "node:assert/strict";
import test from "node:test";
import { defaultRouterPatterns, routeTurn, type RouteInput } from "./router.js";

function route(text: string, extras: Partial<RouteInput> = {}) {
  return routeTurn({
    text,
    pendingQuestion: null,
    history: [],
    ...extras
  });
}

test("ordinary architecture talk stays a conversation", () => {
  const decision = route("What do you think about this architecture?");
  assert.equal(decision.action, "converse");
});

test("several decision signals offer the chamber without starting it", () => {
  const decision = route("Should we keep the queue or switch to a log, and what tradeoffs matter?");
  assert.equal(decision.action, "offer");
  if (decision.action !== "offer") return;
  assert.match(decision.question, /queue/);
  assert.match(decision.reason, /Confirm before convening/);
});

test("an explicit request deliberates and a bare request asks for a question", () => {
  const decision = route("Run the council on whether the event log should be the source of truth");
  assert.equal(decision.action, "deliberate");
  if (decision.action !== "deliberate") return;
  assert.match(decision.question, /event log/);
  assert.doesNotMatch(decision.question, /Run the council/i);

  const history = route("run the council", {
    history: [{ role: "user", content: "the harbor vote uses paper ballots" }]
  });
  assert.equal(history.action, "deliberate");
  if (history.action !== "deliberate") return;
  assert.match(history.question, /paper ballots/);

  assert.equal(route("please run the council").action, "needs_question");
});

test("confirmation accepts or declines a pending question", () => {
  const accepted = route("yes", { pendingQuestion: "Choose the event log or the queue for receipts." });
  assert.equal(accepted.action, "deliberate");
  if (accepted.action !== "deliberate") return;
  assert.match(accepted.question, /event log/);

  const declined = route("no", { pendingQuestion: "Choose the event log or the queue for receipts." });
  assert.equal(declined.action, "converse");
  assert.match(declined.reason, /declined/i);

  const continued = route("What if we did it differently?", {
    pendingQuestion: "Choose the event log or the queue for receipts."
  });
  assert.equal(continued.action, "converse");
});

test("router mode and patterns are configurable", () => {
  const text = "Should we keep the queue or switch to a log, and what tradeoffs matter?";
  const held = routeTurn({ text, pendingQuestion: null, history: [], mode: "explicit-only" });
  assert.equal(held.action, "converse");
  assert.match(held.reason, /explicitly/);

  const custom = routeTurn({
    text: "please ponder this storage choice carefully",
    pendingQuestion: null,
    history: []
  }, {
    ...defaultRouterPatterns,
    explicit: [/ponder/i]
  });
  assert.equal(custom.action, "deliberate");
});
