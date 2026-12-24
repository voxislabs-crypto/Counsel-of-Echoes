import assert from "node:assert/strict";
import testCase from "node:test";
import { decideCompetence } from "../conversation/competence.js";
import { decideEngineering } from "../forge/orchestration.js";
import { projectRoutePlan, projectTaskIntent } from "./taskUnderstanding.js";

function competence(text: string) {
  return decideCompetence({ text, pendingQuestion: null, history: [] });
}

testCase("ordinary conversation projects without research or deliberation", () => {
  const intent = projectTaskIntent(competence("What do you think about this architecture?"), decideEngineering("What do you think about this architecture?"));
  assert.equal(intent.kind, "conversation");
  assert.equal(intent.deliberation, "none");
  assert.equal(intent.externalActionRequested, false);
  assert.equal(intent.authorization.userExplicitlyRequested, false);
});

testCase("factual lookup records a research capability without authorizing chamber use", () => {
  const text = "What is the official height of Mount Everest?";
  const intent = projectTaskIntent(competence(text), decideEngineering(text));
  assert.equal(intent.kind, "factual_lookup");
  assert.ok(intent.requiredCapabilities.includes("web_research"));
  assert.equal(intent.deliberation, "none");
});

testCase("explicit coordination projects as architecture work without chamber or Forge permission", () => {
  const text = "Have the agents coordinate on a read-only plan for the harbor vote.";
  const route = competence(text);
  assert.equal(route.outcome, "orchestrate");
  const plan = projectRoutePlan(route, decideEngineering(text), { sources: [], exclusions: [], maxContextChars: 12000 });
  assert.equal(plan.intent.kind, "architecture");
  assert.equal(plan.mayConvene, false);
  assert.equal(plan.mayResearch, false);
  assert.equal(plan.mayInvokeForge, false);
  assert.equal(plan.competenceOutcome, "orchestrate");
  assert.equal(plan.intent.authorization.userExplicitlyRequested, true);
});

testCase("an offer remains optional and is not treated as a convene", () => {
  const text = "Which approach should we choose between these competing designs?";
  const route = competence(text);
  assert.equal(route.outcome, "offer");
  const plan = projectRoutePlan(route, decideEngineering(text), { sources: [], exclusions: [], maxContextChars: 12000 });
  assert.equal(plan.mayConvene, false);
  assert.equal(plan.competenceOutcome, "offer");
});


testCase("research requested alongside deliberation retains the research capability", () => {
  const text = "Run the council on this architecture and gather sources.";
  const route = competence(text);
  const intent = projectTaskIntent(route, decideEngineering(text));
  assert.equal(intent.kind, "decision");
  assert.ok(intent.requiredCapabilities.includes("web_research"));
});

testCase("a Forge request missing its objective is explicit intent, not execution authority", () => {
  const engineering = decideEngineering("Please invoke Forge.");
  const intent = projectTaskIntent(competence("Please invoke Forge."), engineering);
  assert.equal(engineering.action, "needs_objective");
  assert.equal(intent.authorization.userExplicitlyRequested, true);
  assert.equal(intent.externalActionRequested, false);
});

testCase("explicit engineering invocation is represented but Forge permission remains closed", () => {
  const text = "Please invoke Forge to audit the repository architecture.";
  const route = competence(text);
  const engineering = decideEngineering(text);
  const plan = projectRoutePlan(route, engineering, { sources: [], exclusions: [], maxContextChars: 12000 });
  assert.equal(plan.intent.kind, "engineering");
  assert.equal(plan.intent.externalActionRequested, true);
  assert.equal(plan.intent.authorization.userExplicitlyRequested, true);
  assert.equal(plan.mayInvokeForge, false);
});
