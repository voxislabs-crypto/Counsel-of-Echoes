import type { ProviderMode } from "../providers/types.js";
import type { RunStatus, Synthesis } from "../core/schemas.js";
import type { ContextTurn } from "./context.js";
import { buildContextPacket, renderContextPacket, type ContextMaterial } from "../intelligence/contextOrchestrator.js";

const DEFAULT_CONTEXT_LIMIT = 10_000;

export type DeliberationRunView = {
  runId: string;
  status: RunStatus;
  error?: string;
  synthesis?: Pick<Synthesis, "finalAnswer" | "confidenceBand" | "disagreements" | "uncertainties" | "resolutionTrace">;
};

export type DeliberationSignal = {
  type: "run.completed" | "run.failed";
  message?: string;
};

export type DeliberationOutcome =
  | { status: "pending" }
  | { status: "completed"; content: string; event: "deliberation.completed" }
  | { status: "failed"; content: string; event: "deliberation.failed" | "deliberation.unavailable"; error: string };

export function assembleDeliberationInput(input: {
  question: string;
  summary: string;
  recent: ContextTurn[];
  mode?: ProviderMode;
  research?: boolean;
  priorArtifacts?: ContextMaterial[];
}): {
  question: string;
  context: string;
  mode?: ProviderMode;
  research: boolean;
  lens: "general";
} {
  const question = input.question.trim().slice(0, 4000);
  if (question.length < 10) {
    throw new Error("The chamber needs a question of at least 10 characters.");
  }

  return {
    question,
    context: renderContextPacket(buildContextPacket({
      materials: [{
        kind: "conversation",
        reference: "deliberation-context",
        purpose: "Bounded folded summary and recent role-tagged turns for this council run.",
        required: true,
        trust: "system_context",
        retrievedAt: new Date().toISOString(),
        content: boundContext(input.summary, input.recent, input.priorArtifacts?.length ? 6500 : DEFAULT_CONTEXT_LIMIT)
      }, ...(input.priorArtifacts ?? [])],
      maxContextChars: DEFAULT_CONTEXT_LIMIT
    })),
    ...(input.mode ? { mode: input.mode } : {}),
    research: input.research === true,
    lens: "general"
  };
}

export function classifyDeliberation(
  run: DeliberationRunView | undefined,
  signal?: DeliberationSignal
): DeliberationOutcome {
  if (!run) {
    if (!signal) return { status: "pending" };
    if (signal.type === "run.failed") {
      return failed(signal.message || "The chamber run failed.", "deliberation.failed");
    }
    return {
      status: "failed",
      event: "deliberation.unavailable",
      error: "result unavailable",
      content: "The chamber signaled an update, but the run record could not be read. This was not a successful deliberation. The conversation is still open."
    };
  }

  if (signal?.type === "run.failed" || run.status === "failed") {
    return failed(signal?.message || run.error || "The chamber run failed.", "deliberation.failed");
  }

  const terminal = signal?.type === "run.completed" || run.status === "completed";
  if (!terminal) return { status: "pending" };

  if (!run.synthesis?.finalAnswer) {
    return failed("The chamber run ended without a verdict.", "deliberation.failed");
  }

  const disagreements = listOrNone(run.synthesis.disagreements);
  const uncertainties = listOrNone(run.synthesis.uncertainties);
  return {
    status: "completed",
    event: "deliberation.completed",
    content: [
      "The chamber finished this deliberation.",
      `Verdict: ${run.synthesis.finalAnswer}`,
      `Confidence: ${run.synthesis.confidenceBand}.`,
      `Disagreements: ${disagreements}`,
      `Uncertainties: ${uncertainties}`,
      formatResolutionTrace(run.synthesis.resolutionTrace),
      "Nothing was executed. The thread stays open."
    ].filter(Boolean).join("\n")
  };
}

export function chamberOpenedCopy(question: string, runId: string): string {
  return `The chamber is deliberating this question: ${question}\nRun ${runId}. You can keep talking here. Nothing will be executed.`;
}

export function needsQuestionCopy(): string {
  return "Name the question the chamber should take up, or keep talking here. The council has not started a run.";
}

export function lookupClarifyCopy(): string {
  return "Name what to look up. Nothing was searched, and the chamber has not started.";
}

export function offerSuffix(reason: string): string {
  return `\n\nThis could use the chamber: ${reason} Reply yes to convene the council, or keep going here. Nothing will run until you confirm.`;
}

function failed(error: string, event: "deliberation.failed"): DeliberationOutcome {
  const detail = error.trim().slice(0, 500);
  return {
    status: "failed",
    event,
    error: detail,
    content: `The chamber run failed: ${detail} The conversation is still open. You can keep talking or ask to run the council again.`
  };
}

function formatResolutionTrace(trace: Synthesis["resolutionTrace"] | undefined): string {
  const lines = (trace ?? []).slice(0, 6).map((item) => {
    const statement = item.statement.trim().slice(0, 160);
    return `- ${item.disposition} (${item.evidenceStatus}): ${statement}`;
  });
  if (lines.length === 0) return "";
  return ["Resolution trace:", ...lines].join("\n");
}

function listOrNone(items: string[] | undefined): string {
  const values = (items ?? []).map((item) => item.trim()).filter(Boolean).slice(0, 3);
  return values.length > 0 ? values.join(" ") : "none recorded";
}

function boundContext(summary: string, recent: ContextTurn[], maxChars: number): string {
  const lines = recent.map((turn) => `${turn.role === "user" ? "User" : "Council"}: ${turn.content}`);
  while (lines.length > 1 && render(summary, lines).length > maxChars) {
    lines.shift();
  }

  let folded = summary.trim();
  let rendered = render(folded, lines);
  if (rendered.length <= maxChars) return rendered;

  const overflow = rendered.length - maxChars;
  folded = folded.slice(Math.min(folded.length, overflow));
  rendered = render(folded, lines);
  return rendered.slice(0, maxChars);
}

function render(summary: string, lines: string[]): string {
  return [`Folded summary:\n${summary || "none"}`, `Recent turns:\n${lines.join("\n")}`].join("\n\n");
}
