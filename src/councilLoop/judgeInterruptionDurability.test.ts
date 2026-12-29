import assert from "node:assert/strict";
import test from "node:test";
import { CouncilLoop } from "./session.js";
import type { SeatSpeaker } from "./types.js";

test("user interruption is checkpointed before the Judge provider is called", async () => {
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  let judgeSawDurableUserTurn = false;
  const speaker: SeatSpeaker = {
    async complete(_seat, prompt) {
      if (prompt.includes("short opening") || prompt.includes("You have the floor.")) {
        return "text: Opening statement.\nstance: hold\nconfidence: 60";
      }
      if (prompt.includes("Submit a bid only.")) {
        return JSON.stringify({ move: "ask_user", replyTo: "question", urgency: 8, why: "Need the user." });
      }
      return "Points of agreement: none.\nRemaining differences: unresolved.\nUnresolved objections or open branches: one.\nWhat would be required to settle them: clarify.\nWant to keep going?";
    },
    async judge(prompt) {
      if (!prompt.includes("public-facing intelligence")) return "Observation only.";
      const checkpoint = [...events].reverse().find((event) => event.type === "council.loop.checkpoint");
      const snapshot = checkpoint?.payload.snapshot as {
        dialogue?: Array<{ role: string; text: string }>;
        blackboard?: Array<{ seat: string; text: string }>;
      } | undefined;
      judgeSawDurableUserTurn = Boolean(snapshot?.dialogue?.some((line) => line.role === "user" && line.text.includes("new evidence")));
      assert.equal(snapshot?.blackboard?.some((entry) => entry.seat === "user" && entry.text.includes("new evidence")), true);
      return 'I will carry that into the debate.\n{"done":true,"inject":"The user introduced new evidence."}';
    }
  };
  const loop = new CouncilLoop(speaker, "judge-interruption-durable", async (type, payload) => {
    events.push({ type, payload });
  });
  await loop.start("Should the team revisit the implementation assumptions?");
  assert.equal(loop.status, "paused");
  loop.receiveUser("I found new evidence.");
  await until(() => judgeSawDurableUserTurn);
  assert.equal(judgeSawDurableUserTurn, true);
  const dialogueIndex = events.findIndex((event) => event.type === "council.loop.dialogue.recorded");
  let checkpointIndex = -1;
  events.forEach((event, index) => { if (event.type === "council.loop.checkpoint") checkpointIndex = index; });
  assert.ok(dialogueIndex >= 0);
  assert.ok(checkpointIndex > dialogueIndex);
});

function until(check: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    let attempts = 0;
    const poll = () => {
      if (check()) return resolve();
      attempts += 1;
      if (attempts > 200) return reject(new Error("Timed out waiting for Judge checkpoint."));
      setTimeout(poll, 5);
    };
    poll();
  });
}
