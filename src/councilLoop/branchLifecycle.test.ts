import assert from "node:assert/strict";
import test from "node:test";
import { councilEventSchema } from "../core/schemas.js";
import { parseStance } from "./parse.js";
import { CouncilLoop } from "./session.js";

const QUESTION = "Should the cost be written down before the plan?";
const BRANCH_OBJECTIVE = "Evaluate the cost independently";

const CONTINUE = '{"done":false,"inject":"","decision":{"action":"continue_deliberation","reason":"Continue the deliberation.","confidence":0.9,"targetSeat":null,"branchObjective":null,"workflow":null,"workflowObjective":null,"requiresUserConfirmation":true,"evidence":{"turnIds":[],"providerCallIds":[],"hostFactsUsed":true}}}';
const REDIRECT = `{"done":false,"inject":"","decision":{"action":"redirect_branch","reason":"The cost question needs isolation.","confidence":0.9,"targetSeat":null,"branchObjective":"${BRANCH_OBJECTIVE}","workflow":null,"workflowObjective":null,"requiresUserConfirmation":true,"evidence":{"turnIds":[],"providerCallIds":[],"hostFactsUsed":true}}}`;
const REPORT = [
  "Points of agreement: none.",
  "Remaining differences: none.",
  "Unresolved objections or open branches: none.",
  "What would be required to settle them: none.",
  "Want to keep going?"
].join("\n");

function recordingEvents() {
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  return {
    events,
    record: async (type: string, payload: Record<string, unknown>) => {
      events.push({ type, payload });
    }
  };
}

function lifecycleEvents(events: Array<{ type: string; payload: Record<string, unknown> }>) {
  return events.filter((event) => event.type === "council.loop.judge.branch.lifecycle").map((event) => event.payload);
}

test("Judge redirect_branch from the observation path sets pending state, records the event, and pauses", async () => {
  const { events, record } = recordingEvents();
  const loop = new CouncilLoop({
    async complete(_seat, prompt) {
      if (prompt.includes("short opening")) return "text: Opening.\nstance: hold\nconfidence: 60";
      if (prompt.includes("Submit a bid only.")) {
        return JSON.stringify({ move: "extend", replyTo: "question", urgency: 5, why: "Keep discussing." });
      }
      if (prompt.includes("You have the floor.")) return "text: Spoken.\nstance: hold\nconfidence: 60";
      return REPORT;
    },
    async judge() { return REDIRECT; }
  }, "observation-branch", record);

  await loop.start(QUESTION);
  assert.equal(loop.status, "paused");
  assert.equal(loop.snapshot().judgeBranch?.status, "pending_confirmation");
  assert.equal(loop.snapshot().judgeBranch?.source, "judge");
  assert.equal(loop.snapshot().judgeBranch?.objective, BRANCH_OBJECTIVE);
  assert.match(loop.pauseReason ?? "", /confirmation is required/i);
  const lifecycle = lifecycleEvents(events);
  assert.equal(lifecycle.length, 1);
  assert.equal(lifecycle[0]?.status, "pending_confirmation");
  assert.equal(lifecycle[0]?.source, "judge_recommendation");
  assert.equal(lifecycle[0]?.branchSource, "judge");
  assert.equal(lifecycle[0]?.objective, BRANCH_OBJECTIVE);
  assert.equal(councilEventSchema.safeParse({
    eventId: "event-branch-1",
    runId: "run-branch-1",
    seq: 1,
    ts: new Date().toISOString(),
    type: "council.loop.judge.branch.lifecycle",
    payload: lifecycle[0]
  }).success, true);
});

test("Judge observation branch confirmation resolves the branch and changes the objective only after confirmation", async () => {
  const { events, record } = recordingEvents();
  const bidPrompts: string[] = [];
  let confirmed = false;
  const loop = new CouncilLoop({
    async complete(_seat, prompt) {
      if (prompt.includes("short opening")) return "text: Opening.\nstance: hold\nconfidence: 60";
      if (prompt.includes("Submit a bid only.")) {
        bidPrompts.push(prompt);
        return JSON.stringify({ move: "ask_user", replyTo: "question", urgency: 8, why: "Need a user decision." });
      }
      if (prompt.includes("You have the floor.")) return "text: Spoken.\nstance: hold\nconfidence: 60";
      return REPORT;
    },
    async judge() { return confirmed ? CONTINUE : REDIRECT; }
  }, "observation-branch-confirm", record);

  await loop.start(QUESTION);
  assert.equal(loop.judgeBranch?.status, "pending_confirmation");
  assert.ok(bidPrompts.length > 0);
  assert.ok(bidPrompts.every((prompt) => prompt.includes(QUESTION)));
  assert.ok(bidPrompts.every((prompt) => !prompt.includes(BRANCH_OBJECTIVE)));

  confirmed = true;
  await loop.userMessage("yes");
  await until(() => loop.judgeBranch?.status === "confirmed" && bidPrompts.some((prompt) => prompt.includes(BRANCH_OBJECTIVE)));
  assert.equal(loop.snapshot().judgeBranch?.source, "judge");
  assert.ok(bidPrompts.some((prompt) => prompt.includes(BRANCH_OBJECTIVE)));
  const confirmation = lifecycleEvents(events).find((payload) => payload.status === "confirmed");
  assert.equal(confirmation?.source, "explicit_user_confirmation");
  assert.equal(confirmation?.branchSource, "judge");
  loop.halt();
});

test("a winning seat branch produces a pending branch, records a seat lifecycle event, and pauses without changing the objective", async () => {
  const { events, record } = recordingEvents();
  const bidPrompts: string[] = [];
  let branchBids = 0;
  const loop = new CouncilLoop({
    async complete(seat, prompt) {
      if (prompt.includes("short opening")) return "text: Opening.\nstance: hold\nconfidence: 60";
      if (prompt.includes("Submit a bid only.")) {
        bidPrompts.push(prompt);
        if (seat === "model_a" && branchBids === 0) {
          branchBids += 1;
          return JSON.stringify({ move: "branch", replyTo: "question", urgency: 9, why: "The cost needs its own decision." });
        }
        return JSON.stringify({ move: "extend", replyTo: "question", urgency: 2, why: "Keep discussing." });
      }
      if (prompt.includes("You have the floor.")) {
        return `text: We should isolate the cost decision.\nstance: shift\nconfidence: 75\nbranchObjective: ${BRANCH_OBJECTIVE}`;
      }
      return REPORT;
    },
    async judge() { return CONTINUE; }
  }, "seat-branch", record);

  await loop.start(QUESTION);
  assert.equal(loop.status, "paused");
  assert.equal(loop.snapshot().judgeBranch?.status, "pending_confirmation");
  assert.equal(loop.snapshot().judgeBranch?.source, "model_a");
  assert.equal(loop.snapshot().judgeBranch?.objective, BRANCH_OBJECTIVE);
  assert.match(loop.pauseReason ?? "", /confirmation is required/i);
  const lifecycle = lifecycleEvents(events);
  assert.equal(lifecycle.length, 1);
  assert.equal(lifecycle[0]?.status, "pending_confirmation");
  assert.equal(lifecycle[0]?.source, "seat_recommendation");
  assert.equal(lifecycle[0]?.branchSource, "model_a");
  assert.equal(lifecycle[0]?.objective, BRANCH_OBJECTIVE);
  assert.ok(bidPrompts.length > 0);
  assert.ok(bidPrompts.every((prompt) => prompt.includes(QUESTION)));
  assert.ok(bidPrompts.every((prompt) => !prompt.includes(BRANCH_OBJECTIVE)));
  assert.equal(councilEventSchema.safeParse({
    eventId: "event-branch-2",
    runId: "run-branch-2",
    seq: 2,
    ts: new Date().toISOString(),
    type: "council.loop.judge.branch.lifecycle",
    payload: lifecycle[0]
  }).success, true);
});

test("seat branch confirmation resolves the branch and changes the deliberation objective", async () => {
  const { events, record } = recordingEvents();
  const bidPrompts: string[] = [];
  let branchBids = 0;
  const loop = new CouncilLoop({
    async complete(seat, prompt) {
      if (prompt.includes("short opening")) return "text: Opening.\nstance: hold\nconfidence: 60";
      if (prompt.includes("Submit a bid only.")) {
        bidPrompts.push(prompt);
        if (seat === "model_a" && branchBids === 0) {
          branchBids += 1;
          return JSON.stringify({ move: "branch", replyTo: "question", urgency: 9, why: "The cost needs its own decision." });
        }
        return JSON.stringify({ move: "ask_user", replyTo: "question", urgency: 8, why: "Need a user decision." });
      }
      if (prompt.includes("You have the floor.")) {
        return `text: We should isolate the cost decision.\nstance: shift\nconfidence: 75\nbranchObjective: ${BRANCH_OBJECTIVE}`;
      }
      return REPORT;
    },
    async judge() { return CONTINUE; }
  }, "seat-branch-confirm", record);

  await loop.start(QUESTION);
  assert.equal(loop.judgeBranch?.status, "pending_confirmation");
  await loop.userMessage("yes");
  await until(() => loop.judgeBranch?.status === "confirmed" && bidPrompts.some((prompt) => prompt.includes(BRANCH_OBJECTIVE)));
  assert.equal(loop.snapshot().judgeBranch?.source, "model_a");
  const confirmation = lifecycleEvents(events).find((payload) => payload.status === "confirmed");
  assert.equal(confirmation?.source, "explicit_user_confirmation");
  assert.equal(confirmation?.branchSource, "model_a");
  loop.halt();
});

test("seat branch rejection resolves the branch and keeps the original objective", async () => {
  const { events, record } = recordingEvents();
  const bidPrompts: string[] = [];
  let branchBids = 0;
  const loop = new CouncilLoop({
    async complete(seat, prompt) {
      if (prompt.includes("short opening")) return "text: Opening.\nstance: hold\nconfidence: 60";
      if (prompt.includes("Submit a bid only.")) {
        bidPrompts.push(prompt);
        if (seat === "model_a" && branchBids === 0) {
          branchBids += 1;
          return JSON.stringify({ move: "branch", replyTo: "question", urgency: 9, why: "The cost needs its own decision." });
        }
        return JSON.stringify({ move: "ask_user", replyTo: "question", urgency: 8, why: "Need a user decision." });
      }
      if (prompt.includes("You have the floor.")) {
        return `text: We should isolate the cost decision.\nstance: shift\nconfidence: 75\nbranchObjective: ${BRANCH_OBJECTIVE}`;
      }
      return REPORT;
    },
    async judge() { return CONTINUE; }
  }, "seat-branch-reject", record);

  await loop.start(QUESTION);
  await loop.userMessage("no");
  await until(() => loop.judgeBranch?.status === "rejected");
  assert.equal(loop.snapshot().judgeBranch?.source, "model_a");
  assert.ok(bidPrompts.length > 0);
  assert.ok(bidPrompts.every((prompt) => prompt.includes(`Question: ${QUESTION}`)));
  assert.ok(bidPrompts.every((prompt) => !prompt.includes(`Question: ${BRANCH_OBJECTIVE}`)));
  const rejection = lifecycleEvents(events).find((payload) => payload.status === "rejected");
  assert.equal(rejection?.source, "explicit_user_confirmation");
  assert.equal(rejection?.branchSource, "model_a");
  loop.halt();
});

test("parseStance captures an optional branch objective from labeled and JSON replies", () => {
  const labeled = parseStance(`text: Propose the cost branch.\nstance: shift\nconfidence: 70\nbranchObjective: ${BRANCH_OBJECTIVE}`);
  assert.equal(labeled.branchObjective, BRANCH_OBJECTIVE);
  const json = parseStance(JSON.stringify({ text: "Propose the cost branch.", stance: "shift", confidence: 70, branchObjective: BRANCH_OBJECTIVE }));
  assert.equal(json.branchObjective, BRANCH_OBJECTIVE);
});

function until(check: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    let tries = 0;
    const step = () => {
      if (check()) {
        resolve();
        return;
      }
      if (tries >= 200) {
        reject(new Error("timed out waiting for the counsil loop"));
        return;
      }
      tries += 1;
      setTimeout(step, 1);
    };
    step();
  });
}
