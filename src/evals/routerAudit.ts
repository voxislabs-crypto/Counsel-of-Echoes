import {
  decideCompetence,
  readCompetencePolicy,
  scoreCompetence,
  type CompetenceAction,
  type CompetenceOutcome
} from "../conversation/competence.js";
import { readRouterMode } from "../conversation/router.js";

export type RouterAudit = {
  action: CompetenceAction;
  outcome: CompetenceOutcome;
  reason: string;
  aligned: boolean;
};

export function auditRouterDecision(
  question: string,
  context: string,
  winner: "council" | "baseline" | "tie",
  env: NodeJS.ProcessEnv = process.env
): RouterAudit {
  const decision = decideCompetence({
    text: [question, context].filter(Boolean).join("\n"),
    pendingQuestion: null,
    pendingResearch: false,
    history: [],
    mode: readRouterMode(env.COE_CONVERSATION_ROUTER),
    policy: readCompetencePolicy(env.COE_COMPETENCE)
  });
  if (!decision.outcome) {
    throw new Error("routerAudit.outcome is required on write.");
  }
  return {
    action: decision.action,
    outcome: decision.outcome,
    reason: decision.reason,
    aligned: scoreCompetence(decision.outcome, winner)
  };
}
