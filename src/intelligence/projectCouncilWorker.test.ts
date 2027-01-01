import assert from "node:assert/strict";
import test from "node:test";
import { parseProjectCouncilWorkerOutput } from "./projectCouncilWorker.js";

test("Council worker accepts only declared textual output contracts", () => {
  assert.deepEqual(
    parseProjectCouncilWorkerOutput(JSON.stringify({ report: "Findings", evidence: "Sources" }), ["report", "evidence"]),
    { report: "Findings", evidence: "Sources" }
  );
});

test("Council worker rejects malformed JSON and non-object responses", () => {
  assert.throws(() => parseProjectCouncilWorkerOutput("not json", ["report"]), /valid JSON/);
  assert.throws(() => parseProjectCouncilWorkerOutput("[]", ["report"]), /JSON object/);
  assert.throws(() => parseProjectCouncilWorkerOutput('{"report":"ok"}', []), /undeclared keys/);
});

test("Council worker rejects undeclared keys and non-text artifacts", () => {
  assert.throws(() => parseProjectCouncilWorkerOutput('{"report":"ok","shell":"run"}', ["report"]), /undeclared keys/);
  assert.throws(() => parseProjectCouncilWorkerOutput('{"report":{"path":"C:\\\\secret"}}', ["report"]), /non-text artifacts/);
  assert.throws(() => parseProjectCouncilWorkerOutput('{"report":"   "}', ["report"]), /non-text artifacts/);
});

test("Council worker leaves missing required output enforcement to declared contract validation", () => {
  assert.deepEqual(parseProjectCouncilWorkerOutput("{}", ["report"]), {});
});
