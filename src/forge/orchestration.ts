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

const SUPPRESSION = [
  /\b(?:do not|don't|dont|never)\b/i,
  /\bnot\s+authoriz/i,
  /\b(?:what happens if|what if)\b/i,
  /\bif\s+(?:we|i)\b/i,
  /\b(?:might|may)\s+(?:ask|invoke|run|call|use)\b/i,
  /\b(?:was\s+)?thinking\s+about\b/i,
  /\bperhaps\b/i,
  /\bmaybe\b/i,
  /\bshould\s+consider\b/i,
  /\bconsider\s+whether\b/i
];

const REQUESTED_VERB = /\b(?:ask|run|send|invoke|call|use)\s+forge\s+(?:to\s+)?(audit|investigate|inspect|explain|assess|plan|implement|prototype|debug|test|refactor|build|fix|modify)\b/i;
const FORGE_VERB = /\bforge\s*,?\s+(?:please\s+)?(audit|investigate|inspect|explain|assess|plan|implement|prototype|debug|test|refactor|build|fix|modify)\b/i;

const VERB_TYPE: Record<string, EngineeringTaskType> = {
  audit: "audit",
  investigate: "audit",
  inspect: "audit",
  explain: "audit",
  assess: "assessment",
  plan: "plan",
  prototype: "prototype",
  debug: "debug",
  fix: "debug",
  implement: "implement",
  refactor: "implement",
  build: "implement",
  modify: "implement",
  test: "test"
};

function earliestExplicit(body: string): number {
  let index = -1;
  for (const pattern of EXPLICIT) {
    const match = pattern.exec(body);
    if (!match) continue;
    if (index < 0 || match.index < index) index = match.index;
  }
  return index;
}

function suppressionWindow(body: string, matchIndex: number): string {
  let start = 0;
  for (const mark of [".", "!", "?", "\n"]) {
    const at = body.lastIndexOf(mark, Math.max(0, matchIndex - 1));
    if (at >= start) start = at + 1;
  }
  return body.slice(start, Math.min(body.length, matchIndex + 24));
}

function invocationSuppressed(body: string): boolean {
  const index = earliestExplicit(body);
  if (index < 0) return false;
  const window = suppressionWindow(body, index);
  return SUPPRESSION.some((pattern) => pattern.test(window));
}

export function decideEngineering(text: string): EngineeringDecision {
  const body = text.trim();
  if (earliestExplicit(body) >= 0) {
    if (invocationSuppressed(body)) {
      if (body.length >= SUBSTANTIVE) {
        return {
          action: "hold",
          reason: "Forge was mentioned without an execution request.",
          taskType: taskTypeFrom(body),
          objective: body.slice(0, 4000)
        };
      }
      return {
        action: "none",
        reason: "Forge was mentioned without an execution request."
      };
    }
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
  const requested = REQUESTED_VERB.exec(text) ?? FORGE_VERB.exec(text);
  if (requested) {
    const verb = requested[1].toLowerCase();
    if (verb === "plan" && /\bimplementation\s+plan\b/i.test(text)) return "plan";
    return VERB_TYPE[verb] ?? "audit";
  }
  if (/\bimplementation\s+plan\b/i.test(text)) return "plan";
  if (/\barchitectural\s+assessment\b/i.test(text)) return "assessment";
  const inspects = /\b(?:audit|investigate|inspect|explain|assess)/i.test(text);
  const mutates = /\b(?:implement|refactor|\bbuild\b|\bmodify\b|\bdebug\b|remediat|\bfix\b)/i.test(text);
  if (inspects && mutates) {
    if (/\bassess/i.test(text)) return "assessment";
    if (/\bplan\b/i.test(text)) return "plan";
    return "audit";
  }
  if (/\bprototype\b/i.test(text)) return "prototype";
  if (/\bdebug|remediat|\bfix\b/i.test(text)) return "debug";
  if (/\bimplement|refactor|\bbuild\b|\bmodify\b/i.test(text)) return "implement";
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
