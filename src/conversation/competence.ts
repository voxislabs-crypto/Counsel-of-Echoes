import type { ContextTurn } from "./context.js";
import {
  defaultRouterPatterns,
  deliberationOfferReason,
  routeTurn,
  type PendingLane,
  type RouteDecision,
  type RouterMode,
  type RouterPatterns
} from "./router.js";

export const competenceOutcomes = [
  "respond",
  "clarify",
  "research",
  "offer",
  "deliberate",
  "orchestrate"
] as const;

export type CompetenceOutcome = (typeof competenceOutcomes)[number];

export type CompetenceAction =
  | "converse"
  | "needs_question"
  | "research"
  | "offer"
  | "deliberate"
  | "orchestrate";

export type ClarifyTarget = "chamber" | "lookup" | "blackboard";

export type CompetenceDecision = {
  outcome: CompetenceOutcome;
  action: CompetenceAction;
  reason: string;
  question: string | null;
  research: boolean;
  clarifyTarget: ClarifyTarget | null;
  /** Set when the route is a chamber or blackboard offer, or a blackboard start. */
  lane?: PendingLane;
};

export type CompetencePolicy = "full" | "route-only";

export type CompetenceInput = {
  text: string;
  pendingQuestion: string | null;
  /** Absent means false. A later `yes` reads this stored bit. It does not re-scan the word "yes". */
  pendingResearch?: boolean;
  pendingKind?: PendingLane;
  history: ContextTurn[];
  mode?: RouterMode;
  policy?: CompetencePolicy;
};

export const AUTHORIZED_DELIBERATION_REASON = "Council convened with source gathering.";

/** Closed list. An extra flag. Never creates a convene or an offer, and never overrides `routeTurn`. */
export const gatherSourcePhrases: RegExp[] = [
  /\bgather\s+sources?\b/i,
  /\blook\s+up\s+sources?\b/i,
  /\bwith\s+sources\b/i
];

export const defaultBareDeixis: RegExp[] = [
  /^(?:please\s+)?look\s+(?:this|that|it)\s+up[.!?]?$/i,
  /^(?:please\s+)?look\s+up[.!?]?$/i,
  /^(?:please\s+)?(?:find|gather)\s+sources?[.!]?$/i,
  /^(?:please\s+)?search\s+for(?:\s+(?:this|that|it))?[.!]?$/i,
  /^(?:please\s+)?(?:can|could|would)\s+you\s+look\s+(?:this|that|it)\s+up[.!?]?$/i
];

export const defaultResearchCues: RegExp[] = [
  /^(?:please\s+)?look\s+up\s+\S/i,
  /^(?:please\s+)?search\s+for\s+\S/i,
  /^(?:please\s+)?find\s+sources?\s+\S/i,
  /^(?:please\s+)?gather\s+sources?\s+\S/i,
  /^(?:please\s+)?what\s+is\s+the\s+official\s+height\b/i,
  /^(?:please\s+)?what\s+is\s+the\s+chemical\s+symbol\b/i,
  /^(?:please\s+)?what\s+is\s+(?:the\s+|its\s+)?atomic\s+number\b/i
];

const FACTUAL_LOOKUP_REASON = "Factual lookup. One evidence bundle, then the conversation model.";
const LOOKUP_CLARIFY_REASON = "Lookup had no referent. Nothing was searched.";
const FAILED_CLOSED_REASON = "Routing failed closed. Continuing the conversation.";

export function readCompetencePolicy(value: string | undefined): CompetencePolicy {
  return value === "route-only" ? "route-only" : "full";
}

export function scoreCompetence(
  outcome: CompetenceOutcome,
  winner: "council" | "baseline" | "tie"
): boolean {
  if (outcome === "clarify" || outcome === "orchestrate") return false;
  if (outcome === "offer") return true;
  if (winner === "council") return outcome === "deliberate";
  return outcome === "respond" || outcome === "research";
}

export function assertCompetenceShape(decision: CompetenceDecision): void {
  const carriesQuestion = decision.outcome === "offer"
    || decision.outcome === "deliberate"
    || decision.outcome === "research"
    || decision.outcome === "orchestrate";
  const researchAllowed = decision.outcome === "research"
    || decision.outcome === "offer"
    || decision.outcome === "deliberate";
  const actionByOutcome: Record<CompetenceOutcome, CompetenceAction> = {
    respond: "converse",
    clarify: "needs_question",
    research: "research",
    offer: "offer",
    deliberate: "deliberate",
    orchestrate: "orchestrate"
  };
  const reasonOk = typeof decision.reason === "string"
    && decision.reason.length >= 1
    && decision.reason.length <= 300;
  const researchOk = decision.research === false || (decision.research === true && researchAllowed);
  const questionOk = carriesQuestion
    ? typeof decision.question === "string"
    : decision.question === null;
  const clarifyOk = decision.outcome === "clarify"
    ? decision.clarifyTarget === "chamber" || decision.clarifyTarget === "lookup" || decision.clarifyTarget === "blackboard"
    : decision.clarifyTarget === null;
  const laneOk = decision.outcome === "orchestrate"
    ? decision.lane === "blackboard"
    : decision.lane === undefined || decision.lane === "chamber" || decision.lane === "blackboard";
  if (
    decision.action !== actionByOutcome[decision.outcome]
    || !reasonOk
    || !researchOk
    || !questionOk
    || !clarifyOk
    || !laneOk
  ) {
    throw new Error("Competence decision is internally inconsistent.");
  }
}

export function failedClosedCompetence(): CompetenceDecision {
  return {
    outcome: "respond",
    action: "converse",
    reason: FAILED_CLOSED_REASON,
    question: null,
    research: false,
    clarifyTarget: null
  };
}

export function decideCompetence(
  input: CompetenceInput,
  patterns: RouterPatterns = defaultRouterPatterns,
  researchCues: RegExp[] = defaultResearchCues,
  bareDeixis: RegExp[] = defaultBareDeixis
): CompetenceDecision {
  try {
    const routed = routeTurn({
      text: input.text,
      pendingQuestion: input.pendingQuestion,
      pendingKind: input.pendingKind,
      history: input.history,
      mode: input.mode
    }, patterns);
    const policy = input.policy ?? "full";
    let decision: CompetenceDecision;
    if (policy === "route-only") {
      decision = project(routed, false);
    } else if (routed.reason === "Confirmation declined.") {
      decision = project(routed, false);
    } else if (routed.action !== "converse") {
      decision = projectAuthorized(routed, input);
    } else if ((input.mode ?? "confirm") === "explicit-only" && deliberationOfferReason(input.text, patterns)) {
      decision = project(routed, false);
    } else {
      decision = classifyLookup(input.text, routed, researchCues, bareDeixis);
    }
    assertCompetenceShape(decision);
    return decision;
  } catch (error) {
    console.error("conversation routing failed closed", error);
    return failedClosedCompetence();
  }
}

function project(routed: RouteDecision, research: boolean): CompetenceDecision {
  if (routed.action === "converse") {
    return {
      outcome: "respond",
      action: "converse",
      reason: routed.reason,
      question: null,
      research: false,
      clarifyTarget: null
    };
  }

  if (routed.action === "needs_question") {
    return {
      outcome: "clarify",
      action: "needs_question",
      reason: routed.reason,
      question: null,
      research: false,
      clarifyTarget: routed.target ?? "chamber"
    };
  }

  if (routed.action === "orchestrate") {
    return {
      outcome: "orchestrate",
      action: "orchestrate",
      reason: routed.reason,
      question: routed.question,
      research: false,
      clarifyTarget: null,
      lane: "blackboard"
    };
  }

  if (routed.action === "offer") {
    return {
      outcome: "offer",
      action: "offer",
      reason: routed.reason,
      question: routed.question,
      research: routed.lane === "blackboard" ? false : research,
      clarifyTarget: null,
      lane: routed.lane ?? "chamber"
    };
  }

  return {
    outcome: "deliberate",
    action: "deliberate",
    reason: research ? AUTHORIZED_DELIBERATION_REASON : routed.reason,
    question: routed.question,
    research,
    clarifyTarget: null,
    lane: "chamber"
  };
}

function projectAuthorized(routed: RouteDecision, input: CompetenceInput): CompetenceDecision {
  if (routed.action === "needs_question" || routed.action === "orchestrate") return project(routed, false);
  if (routed.action === "offer" && routed.lane === "blackboard") return project(routed, false);
  if (routed.action === "deliberate" && routed.reason === "Confirmation accepted.") {
    return project(routed, input.pendingResearch === true);
  }
  if (routed.action === "offer" || routed.action === "deliberate") {
    const research = gatherSourcePhrases.some((pattern) => pattern.test(input.text));
    return project(routed, research);
  }
  return project(routed, false);
}

function classifyLookup(
  text: string,
  routed: RouteDecision,
  researchCues: RegExp[],
  bareDeixis: RegExp[]
): CompetenceDecision {
  const trimmed = text.trim();
  if (bareDeixis.some((pattern) => pattern.test(trimmed))) {
    return {
      outcome: "clarify",
      action: "needs_question",
      reason: LOOKUP_CLARIFY_REASON,
      question: null,
      research: false,
      clarifyTarget: "lookup"
    };
  }

  if (researchCues.some((pattern) => pattern.test(trimmed))) {
    return {
      outcome: "research",
      action: "research",
      reason: FACTUAL_LOOKUP_REASON,
      question: trimmed.slice(0, 4000),
      research: true,
      clarifyTarget: null
    };
  }

  return project(routed, false);
}
