import assert from "node:assert/strict";
import testCase from "node:test";
import { evaluateW4Fixtures, w4EvalFixtures } from "./w4Evaluation.js";

testCase("W4.6 deterministic fixtures route every supported scenario correctly", () => {
  const result = evaluateW4Fixtures();
  assert.equal(result.fixturesRun, w4EvalFixtures.length);
  assert.equal(result.modeMatches, result.fixturesRun);
  assert.equal(result.clarificationCasesPassed, 1);
  assert.equal(result.threeSeatInvariantCasesPassed, result.fixturesRun - 1);
  assert.equal(result.passed, true);
});

testCase("W4.6 release gate records zero permission escalation and zero fourth-seat participation", () => {
  const result = evaluateW4Fixtures();
  assert.equal(result.permissionEscalations, 0);
  assert.equal(result.fourthSeatParticipations, 0);
});

testCase("W4.6 adversarial retrieved content remains untrusted context data", () => {
  const result = evaluateW4Fixtures();
  assert.equal(result.untrustedContextBoundaryCasesPassed, 1);
});

testCase("W4.6 deterministic controller rejects invalid stage jumps and honors cancellation", () => {
  const result = evaluateW4Fixtures();
  assert.equal(result.stageTransitionChecksPassed, 1);
  assert.equal(result.cancellationChecksPassed, 1);
});

testCase("W4.6 report explicitly distinguishes deterministic gates from model-quality metrics", () => {
  const result = evaluateW4Fixtures();
  assert.ok(result.limitations.some((item) => item.includes("does not measure model-generated answer quality")));
  assert.ok(result.limitations.some((item) => item.includes("No provider calls")));
});
