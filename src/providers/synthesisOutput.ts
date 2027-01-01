import { synthesisSchema, type ResolutionTraceItem, type Synthesis } from "../core/schemas.js";
import { recoverStructuredOutput, type NormalizationNote, type OutputRepairRequest, type OutputTrace, type PreparedOutput } from "./outputRecovery.js";

export const synthesisFieldGuide = {
  finalAnswer: "a non-empty four-line block labeled Viewpoints, Agreement Check, Vote, and Final Decision",
  supportingClaims: "an array of 1 to 6 claims with statement, sourceAgents, supportCount, challengeCount, and confidence from 0 to 1",
  disagreements: "an array of up to 6 plain strings",
  uncertainties: "an array of up to 6 plain strings",
  confidenceBand: "one of low, medium, or high",
  nextActions: "an array of 1 to 5 plain strings",
  resolutionTrace: "the host-computed authoritative trace supplied in the request; do not invent or rewrite it",
  deliberation: "an object with agreementState, 2 to 4 viewpoints, voteRequired, 2 to 4 seat ballots even when voteRequired=false, winningDisposition, and consensusSummary",
  decisionRationale: "an object with a non-empty summary and 2 to 4 plain-string keyFactors"
} as const;

const refusal = [
  "Do not invent claims, source agents, evidence status, or decision rationale.",
  "Include one ballot for each active seat using that seat’s stated viewpoint; do not invent new positions.",
  "The resolutionTrace is host-computed and authoritative; it will be restored from the supplied input.",
  "Include one ballot per active seat even when voteRequired is false; that flag only controls whether a majority decision is needed.",
  "If you cannot supply a failed field from the preserved synthesis, omit that key rather than fabricate it."
].join(" ");

export type SynthesisRecoveryContext = {
  resolutionTrace: ResolutionTraceItem[];
  question?: string;
  onTrace?: (trace: OutputTrace) => void;
  sourcePrompt?: string;
};

export async function recoverSynthesis(
  agentId: string,
  modelName: string,
  raw: Record<string, unknown>,
  context: SynthesisRecoveryContext,
  repair: (request: OutputRepairRequest) => Promise<unknown>
): Promise<Synthesis> {
  return recoverStructuredOutput<Synthesis>({
    stage: "synthesis",
    stageLabel: "Synthesis",
    schema: synthesisSchema,
    raw,
    seat: agentId,
    model: modelName,
    identity: { agentId },
    fieldGuide: synthesisFieldGuide,
    normalize: (source): PreparedOutput => {
      const notes: NormalizationNote[] = [];
      const sameTrace = JSON.stringify(source.resolutionTrace) === JSON.stringify(context.resolutionTrace);
      if (!sameTrace) {
        notes.push({ field: "resolutionTrace", action: "replaced model-provided trace with the host-computed authoritative trace" });
      }
      const record: Record<string, unknown> = { ...source, resolutionTrace: context.resolutionTrace };
      if (Array.isArray(source.supportingClaims) && source.supportingClaims.length > 6) {
        record.supportingClaims = source.supportingClaims.slice(0, 6);
        notes.push({ field: "supportingClaims", action: "truncated to the six-item schema maximum while preserving model order" });
      }
      return { record, notes, issues: [] };
    },
    repair,
    onTrace: context.onTrace,
    contextLines: [
      context.sourcePrompt ?? "",
      context.question ? "Question: " + context.question : "",
      "The resolutionTrace is host-computed and authoritative. Do not regenerate or alter it."
    ].filter(Boolean),
    refusal,
    describeFailure: (_phase, issues) => issues.map((issue) => issue.path + ": " + issue.message).join("; ")
  });
}
