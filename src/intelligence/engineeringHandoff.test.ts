import assert from "node:assert/strict";
import testCase from "node:test";
import { decideEngineering } from "../forge/orchestration.js";
import { buildEngineeringHandoff, engineeringHandoffPacketSchema } from "./engineeringHandoff.js";

testCase("read-only audit handoff requests only read scope and cannot execute", () => {
  const decision = decideEngineering("ask forge to audit the repository layout");
  assert.equal(decision.action, "invoke");
  if (decision.action !== "invoke") return;
  const packet = buildEngineeringHandoff(decision, { repository: "X:/repo", implementationArmed: false });
  assert.deepEqual(packet.requestedActions, ["read"]);
  assert.equal(packet.userExplicitlyRequested, true);
  assert.equal(packet.mayExecute, false);
  assert.equal(packet.status, "prepared");
});

testCase("mutating handoff records the armed state but still cannot execute by itself", () => {
  const decision = decideEngineering("please invoke forge to implement the bounded router change");
  assert.equal(decision.action, "invoke");
  if (decision.action !== "invoke") return;
  const packet = buildEngineeringHandoff(decision, { repository: "X:/repo", implementationArmed: true });
  assert.deepEqual(packet.requestedActions, ["read", "implement"]);
  assert.equal(packet.implementationArmed, true);
  assert.equal(packet.mayExecute, false);
});

testCase("handoff schema rejects execution authority and mismatched requested actions", () => {
  const decision = decideEngineering("ask forge to audit the repository layout");
  assert.equal(decision.action, "invoke");
  if (decision.action !== "invoke") return;
  const packet = buildEngineeringHandoff(decision, { repository: "X:/repo", implementationArmed: false });
  assert.throws(() => engineeringHandoffPacketSchema.parse({ ...packet, mayExecute: true }));
  assert.throws(() => engineeringHandoffPacketSchema.parse({ ...packet, requestedActions: ["read", "implement"] }));
  assert.throws(() => engineeringHandoffPacketSchema.parse({ ...packet, requestedActions: ["read", "read"] }));
});
