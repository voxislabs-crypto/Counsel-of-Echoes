import assert from "node:assert/strict";
import test from "node:test";
import { projectPublicLoopSnapshot } from "./host.js";
import type { ConversationalCouncilWorkspace } from "../intelligence/collaborationFabricContracts.js";
import type { LoopSnapshot } from "./types.js";

test("public Council snapshot is sourced from canonical turns and dialogue only", () => {
  const snapshot: LoopSnapshot = {
    status: "paused",
    runId: "run_public_projection",
    question: "Stale in-memory question",
    transcript: [],
    round: [],
    blackboard: [],
    scratch: { model_a: "private chain of thought" },
    judgeNotes: ["private Judge note"],
    pendingBids: [{ seat: "model_a", move: "extend", replyTo: "t1", urgency: 4, why: "private bid rationale" }],
    log: [{ kind: "selection", bid: { seat: "model_a", move: "extend", replyTo: "t1", urgency: 4, why: "private" }, reason: "private selection rationale", protocolAssigned: true }],
    activeSeat: null,
    judgeMode: "observing"
  };
  const workspace: ConversationalCouncilWorkspace = {
    schemaVersion: 1,
    runId: "run_public_projection",
    cursor: { runId: "run_public_projection", seq: 4 },
    objective: "Canonical question",
    status: "running",
    turns: [{
      eventId: "evt1",
      seq: 2,
      turnId: "t1",
      actorId: "gpt",
      text: "Public Architect contribution",
      stance: "support",
      confidence: 80,
      move: "opening",
      replyTo: "question",
      urgency: 8,
      references: ["question"]
    }],
    dialogue: [{
      eventId: "evt2",
      seq: 4,
      dialogueId: "a1",
      actorId: "judge",
      text: "Public Judge response",
      afterTurnId: "t1"
    }]
  };

  const projected = projectPublicLoopSnapshot(snapshot, workspace);
  assert.equal(projected.question, "Canonical question");
  assert.deepEqual(projected.transcript, [{
    id: "t1",
    seat: "model_a",
    text: "Public Architect contribution",
    stance: "support",
    confidence: 80,
    move: "opening",
    replyTo: "question",
    urgency: 8
  }]);
  assert.deepEqual(projected.dialogue, [{
    id: "a1",
    role: "judge",
    text: "Public Judge response",
    afterTurnId: "t1"
  }]);
  assert.deepEqual(projected.pendingBids, [{ seat: "model_a" }]);
  for (const privateField of ["scratch", "judgeNotes", "round", "blackboard", "judgeDecision", "providerAssignments", "bidHistory"]) {
    assert.equal(Object.hasOwn(projected, privateField), false, `public snapshot must omit ${privateField}`);
  }
  assert.deepEqual(projected.log, []);
});
