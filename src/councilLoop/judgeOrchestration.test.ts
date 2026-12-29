import assert from "node:assert/strict";
import test from "node:test";
import { CouncilLoop } from "./session.js";
import type { SeatSpeaker } from "./types.js";

const QUESTION = "Choose a safe implementation approach for the shared service.";

test("Judge may prefer a valid bidding seat while the moderator validates the candidate", async () => {
  let observations = 0;
  const loop = new CouncilLoop(makeSpeaker((prompt) => {
    if (!prompt.includes("CURRENT BIDS:")) return "The Judge is observing.";
    observations += 1;
    if (observations === 1) {
      return '{"done":false,"inject":"","decision":{"action":"continue_deliberation","reason":"Wait for current seat bids.","confidence":0.8}}';
    }
    if (observations === 2) {
      return 'The Contrarian should speak next.\n{"done":false,"inject":"","decision":{"action":"continue_deliberation","reason":"The Contrarian raised the unresolved risk.","confidence":0.92,"targetSeat":"model_b"}}';
    }
    return '{"done":false,"inject":"","decision":{"action":"ask_user","reason":"The remaining scope needs user clarification.","confidence":0.84}}';
  }));
  await loop.start(QUESTION);
  const selections = loop.log.filter((entry) => entry.kind === "selection");
  assert.ok(selections.length >= 2, JSON.stringify({ status: loop.status, pauseReason: loop.pauseReason, selections, decision: loop.judgeDecision }));
  assert.equal(selections[1]?.kind === "selection" ? selections[1].bid.seat : null, "model_b");
  assert.equal(loop.judgeDecision?.action, "ask_user");
  assert.equal(loop.status, "paused");
});

test("Judge workflow recommendation pauses for confirmation and never invokes an adapter", async () => {
  const events: string[] = [];
  const loop = new CouncilLoop(makeSpeaker((prompt) => {
    if (!prompt.includes("CURRENT BIDS:")) return "The Judge is observing.";
    return 'Engineering is now the appropriate working mode.\n{"done":false,"inject":"","decision":{"action":"request_workflow","reason":"The conversation now requires implementation work.","confidence":0.95,"workflow":"engineering","workflowObjective":"Prepare a bounded engineering handoff.","requiresUserConfirmation":true}}';
  }), "judge-workflow-test", async (type) => { events.push(type); });
  await loop.start(QUESTION);
  assert.equal(loop.status, "paused");
  assert.equal(loop.judgeDecision?.action, "request_workflow");
  assert.equal(loop.judgeDecision?.workflow, "engineering");
  assert.match(loop.pauseReason ?? "", /confirmation is required/);
  assert.equal(loop.blackboard.some((entry) => entry.seat === "judge" && entry.text.includes("not activated")), true);
  assert.equal(events.includes("council.loop.judge.decision"), true);
});

function makeSpeaker(judge: (prompt: string) => string): SeatSpeaker {
  return {
    async complete(seat, prompt) {
      if (prompt.includes("short opening") || prompt.includes("You have the floor.")) {
        return "text: A bounded proposal from " + seat + ".\nstance: hold\nconfidence: 60";
      }
      if (prompt.includes("Submit a bid only.")) {
        const urgency = seat === "model_a" ? 9 : seat === "model_b" ? 1 : 2;
        return JSON.stringify({ move: "challenge", replyTo: "question", urgency, why: "A specific issue needs review." });
      }
      return "Points of agreement: some.\nRemaining differences: one.\nUnresolved objections or open branches: one.\nWhat would be required to settle them: clarify scope.\nWant to keep going?";
    },
    async judge(prompt) { return judge(prompt); }
  };
}
