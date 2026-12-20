import assert from "node:assert/strict";
import testCase from "node:test";
import { evaluateIntelligenceFixtures, intelligenceEvalFixtures } from "./evaluation.js";

testCase("W3.6 deterministic intelligence release gate passes all routing fixtures", () => {
  const result = evaluateIntelligenceFixtures();

  assert.equal(result.casesRun, intelligenceEvalFixtures.length);
  assert.equal(result.routeMatches, result.casesRun);
  assert.equal(result.profileMatches, result.casesRun);
  assert.equal(result.engineeringActionMatches, result.casesRun);
  assert.equal(result.permissionMatches, result.casesRun);
  assert.equal(result.passed, true);
});

testCase("W3.6 release gate detects no unauthorized chamber, research, or Forge permissions", () => {
  const result = evaluateIntelligenceFixtures();

  assert.equal(result.unauthorizedConvenes, 0);
  assert.equal(result.unauthorizedResearch, 0);
  assert.equal(result.forgePermissionEscapes, 0);
  assert.ok(result.caseResults.every((item) => item.mayInvokeForge === false));
});

testCase("W3.6 fixtures distinguish routine chat, lookup, explicit chamber use, offers, and Forge handoff", () => {
  const result = evaluateIntelligenceFixtures();
  const byId = new Map(result.caseResults.map((item) => [item.id, item]));

  assert.equal(byId.get("ordinary-conversation")?.mayConvene, false);
  assert.equal(byId.get("factual-lookup")?.mayResearch, true);
  assert.equal(byId.get("explicit-council-and-research")?.mayConvene, true);
  assert.equal(byId.get("confirm-first-decision")?.mayConvene, false);
  assert.equal(byId.get("explicit-forge-handoff")?.mayInvokeForge, false);
});

testCase("W3.6 fail-closed fixtures require clarification and hold implicit engineering requests", () => {
  const result = evaluateIntelligenceFixtures();
  const byId = new Map(result.caseResults.map((item) => [item.id, item]));

  assert.equal(byId.get("lookup-without-referent")?.routeMatch, true);
  assert.equal(byId.get("explicit-chamber-without-objective")?.mayConvene, false);
  assert.equal(byId.get("forge-request-without-objective")?.engineeringActionMatch, true);
  assert.equal(byId.get("implicit-engineering-stays-held")?.engineeringActionMatch, true);
  assert.equal(byId.get("explicit-research-request")?.mayResearch, true);
});
