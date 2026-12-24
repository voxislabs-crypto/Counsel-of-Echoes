import type { CompetenceDecision } from "../conversation/competence.js";
import type { EngineeringDecision } from "../forge/orchestration.js";
import { routePlanSchema, taskIntentSchema, type RoutePlan, type TaskIntent } from "./contracts.js";
import { profileForIntent } from "./profiles.js";

/**
 * Projects the existing deterministic routing decisions into the shared task contract.
 * This adapter does not reclassify text, start research, convene the chamber, or invoke Forge.
 */
export function projectTaskIntent(
  competence: CompetenceDecision,
  engineering: EngineeringDecision
): TaskIntent {
  const isEngineering = engineering.action !== "none";
  const blackboard = !isEngineering && (competence.outcome === "orchestrate" || competence.lane === "blackboard");
  const kind = isEngineering
    ? "engineering"
    : blackboard
      ? "architecture"
      : competence.outcome === "research"
        ? "factual_lookup"
        : competence.outcome === "offer" || competence.outcome === "deliberate"
          ? "decision"
          : "conversation";

  const requiredCapabilities: TaskIntent["requiredCapabilities"] = ["reasoning"];
  if (competence.outcome === "research" || competence.research) requiredCapabilities.push("web_research");
  if (isEngineering) requiredCapabilities.push("repository_read");
  if (blackboard) requiredCapabilities.push("planning");

  const deliberation: TaskIntent["deliberation"] = blackboard
    ? competence.outcome === "orchestrate" ? "recommended" : "optional"
    : competence.outcome === "deliberate"
      ? "required"
      : competence.outcome === "offer"
        ? "optional"
        : "none";

  const explicitRequest = competence.outcome === "deliberate"
    || competence.outcome === "orchestrate"
    || engineering.action === "invoke"
    || engineering.action === "needs_objective";
  const blackboardScope = (competence.question ?? competence.reason).slice(0, 500);
  const scope = engineering.action === "invoke" || engineering.action === "hold"
    ? engineering.objective
    : competence.outcome === "deliberate"
      ? competence.question
      : blackboard
        ? blackboardScope
        : null;

  return taskIntentSchema.parse({
    kind,
    requestedOutcome: engineering.action === "invoke" || engineering.action === "hold" || engineering.action === "needs_objective"
      ? engineering.action === "needs_objective" ? "Clarify the engineering objective." : engineering.objective
      : blackboard
        ? (competence.question ?? competence.reason).slice(0, 1000)
        : competence.question ?? competence.reason,
    complexity: isEngineering ? "complex" : blackboard || competence.outcome === "deliberate" ? "moderate" : "routine",
    requiredCapabilities,
    deliberation,
    clarificationRequired: competence.outcome === "clarify" || engineering.action === "needs_objective",
    externalActionRequested: engineering.action === "invoke",
    authorization: {
      userExplicitlyRequested: explicitRequest,
      scope
    },
    confidence: 1,
    rationale: `Projected from deterministic competence route "${competence.outcome}" and engineering route "${engineering.action}".`
  });
}

/** Creates an advisory route plan while keeping all execution permissions closed. */
export function projectRoutePlan(
  competence: CompetenceDecision,
  engineering: EngineeringDecision,
  context: RoutePlan["context"],
  seatProfileId: string | null = null
): RoutePlan {
  const intent = projectTaskIntent(competence, engineering);
  return routePlanSchema.parse({
    intent,
    context,
    seatProfileId: seatProfileId ?? profileForIntent(intent).id,
    competenceOutcome: competence.outcome,
    engineeringAction: engineering.action,
    mayConvene: competence.outcome === "deliberate",
    mayResearch: competence.outcome === "research" || competence.research,
    mayInvokeForge: false
  });
}
