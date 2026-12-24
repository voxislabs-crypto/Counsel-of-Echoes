import assert from "node:assert/strict";
import test from "node:test";
import { initialConversationView, reduceConversation, transcriptLines } from "./conversationState.js";

function conversation(overrides = {}) {
  return {
    conversationId: "11111111-1111-4111-8111-111111111111",
    title: "Harbor",
    messages: [
      { seq: 0, role: "user", kind: "chat", content: "First" },
      { seq: 1, role: "assistant", kind: "chat", content: "Second" }
    ],
    deliberations: [],
    pendingDeliberation: null,
    ...overrides
  };
}

test("a loaded transcript keeps message order and has no deliberation", () => {
  const view = reduceConversation(initialConversationView(), {
    type: "open",
    conversation: conversation()
  });
  assert.deepEqual(transcriptLines(view).map((line) => line.seq), [0, 1]);
  assert.equal(view.status, "idle");
  assert.equal(transcriptLines(view).every((line) => line.runId === null), true);
});

test("deliberation status stays visible and a failed send keeps the transcript", () => {
  const opened = reduceConversation(initialConversationView(), {
    type: "open",
    conversation: conversation({
      messages: [
        { seq: 0, role: "user", kind: "chat", content: "Run it" },
        {
          seq: 1,
          role: "assistant",
          kind: "deliberation",
          content: "The chamber is deliberating.",
          deliberation: { runId: "run-1", status: "running", question: "Run it now please" }
        }
      ],
      deliberations: [{ runId: "run-1", status: "running" }]
    })
  });
  assert.equal(opened.status, "deliberating");
  assert.match(opened.statusText, /chamber is deliberating/);
  assert.equal(transcriptLines(opened)[1].runStatus, "running");

  const failed = reduceConversation(opened, {
    type: "send_failed",
    message: "Could not save the reply.",
    draft: "Keep this draft"
  });
  assert.equal(failed.transcript.length, 2);
  assert.equal(failed.draft, "Keep this draft");
  assert.match(failed.statusText, /Could not save/);

  const interrupted = reduceConversation(opened, {
    type: "connection_lost",
    message: "socket closed"
  });
  assert.equal(interrupted.transcript.length, 2);
  assert.match(interrupted.statusText, /Connection interrupted/);
});

test("a blackboard summary and a pending coordination offer stay out of the chamber", () => {
  const finished = reduceConversation(initialConversationView(), {
    type: "open",
    conversation: conversation({
      messages: [
        { seq: 0, role: "user", kind: "chat", content: "Have the agents coordinate on the harbor vote receipts" },
        {
          seq: 1,
          role: "assistant",
          kind: "orchestration",
          content: "Blackboard session run-2 finished.",
          deliberation: { runId: "run-2", status: "completed", question: "harbor vote receipts" }
        }
      ],
      orchestrations: [{ runId: "run-2", status: "completed" }]
    })
  });
  assert.equal(finished.status, "idle");
  assert.match(finished.statusText, /blackboard session is in the thread/);
  assert.equal(finished.orchestrations[0].runId, "run-2");
  assert.equal(transcriptLines(finished)[1].runId, "run-2");

  const pending = reduceConversation(initialConversationView(), {
    type: "open",
    conversation: conversation({
      pendingDeliberation: {
        question: "Collaborate on the receipt format.",
        kind: "blackboard"
      }
    })
  });
  assert.match(pending.statusText, /coordinate on the blackboard/);
  assert.doesNotMatch(pending.statusText, /chamber is available/);
});

test("a running forge task stays visible without opening the chamber", () => {
  const view = reduceConversation(initialConversationView(), {
    type: "open",
    conversation: conversation({
      engineering: [{ taskId: "eng-1", status: "running" }]
    })
  });
  assert.equal(view.status, "engineering");
  assert.match(view.statusText, /Forge is working/);
  assert.equal(view.engineering[0].status, "running");
});

test("an unanswered user message and a provider error stay recoverable", () => {
  const unanswered = reduceConversation(initialConversationView(), {
    type: "open",
    conversation: conversation({
      messages: [{ seq: 0, role: "user", kind: "chat", content: "Still waiting" }]
    })
  });
  assert.equal(unanswered.status, "incomplete");
  assert.match(unanswered.statusText, /Send again/);

  const errored = reduceConversation(initialConversationView(), {
    type: "turn",
    turn: { status: "failed", messageId: "m2" },
    conversation: conversation({
      messages: [
        { seq: 0, role: "user", kind: "chat", content: "Hello" },
        { seq: 1, role: "assistant", kind: "error", content: "The conversational provider failed." }
      ]
    })
  });
  assert.equal(errored.status, "failed");
  assert.match(errored.statusText, /provider failed/);
  assert.equal(errored.draft, "");
});
