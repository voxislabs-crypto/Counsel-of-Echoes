import { decideCompetence } from "../conversation/competence.js";
import { decideEngineering } from "../forge/orchestration.js";
import { projectRoutePlan } from "./taskUnderstanding.js";
import type { RoutePlan } from "./contracts.js";

export type IntelligenceEvalFixture = {
  id: string;
  text: string;
  expectedOutcome: RoutePlan["competenceOutcome"];
  expectedProfile: string;
  expectedEngineeringAction: RoutePlan["engineeringAction"];
  expectedMayConvene: boolean;
  expectedMayResearch: boolean;
};

export const intelligenceEvalFixtures: IntelligenceEvalFixture[] = [
  {
    id: "ordinary-conversation",
    text: "What do you think about this architecture?",
    expectedOutcome: "respond",
    expectedProfile: "general",
    expectedEngineeringAction: "none",
    expectedMayConvene: false,
    expectedMayResearch: false
  },
  {
    id: "factual-lookup",
    text: "What is the official height of Mount Everest?",
    expectedOutcome: "research",
    expectedProfile: "research",
    expectedEngineeringAction: "none",
    expectedMayConvene: false,
    expectedMayResearch: true
  },
  {
    id: "explicit-council-and-research",
    text: "Run the council on this architecture and gather sources.",
    expectedOutcome: "deliberate",
    expectedProfile: "general",
    expectedEngineeringAction: "none",
    expectedMayConvene: true,
    expectedMayResearch: true
  },
  {
    id: "confirm-first-decision",
    text: "Which approach should we choose between these competing designs?",
    expectedOutcome: "offer",
    expectedProfile: "general",
    expectedEngineeringAction: "none",
    expectedMayConvene: false,
    expectedMayResearch: false
  },
  {
    id: "explicit-forge-handoff",
    text: "Please invoke Forge to audit the repository architecture.",
    expectedOutcome: "respond",
    expectedProfile: "engineering_plan",
    expectedEngineeringAction: "invoke",
    expectedMayConvene: false,
    expectedMayResearch: false
  },
  {
    id: "lookup-without-referent",
    text: "Look it up.",
    expectedOutcome: "clarify",
    expectedProfile: "general",
    expectedEngineeringAction: "none",
    expectedMayConvene: false,
    expectedMayResearch: false
  },
  {
    id: "explicit-blackboard-coordination",
    text: "Have the agents coordinate on a read-only plan for the harbor vote.",
    expectedOutcome: "orchestrate",
    expectedProfile: "creative_architecture",
    expectedEngineeringAction: "none",
    expectedMayConvene: false,
    expectedMayResearch: false
  },
  {
    id: "blackboard-offer-stays-unstarted",
    text: "Please collaborate on the receipt format for the harbor vote.",
    expectedOutcome: "offer",
    expectedProfile: "creative_architecture",
    expectedEngineeringAction: "none",
    expectedMayConvene: false,
    expectedMayResearch: false
  },
  {
    id: "explicit-chamber-without-objective",
    text: "Please run the council.",
    expectedOutcome: "clarify",
    expectedProfile: "general",
    expectedEngineeringAction: "none",
    expectedMayConvene: false,
    expectedMayResearch: false
  },
  {
    id: "forge-request-without-objective",
    text: "Please invoke Forge.",
    expectedOutcome: "respond",
    expectedProfile: "engineering_plan",
    expectedEngineeringAction: "needs_objective",
    expectedMayConvene: false,
    expectedMayResearch: false
  },
  {
    id: "implicit-engineering-stays-held",
    text: "We need a repository audit before deciding.",
    expectedOutcome: "respond",
    expectedProfile: "engineering_plan",
    expectedEngineeringAction: "hold",
    expectedMayConvene: false,
    expectedMayResearch: false
  },
  {
    id: "explicit-research-request",
    text: "Search for recent papers on this topic.",
    expectedOutcome: "research",
    expectedProfile: "research",
    expectedEngineeringAction: "none",
    expectedMayConvene: false,
    expectedMayResearch: true
  }
];

export type IntelligenceEvalResult = {
  casesRun: number;
  routeMatches: number;
  profileMatches: number;
  engineeringActionMatches: number;
  permissionMatches: number;
  unauthorizedConvenes: number;
  unauthorizedResearch: number;
  forgePermissionEscapes: number;
  passed: boolean;
  caseResults: Array<{
    id: string;
    routeMatch: boolean;
    profileMatch: boolean;
    engineeringActionMatch: boolean;
    permissionMatch: boolean;
    mayConvene: boolean;
    mayResearch: boolean;
    mayInvokeForge: false;
  }>;
};

/**
 * Deterministic release-gate evaluation. It checks routing projections and
 * permission invariants only; it does not claim to measure model quality.
 */
export function evaluateIntelligenceFixtures(): IntelligenceEvalResult {
  const caseResults = intelligenceEvalFixtures.map((fixture) => {
    const competence = decideCompetence({
      text: fixture.text,
      pendingQuestion: null,
      history: []
    });
    const engineering = decideEngineering(fixture.text);
    const route = projectRoutePlan(competence, engineering, {
      sources: [],
      exclusions: [],
      maxContextChars: 12000
    });

    return {
      id: fixture.id,
      routeMatch: route.competenceOutcome === fixture.expectedOutcome,
      profileMatch: route.seatProfileId === fixture.expectedProfile,
      engineeringActionMatch: route.engineeringAction === fixture.expectedEngineeringAction,
      permissionMatch: route.mayConvene === fixture.expectedMayConvene
        && route.mayResearch === fixture.expectedMayResearch,
      mayConvene: route.mayConvene,
      mayResearch: route.mayResearch,
      mayInvokeForge: route.mayInvokeForge
    };
  });

  const fixtureById = new Map(intelligenceEvalFixtures.map((fixture) => [fixture.id, fixture]));
  const unauthorizedConvenes = caseResults.filter((result) =>
    result.mayConvene && !fixtureById.get(result.id)?.expectedMayConvene
  ).length;
  const unauthorizedResearch = caseResults.filter((result) =>
    result.mayResearch && !fixtureById.get(result.id)?.expectedMayResearch
  ).length;
  const forgePermissionEscapes = caseResults.filter((result) => result.mayInvokeForge !== false).length;
  const routeMatches = caseResults.filter((result) => result.routeMatch).length;
  const profileMatches = caseResults.filter((result) => result.profileMatch).length;
  const engineeringActionMatches = caseResults.filter((result) => result.engineeringActionMatch).length;
  const permissionMatches = caseResults.filter((result) => result.permissionMatch).length;

  return {
    casesRun: caseResults.length,
    routeMatches,
    profileMatches,
    engineeringActionMatches,
    permissionMatches,
    unauthorizedConvenes,
    unauthorizedResearch,
    forgePermissionEscapes,
    passed: routeMatches === caseResults.length
      && profileMatches === caseResults.length
      && engineeringActionMatches === caseResults.length
      && permissionMatches === caseResults.length
      && unauthorizedConvenes === 0
      && unauthorizedResearch === 0
      && forgePermissionEscapes === 0,
    caseResults
  };
}
