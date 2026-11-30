export const ENGINEERING_TASK_TYPES = [
  "assessment",
  "audit",
  "plan",
  "implement",
  "prototype",
  "debug",
  "test"
] as const;

export type EngineeringTaskType = (typeof ENGINEERING_TASK_TYPES)[number];

export type EngineeringDecision =
  | { action: "none"; reason: string }
  | { action: "hold"; reason: string; taskType: EngineeringTaskType; objective: string }
  | { action: "needs_objective"; reason: string }
  | { action: "invoke"; reason: string; taskType: EngineeringTaskType; objective: string };

const EXPLICIT = [
  /\b(?:please\s+)?(?:ask|run|send|invoke|call|use)\s+forge\b/i,
  /\bforge\s*,?\s+(?:please\s+)?(?:audit|investigate|assess|plan|implement|prototype|debug|test|refactor|build)\b/i
];

const HOLD = [
  /\bimplementation\s+plan\b/i,
  /\barchitectural\s+assessment\b/i,
  /\brepository\s+audit\b/i,
  /\bfeasibility\s+assessment\b/i,
  /\b(?:please\s+)?(?:refactor|implement|prototype)\b/i,
  /\bdebug\s+(?:this|the)\b/i
];

const SUBSTANTIVE = 10;

export function decideEngineering(text: string): EngineeringDecision {
  const body = text.trim();
  if (EXPLICIT.some((pattern) => pattern.test(body))) {
    const objective = objectiveFrom(body);
    if (!objective) {
      return {
        action: "needs_objective",
        reason: "Forge was named, and the engineering work was not."
      };
    }
    return {
      action: "invoke",
      reason: "Explicit request to invoke Forge.",
      taskType: taskTypeFrom(body),
      objective
    };
  }

  if (HOLD.some((pattern) => pattern.test(body)) && body.length >= SUBSTANTIVE) {
    return {
      action: "hold",
      reason: "Engineering work was recognized. Forge stays idle until an explicit request.",
      taskType: taskTypeFrom(body),
      objective: body.slice(0, 4000)
    };
  }

  return {
    action: "none",
    reason: "Ordinary conversation. Forge is not involved."
  };
}

export function taskTypeFrom(text: string): EngineeringTaskType {
  if (/\bimplementation\s+plan\b/i.test(text)) return "plan";
  if (/\barchitectural\s+assessment\b/i.test(text)) return "assessment";
  if (/\bprototype\b/i.test(text)) return "prototype";
  if (/\bdebug|remediat|\bfix\b/i.test(text)) return "debug";
  if (/\bimplement|refactor|\bbuild\b/i.test(text)) return "implement";
  if (/\btest\b/i.test(text)) return "test";
  if (/\bplan\b/i.test(text)) return "plan";
  if (/\bassess/i.test(text)) return "assessment";
  return "audit";
}

function objectiveFrom(text: string): string | null {
  const stripped = text
    .replace(/\b(?:please\s+)?(?:ask|run|send|invoke|call|use)\s+forge\b/gi, " ")
    .replace(/\bforge\s*,?\s+(?:please\s+)?(?:audit|investigate|assess|plan|implement|prototype|debug|test|refactor|build)\b/gi, " ")
    .replace(/\b(?:to|for|on|about)\b/gi, " ")
    .replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (stripped.length < SUBSTANTIVE) return null;
  return stripped.slice(0, 4000);
}
