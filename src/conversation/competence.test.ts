import assert from "node:assert/strict";
import test from "node:test";
import {
  AUTHORIZED_DELIBERATION_REASON,
  assertCompetenceShape,
  decideCompetence,
  readCompetencePolicy,
  scoreCompetence,
  type CompetenceInput,
  type CompetenceOutcome
} from "./competence.js";
import { defaultRouterPatterns, routeTurn, type RouterPatterns } from "./router.js";

const FACTUAL_LOOKUP_REASON = "Factual lookup. One evidence bundle, then the conversation model.";
const LOOKUP_CLARIFY_REASON = "Lookup had no referent. Nothing was searched.";
const FAILED_CLOSED_REASON = "Routing failed closed. Continuing the conversation.";
const EVIDENCE_CONTEXT = "Use only the retrieved evidence. Do not invent a measurement, date, or symbol.";
const PENDING = "Choose the event log or the queue for receipts.";

function decide(
  text: string,
  extras: Partial<CompetenceInput> = {},
  patterns?: RouterPatterns,
  researchCues?: RegExp[]
) {
  return decideCompetence({
    text,
    pendingQuestion: null,
    history: [],
    ...extras
  }, patterns, researchCues);
}

function assertProjected(text: string, extras: Partial<CompetenceInput> = {}, patterns = defaultRouterPatterns) {
  const input = {
    text,
    pendingQuestion: null,
    history: [],
    ...extras
  };
  const routed = routeTurn({
    text: input.text,
    pendingQuestion: input.pendingQuestion,
    pendingKind: input.pendingKind,
    history: input.history,
    mode: input.mode
  }, patterns);
  const decision = decideCompetence(input, patterns);
  assert.equal(decision.action, routed.action, text);
  assert.equal(decision.research, false, text);
  assert.equal(decision.reason, routed.reason, text);
  if (routed.action === "converse") {
    assert.equal(decision.outcome, "respond", text);
    assert.equal(decision.question, null, text);
    assert.equal(decision.clarifyTarget, null, text);
  } else if (routed.action === "needs_question") {
    assert.equal(decision.outcome, "clarify", text);
    assert.equal(decision.clarifyTarget, routed.target ?? "chamber", text);
    assert.equal(decision.question, null, text);
  } else {
    assert.equal(decision.outcome, routed.action, text);
    assert.equal(decision.question, routed.question, text);
    assert.equal(decision.clarifyTarget, null, text);
  }
  return decision;
}

test("every router sentence projects with research false", () => {
  assertProjected("What do you think about this architecture?");
  assertProjected("Should we keep the queue or switch to a log, and what tradeoffs matter?");
  assertProjected("Run the council on whether the event log should be the source of truth");
  assertProjected("run the council", {
    history: [{ role: "user", content: "the harbor vote uses paper ballots" }]
  });
  assertProjected("please run the council");
  const accepted = assertProjected("yes", { pendingQuestion: PENDING });
  assert.equal(accepted.reason, "Confirmation accepted.");
  const acceptedAgain = assertProjected("yes", { pendingQuestion: PENDING, pendingResearch: false });
  assert.equal(acceptedAgain.research, false);
  assert.equal(acceptedAgain.reason, "Confirmation accepted.");
  const declined = assertProjected("no", { pendingQuestion: PENDING });
  assert.equal(declined.reason, "Confirmation declined.");
  assertProjected("What if we did it differently?", { pendingQuestion: PENDING });
  assertProjected("Should we keep the queue or switch to a log, and what tradeoffs matter?", {
    mode: "explicit-only"
  });
  assertProjected("please ponder this storage choice carefully", {}, {
    ...defaultRouterPatterns,
    explicit: [/ponder/i]
  });
});

test("a decline stays research false even when every cue would match", () => {
  const decision = decide("no", { pendingQuestion: PENDING }, undefined, [/.*/]);
  assert.equal(decision.outcome, "respond");
  assert.equal(decision.action, "converse");
  assert.equal(decision.reason, "Confirmation declined.");
  assert.equal(decision.research, false);

  const stored = decide("no", { pendingQuestion: PENDING, pendingResearch: true }, undefined, [/.*/]);
  assert.equal(stored.outcome, "respond");
  assert.equal(stored.reason, "Confirmation declined.");
  assert.equal(stored.research, false);
});

test("an official height question is a factual lookup", () => {
  const text = "What is the official height of Mount Everest?";
  const decision = decide(text);
  assert.equal(decision.outcome, "research");
  assert.equal(decision.action, "research");
  assert.equal(decision.research, true);
  assert.equal(decision.clarifyTarget, null);
  assert.equal(decision.question, text);
  assert.equal(decision.reason, FACTUAL_LOOKUP_REASON);
});

test("research question is the trimmed text sliced to 4000", () => {
  const text = `What is the official height of Mount Everest? ${"x".repeat(5000)}`;
  const decision = decide(`  ${text}  `);
  assert.equal(decision.outcome, "research");
  assert.equal(decision.question, text.slice(0, 4000));
});

test("bare lookup deixis clarifies and does not walk history", () => {
  const history = [{ role: "user" as const, content: "What is the official height of Mount Everest?" }];
  for (const text of ["please look it up", "can you look this up?", "gather sources"]) {
    const decision = decide(text, { history });
    assert.equal(decision.outcome, "clarify", text);
    assert.equal(decision.action, "needs_question", text);
    assert.equal(decision.clarifyTarget, "lookup", text);
    assert.equal(decision.research, false, text);
    assert.equal(decision.question, null, text);
    assert.equal(decision.reason, LOOKUP_CLARIFY_REASON, text);
  }
});

test("a height comparison stays an offer without research", () => {
  const decision = decide("Should we decide between the 2020 height and the older survey?");
  assert.equal(decision.outcome, "offer");
  assert.equal(decision.action, "offer");
  assert.equal(decision.research, false);
  assert.equal(decision.clarifyTarget, null);
});

test("wh- questions and a non-anchored lookup stay direct answers", () => {
  for (const text of [
    "Where is the timeout set in conversationComplete?",
    "When did we last change the router?",
    "Who is the owner of this module?",
    "How many seats does the council have?",
    "How long should the Ollama timeout stay?",
    "Can you look up the height of Mount Everest?"
  ]) {
    const decision = decide(text);
    assert.equal(decision.outcome, "respond", text);
    assert.equal(decision.action, "converse", text);
    assert.equal(decision.research, false, text);
    assert.equal(decision.question, null, text);
    assert.equal(decision.clarifyTarget, null, text);
  }
});

test("explicit-only suppresses an offer and still researches a height question", () => {
  const offer = "Should we keep the queue or switch to a log, and what tradeoffs matter?";
  const held = decide(offer, { mode: "explicit-only" });
  assert.equal(held.outcome, "respond");
  assert.equal(held.action, "converse");
  assert.equal(held.research, false);
  assert.equal(held.reason, routeTurn({
    text: offer,
    pendingQuestion: null,
    history: [],
    mode: "explicit-only"
  }).reason);

  const height = decide("What is the official height of Mount Everest?", { mode: "explicit-only" });
  assert.equal(height.outcome, "research");
  assert.equal(height.action, "research");
  assert.equal(height.research, true);
  assert.equal(height.reason, FACTUAL_LOOKUP_REASON);
});

test("fixture joins research only when the cue is a prefix", () => {
  const everest = decide(`What is the official height of Mount Everest, and which mountain range is it in?\n${EVIDENCE_CONTEXT}`);
  assert.equal(everest.outcome, "research");
  assert.equal(everest.action, "research");
  assert.equal(everest.research, true);
  assert.equal(everest.reason, FACTUAL_LOOKUP_REASON);

  const gold = decide(`What is the chemical symbol for gold, and what is its atomic number?\n${EVIDENCE_CONTEXT}`);
  assert.equal(gold.outcome, "research");
  assert.equal(gold.research, true);
  assert.equal(gold.reason, FACTUAL_LOOKUP_REASON);

  const moon = decide(`In what year was the first crewed Moon landing, and who was the first person to walk on the Moon?\n${EVIDENCE_CONTEXT}`);
  assert.equal(moon.outcome, "respond");
  assert.equal(moon.action, "converse");
  assert.equal(moon.research, false);
});

test("a figure on the next line does not hide a height cue", () => {
  const text = "What is the official height of Mount Everest?\nI need the 2020 figure.";
  const decision = decide(text);
  assert.equal(decision.outcome, "research");
  assert.equal(decision.research, true);
  assert.equal(decision.question, text);
  assert.equal(decision.reason, FACTUAL_LOOKUP_REASON);
});

test("route-only projects a gather-sources convene without research", () => {
  const text = "Run the council and gather sources on whether the event log should be the source of truth";
  const routed = routeTurn({ text, pendingQuestion: null, history: [] });
  const decision = decide(text, { policy: "route-only" });
  assert.equal(decision.outcome, "deliberate");
  assert.equal(decision.action, "deliberate");
  assert.equal(decision.research, false);
  assert.equal(routed.action, "deliberate");
  if (routed.action === "deliberate") assert.equal(decision.reason, routed.reason);
});

test("a throwing pattern returns the fail-closed reason", () => {
  const patterns: RouterPatterns = {
    ...defaultRouterPatterns,
    explicit: [{
      test() {
        throw new Error("pattern exploded");
      }
    } as unknown as RegExp]
  };
  const recorded: unknown[][] = [];
  const original = console.error;
  console.error = ((...args: unknown[]) => {
    recorded.push(args);
  }) as typeof console.error;
  try {
    const decision = decideCompetence({
      text: "hello",
      pendingQuestion: null,
      history: []
    }, patterns);
    assert.equal(decision.reason, FAILED_CLOSED_REASON);
    assert.equal(decision.outcome, "respond");
    assert.equal(decision.action, "converse");
    assert.equal(decision.research, false);
    assert.equal(decision.question, null);
    assert.equal(decision.clarifyTarget, null);
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0]?.[0], "conversation routing failed closed");
    assert.equal(recorded[0]?.[1] instanceof Error, true);
  } finally {
    console.error = original;
  }
});

test("scoreCompetence matches the outcome table", () => {
  const winners = ["council", "baseline", "tie"] as const;
  const table: Record<CompetenceOutcome, Record<(typeof winners)[number], boolean>> = {
    respond: { council: false, baseline: true, tie: true },
    clarify: { council: false, baseline: false, tie: false },
    research: { council: false, baseline: true, tie: true },
    offer: { council: true, baseline: true, tie: true },
    deliberate: { council: true, baseline: false, tie: false },
    orchestrate: { council: false, baseline: false, tie: false }
  };
  for (const winner of winners) {
    assert.equal(scoreCompetence("research", winner), scoreCompetence("respond", winner));
    for (const outcome of Object.keys(table) as CompetenceOutcome[]) {
      assert.equal(scoreCompetence(outcome, winner), table[outcome][winner], `${outcome} ${winner}`);
    }
  }
});

test("a mountain name does not authorize research on a convene", () => {
  const decision = decide("Run the council on the height of Everest");
  assert.equal(decision.outcome, "deliberate");
  assert.equal(decision.action, "deliberate");
  assert.equal(decision.research, false);
  assert.equal(decision.reason, "Explicit request for the council.");
});

test("explicit coordination is a blackboard start and does not gather or convene", () => {
  const decision = decide("Have the agents research a read-only plan for the harbor vote");
  assert.equal(decision.outcome, "orchestrate");
  assert.equal(decision.action, "orchestrate");
  assert.equal(decision.lane, "blackboard");
  assert.equal(decision.research, false);
  assert.match(decision.question ?? "", /harbor vote/);
  assert.doesNotMatch(decision.question ?? "", /Have the agents/i);
});

test("a collaboration offer stays confirm-first and explicit-only keeps it in the thread", () => {
  const offered = decide("Please collaborate on the receipt format for the harbor vote.");
  assert.equal(offered.outcome, "offer");
  assert.equal(offered.lane, "blackboard");
  assert.equal(offered.research, false);

  const held = decide("Please collaborate on the receipt format for the harbor vote.", { mode: "explicit-only" });
  assert.equal(held.outcome, "respond");
  assert.equal(held.research, false);
});

test("a pending blackboard yes starts coordination", () => {
  const decision = decide("yes", {
    pendingQuestion: PENDING,
    pendingKind: "blackboard"
  });
  assert.equal(decision.outcome, "orchestrate");
  assert.equal(decision.research, false);
  assert.equal(decision.question, PENDING);
});

test("a plain convene keeps routeTurn's reason", () => {
  const text = "Run the council on whether the event log should be the source of truth";
  const decision = decide(text);
  assert.equal(decision.outcome, "deliberate");
  assert.equal(decision.research, false);
  assert.equal(decision.reason, "Explicit request for the council.");
});

test("gather sources on an explicit convene authorizes deliberation", () => {
  const decision = decide("Run the council and gather sources on whether the event log should be the source of truth");
  assert.equal(decision.outcome, "deliberate");
  assert.equal(decision.action, "deliberate");
  assert.equal(decision.research, true);
  assert.equal(decision.reason, AUTHORIZED_DELIBERATION_REASON);
});

test("a gather-sources offer confirms into an authorized deliberation", () => {
  const text = "Should we decide between the queue and the log, and gather sources?";
  const routed = routeTurn({ text, pendingQuestion: null, history: [] });
  const offered = decide(text);
  assert.equal(offered.outcome, "offer");
  assert.equal(offered.action, "offer");
  assert.equal(offered.research, true);
  assert.equal(routed.action, "offer");
  if (routed.action !== "offer") return;
  assert.equal(offered.reason, routed.reason);
  assert.equal(offered.question, routed.question);
  const confirmed = decide("yes", {
    pendingQuestion: offered.question,
    pendingResearch: true
  });
  assert.equal(confirmed.outcome, "deliberate");
  assert.equal(confirmed.action, "deliberate");
  assert.equal(confirmed.research, true);
  assert.equal(confirmed.reason, AUTHORIZED_DELIBERATION_REASON);
  assert.equal(confirmed.question, routed.question);
});

test("a plain offer confirms without research", () => {
  const offered = decide("Should we decide between the queue and the log?");
  assert.equal(offered.outcome, "offer");
  assert.equal(offered.research, false);
  assert.equal(typeof offered.question, "string");
  const confirmed = decide("yes", {
    pendingQuestion: offered.question,
    pendingResearch: false
  });
  assert.equal(confirmed.outcome, "deliberate");
  assert.equal(confirmed.research, false);
  assert.equal(confirmed.reason, "Confirmation accepted.");
  assert.equal(confirmed.question, offered.question);
});

test("yes and gather sources is not a confirmation", () => {
  const offered = decide("Should we decide between the queue and the log, and gather sources?");
  assert.equal(offered.outcome, "offer");
  const decision = decide("yes, and gather sources", {
    pendingQuestion: offered.question,
    pendingResearch: true
  });
  assert.notEqual(decision.outcome, "deliberate");
  assert.equal(decision.research, false);
  assert.equal(decision.outcome, "respond");
});

test("look up sources is a lookup and not a deliberation", () => {
  const decision = decide("Look up sources for the 2020 height");
  assert.equal(decision.outcome, "research");
  assert.equal(decision.action, "research");
  assert.notEqual(decision.outcome, "deliberate");
  assert.equal(decision.research, true);
  assert.equal(decision.reason, FACTUAL_LOOKUP_REASON);
});

test("assertCompetenceShape rejects research on a direct answer", () => {
  assert.throws(
    () => assertCompetenceShape({
      outcome: "respond",
      action: "converse",
      reason: "Ordinary conversation.",
      question: null,
      research: true,
      clarifyTarget: null
    }),
    { name: "Error", message: "Competence decision is internally inconsistent." }
  );
});

test("readCompetencePolicy accepts only the exact route-only token", () => {
  assert.equal(readCompetencePolicy("route-only"), "route-only");
  assert.equal(readCompetencePolicy(undefined), "full");
  assert.equal(readCompetencePolicy("full"), "full");
  assert.equal(readCompetencePolicy("route-only "), "full");
  assert.equal(readCompetencePolicy(""), "full");
});
