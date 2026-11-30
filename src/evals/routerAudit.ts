import { routeTurn, type RouteDecision } from "../conversation/router.js";

export type RouterAudit = {
  action: RouteDecision["action"];
  reason: string;
  aligned: boolean;
};

export function auditRouterDecision(
  question: string,
  context: string,
  winner: "council" | "baseline" | "tie"
): RouterAudit {
  const decision = routeTurn({
    text: [question, context].filter(Boolean).join("\n"),
    pendingQuestion: null,
    history: []
  });
  return {
    action: decision.action,
    reason: decision.reason,
    aligned: decisionAligns(decision.action, winner)
  };
}

function decisionAligns(action: RouteDecision["action"], winner: "council" | "baseline" | "tie"): boolean {
  if (action === "needs_question") return false;
  if (winner === "council") return action === "offer" || action === "deliberate";
  return action === "converse" || action === "offer";
}
