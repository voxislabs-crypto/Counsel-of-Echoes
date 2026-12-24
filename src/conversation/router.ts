import type { ContextTurn } from "./context.js";

export type RouterMode = "confirm" | "explicit-only";

export type PendingLane = "chamber" | "blackboard";

export type RouteDecision =
  | { action: "converse"; reason: string }
  | { action: "offer"; reason: string; question: string; lane?: PendingLane }
  | { action: "deliberate"; reason: string; question: string }
  | { action: "orchestrate"; reason: string; question: string }
  | { action: "needs_question"; reason: string; target?: PendingLane };

export type RouteInput = {
  text: string;
  pendingQuestion: string | null;
  /** Absent means the pending confirmation, if any, convenes the chamber. */
  pendingKind?: PendingLane;
  history: ContextTurn[];
  mode?: RouterMode;
};

export type RouterPatterns = {
  explicit: RegExp[];
  orchestrate: RegExp[];
  collaborate: RegExp[];
  strong: RegExp[];
  weak: RegExp[];
  yes: RegExp;
  no: RegExp;
};

export const defaultRouterPatterns: RouterPatterns = {
  explicit: [
    /\b(?:please\s+)?(?:run|convene|open|ask|start)\s+the\s+(?:council|chamber)\b/i,
    /\b(?:full\s+council|council\s+deliberation|multi-seat|deliberate\s+on\s+this)\b/i,
    /\bput\s+this\s+to\s+the\s+(?:council|chamber)\b/i,
    /\bask\s+the\s+seats\b/i
  ],
  orchestrate: [
    /\bhave\s+the\s+agents\s+(?:coordinate|collaborate|research|break\s+this\s+down)\b/i,
    /\bhave\s+the\s+seats\s+(?:coordinate|collaborate|research)\b/i,
    /\bhave\s+them\s+collaborate\b/i,
    /\bbreak\s+this\s+down\s+and\s+collaborate\b/i
  ],
  collaborate: [
    /\bcollaborate\b/i,
    /\bcollaboration\b/i,
    /\bcoordinate\b/i,
    /\bbreak\s+this\s+down\b/i
  ],
  strong: [
    /\bdecide\s+between\b/i,
    /\bwhich\s+(?:of\s+these|approach|option)\b/i,
    /\bcompeting\s+(?:approaches|designs|options)\b/i,
    /\bhigh-impact\b/i,
    /\bneed\s+the\s+council\b/i
  ],
  weak: [
    /\barchitect/i,
    /\btrade-?offs?\b/i,
    /\binfrastructure\b/i,
    /\bversus\b|\bvs\.?\b/i,
    /\bshould\s+we\b/i,
    /\buncertain/i,
    /\bconflict/i
  ],
  yes: /^(yes|yeah|yep|sure|ok|okay|do it|run it|go ahead|please|convene|confirm)[.!]?$/i,
  no: /^(no|nope|not now|skip|don't|do not|keep talking|just talk)[.!]?$/i
};

const SUBSTANTIVE_LENGTH = 10;

export function readRouterMode(value: string | undefined): RouterMode {
  return value === "explicit-only" ? "explicit-only" : "confirm";
}

export function routeTurn(input: RouteInput, patterns: RouterPatterns = defaultRouterPatterns): RouteDecision {
  const text = input.text.trim();
  const mode = input.mode ?? "confirm";
  const pending = input.pendingQuestion;

  if (pending && patterns.yes.test(text)) {
    if (input.pendingKind === "blackboard") {
      return {
        action: "orchestrate",
        reason: "Confirmation accepted.",
        question: pending
      };
    }
    return {
      action: "deliberate",
      reason: "Confirmation accepted.",
      question: pending
    };
  }

  if (pending && patterns.no.test(text)) {
    return {
      action: "converse",
      reason: "Confirmation declined."
    };
  }

  if (patterns.explicit.some((pattern) => pattern.test(text))) {
    const question = substantiveQuestion(text, input.history) ?? (pending && pending.length >= SUBSTANTIVE_LENGTH ? pending : null);
    if (!question) {
      return {
        action: "needs_question",
        reason: "Waiting for a question the chamber can take up."
      };
    }

    return {
      action: "deliberate",
      reason: "Explicit request for the council.",
      question
    };
  }

  if (patterns.orchestrate.some((pattern) => pattern.test(text))) {
    const objective = orchestrationQuestion(text, input.history);
    if (!objective) {
      return {
        action: "needs_question",
        reason: "Waiting for an objective the blackboard can take up.",
        target: "blackboard"
      };
    }
    return {
      action: "orchestrate",
      reason: "Explicit request for the seats to coordinate.",
      question: objective
    };
  }

  const question = text.length >= SUBSTANTIVE_LENGTH ? text.slice(0, 4000) : null;
  if (!question || mode === "explicit-only") {
    return {
      action: "converse",
      reason: mode === "explicit-only" && question && offerReason(text, patterns)
        ? "Heuristic deliberation is off. Ask for the council explicitly."
        : "Ordinary conversation."
    };
  }

  const offer = offerReason(text, patterns);
  if (offer) {
    return {
      action: "offer",
      reason: offer,
      question,
      lane: "chamber"
    };
  }

  if (patterns.collaborate.some((pattern) => pattern.test(text))) {
    return {
      action: "offer",
      reason: "The seats can coordinate on the blackboard. Confirm before they start.",
      question,
      lane: "blackboard"
    };
  }

  return {
    action: "converse",
    reason: "Ordinary conversation."
  };
}

function offerReason(text: string, patterns: RouterPatterns): string | null {
  if (patterns.strong.some((pattern) => pattern.test(text))) {
    return "A decision between alternatives. Confirm before convening the chamber.";
  }

  const weakHits = patterns.weak.filter((pattern) => pattern.test(text)).length;
  if (weakHits >= 2) {
    return "Several decision signals. Confirm before convening the chamber.";
  }

  return null;
}

export function deliberationOfferReason(text: string, patterns: RouterPatterns): string | null {
  return offerReason(text, patterns);
}

export function substantiveQuestion(text: string, history: ContextTurn[]): string | null {
  const stripped = stripCommand(text);
  if (stripped.length >= SUBSTANTIVE_LENGTH) return stripped.slice(0, 4000);

  for (const message of [...history].reverse()) {
    if (message.role !== "user") continue;
    const body = stripCommand(message.content);
    if (body.length >= SUBSTANTIVE_LENGTH) return body.slice(0, 4000);
  }

  return null;
}

function orchestrationQuestion(text: string, history: ContextTurn[]): string | null {
  const stripped = stripOrchestrationCommand(text);
  if (stripped.length >= SUBSTANTIVE_LENGTH) return stripped.slice(0, 4000);

  for (const message of [...history].reverse()) {
    if (message.role !== "user") continue;
    const body = stripOrchestrationCommand(message.content);
    if (body.length >= SUBSTANTIVE_LENGTH) return body.slice(0, 4000);
  }

  return null;
}

function stripOrchestrationCommand(text: string): string {
  return text
    .replace(/\bhave\s+the\s+agents\s+(?:coordinate|collaborate|research|break\s+this\s+down)\b/gi, " ")
    .replace(/\bhave\s+the\s+seats\s+(?:coordinate|collaborate|research)\b/gi, " ")
    .replace(/\bhave\s+them\s+collaborate\b/gi, " ")
    .replace(/\bbreak\s+this\s+down\s+and\s+collaborate\b/gi, " ")
    .replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function stripCommand(text: string): string {
  return text
    .replace(/\b(?:please\s+)?(?:run|convene|open|ask|start)\s+the\s+(?:council|chamber)\b/gi, " ")
    .replace(/\b(?:full\s+council|council\s+deliberation|multi-seat|deliberate\s+on\s+this|ask\s+the\s+seats)\b/gi, " ")
    .replace(/\bput\s+this\s+to\s+the\s+(?:council|chamber)\b/gi, " ")
    .replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
