import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { ProjectCouncilCriterionVerifier } from "./projectCouncilCriterionVerifier.js";

const bytes = Buffer.from("candidate artifact");
const sha256 = createHash("sha256").update(bytes).digest("hex");

test("independent review selects a different Council seat from the worker", async () => {
  let calledSeat = "";
  const verifier = new ProjectCouncilCriterionVerifier([
    { agentId: "gpt", respond: async () => { calledSeat = "gpt"; return '{"result":"passed","note":"Criterion supported."}'; } },
    { agentId: "claude", respond: async () => { calledSeat = "claude"; return '{"result":"passed","note":"Criterion supported."}'; } },
    { agentId: "grok", respond: async () => { calledSeat = "grok"; return '{"result":"passed","note":"Criterion supported."}'; } }
  ] as never);
  const verdict = await verifier.verify({
    criterionId: "criterion_01",
    description: "The artifact supports its claims.",
    method: "independent_review",
    artifact: bytes,
    artifactSha256: sha256,
    workerProviderId: "claude"
  });
  assert.equal(calledSeat, "gpt");
  assert.equal(verdict.result, "passed");
  assert.match(verdict.note, /^Reviewer seat gpt:/);
});

test("independent review blocks when no distinct provider is available", async () => {
  const verifier = new ProjectCouncilCriterionVerifier([
    { agentId: "claude", respond: async () => '{"result":"passed","note":"not called"}' }
  ] as never);
  const verdict = await verifier.verify({
    criterionId: "criterion_01", description: "Review.", method: "independent_review",
    artifact: bytes, artifactSha256: sha256, workerProviderId: "claude"
  });
  assert.equal(verdict.result, "blocked");
  assert.match(verdict.note, /No distinct Council provider/);
});

test("independent review blocks malformed reviewer JSON", async () => {
  const verifier = new ProjectCouncilCriterionVerifier([
    { agentId: "gpt", respond: async () => "not json" }
  ] as never);
  const verdict = await verifier.verify({
    criterionId: "criterion_01", description: "Review.", method: "independent_review",
    artifact: bytes, artifactSha256: sha256, workerProviderId: "claude"
  });
  assert.equal(verdict.result, "blocked");
  assert.match(verdict.note, /valid JSON/);
});

test("artifact integrity checks bytes against the supplied digest without semantic claims", async () => {
  const verifier = new ProjectCouncilCriterionVerifier([]);
  const passed = await verifier.verify({
    criterionId: "criterion_01", description: "Integrity.", method: "artifact_integrity",
    artifact: bytes, artifactSha256: sha256
  });
  assert.equal(passed.result, "passed");
  assert.match(passed.note, /does not establish semantic correctness/);
  const failed = await verifier.verify({
    criterionId: "criterion_01", description: "Integrity.", method: "artifact_integrity",
    artifact: bytes, artifactSha256: "0".repeat(64)
  });
  assert.equal(failed.result, "failed");
});

test("execution-based criteria remain blocked without an execution evidence provider", async () => {
  const verifier = new ProjectCouncilCriterionVerifier([]);
  for (const method of ["automated_test", "runtime_smoke"]) {
    const verdict = await verifier.verify({
      criterionId: "criterion_01", description: "Run checks.", method,
      artifact: bytes, artifactSha256: sha256
    });
    assert.equal(verdict.result, "blocked");
    assert.match(verdict.note, /no host-configured execution evidence provider/);
  }
});
