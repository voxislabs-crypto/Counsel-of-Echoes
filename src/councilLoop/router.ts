export type RouteLane = "conversational" | "coding";

export type RouteDecision = {
  lane: RouteLane;
  confidence: "high" | "low";
  needsOverride: boolean;
  reasons: string[];
};

const codeSignals: Array<[RegExp, string]> = [
  [/```/, "code fence"],
  [/\b(function|class|interface|import |export |const |let |var |def |return |async |await )\b/, "code keyword"],
  [/\b(refactor|stack trace|compile error|typescript|pytest|bugfix)\b/i, "coding task"],
  [/\b[\w.-]+\.(ts|tsx|js|jsx|py|go|rs|java|cs|cpp|css|html|sql)\b/, "source file"],
  [/(?:^|\s)(?:src|lib|app|public|dist)[/\\][\w./\\-]+/, "file path"],
  [/\b(fix|implement|debug)\b.{0,48}\b(function|bug|error|code|test|api)\b/i, "implementation request"],
  [/^\s*at \S+ \([^)]+:\d+:\d+\)/m, "stack frame"]
];

const talkSignals: Array<[RegExp, string]> = [
  [/\?/, "question"],
  [/\b(should|whether|why|what do you think|opinion|agree|disagree|better|worse)\b/i, "deliberative wording"],
  [/\b(pros and cons|trade-?offs?|which is better)\b/i, "comparison"]
];

/** Keyword and structure split. Mixed or empty signals stay low confidence for a manual override. */
export function classifyCouncilInput(input: string): RouteDecision {
  const text = input.trim();
  const reasons = [
    ...matched(text, codeSignals).map((reason) => `code: ${reason}`),
    ...matched(text, talkSignals).map((reason) => `talk: ${reason}`)
  ];
  const code = reasons.filter((reason) => reason.startsWith("code:")).length;
  const talk = reasons.filter((reason) => reason.startsWith("talk:")).length;
  if (code > 0 && talk === 0) {
    return { lane: "coding", confidence: "high", needsOverride: false, reasons };
  }
  if (talk > 0 && code === 0) {
    return { lane: "conversational", confidence: "high", needsOverride: false, reasons };
  }
  if (code > 0 && talk > 0) {
    return {
      lane: code > talk ? "coding" : "conversational",
      confidence: "low",
      needsOverride: true,
      reasons
    };
  }
  return {
    lane: "conversational",
    confidence: "low",
    needsOverride: true,
    reasons: ["no conversational or coding signal"]
  };
}

function matched(text: string, signals: Array<[RegExp, string]>): string[] {
  return signals.filter(([pattern]) => pattern.test(text)).map(([, reason]) => reason);
}
