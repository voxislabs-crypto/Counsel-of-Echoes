import assert from "node:assert/strict";
import test from "node:test";
import { classifyJudgeAside, parseJudgeHandoff } from "./judgeAside.js";

test("a short reaction talks to the Judge, and a seat instruction does not", () => {
  assert.equal(classifyJudgeAside("Really? I didn't know that.", "observing"), "converse");
  assert.equal(classifyJudgeAside("Can you expand on that?", "observing"), "converse");
  assert.equal(classifyJudgeAside("Wait, what do you mean by X?", "observing"), "converse");
  assert.equal(classifyJudgeAside("tell the Contrarian to challenge that", "observing"), "address");
  assert.equal(classifyJudgeAside("Address the full council about the cost.", "conversing"), "address");
  assert.equal(classifyJudgeAside("got it", "conversing"), "release");
  assert.equal(classifyJudgeAside("okay", "observing"), "converse");
  assert.equal(classifyJudgeAside("Back to the debate.", "conversing"), "release");
});

test("a Judge hand-off keeps the speech and the inject note", () => {
  const handoff = parseJudgeHandoff([
    "The film never shows a method. That blank is the joke.",
    '{"done": true, "inject": "The seashells were left unexplained on purpose."}'
  ].join("\n"));
  assert.equal(handoff.done, true);
  assert.equal(handoff.inject, "The seashells were left unexplained on purpose.");
  assert.match(handoff.speech, /never shows a method/);
  assert.equal(parseJudgeHandoff("Still worth another sentence.").done, false);
  const controlled = parseJudgeHandoff([
    "I can take this in a new direction.",
    '{ "done": true, "inject": "The user wants the engineering branch considered.", "decision": { "action": "request_workflow", "reason": "The discussion has become implementation work.", "confidence": 0.91, "workflow": "engineering", "workflowObjective": "Prepare an engineering handoff.", "requiresUserConfirmation": true } }',
   ].join("\n"));
  assert.equal(controlled.decision?.action, "request_workflow");
  assert.equal(controlled.decision?.workflow, "engineering");
  assert.equal(controlled.decision?.requiresUserConfirmation, true);
  assert.match(controlled.speech, /new direction/);
  assert.doesNotMatch(controlled.speech, /request_workflow/);
});
