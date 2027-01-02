import { synthesisSchema, type ResolutionTraceItem, type Synthesis } from "../core/schemas.js";
import { recoverStructuredOutput, type NormalizationNote, type OutputRepairRequest, type OutputTrace, type PreparedOutput } from "./outputRecovery.js";

export const synthesisFieldGuide = {
  finalAnswer: "a non-empty four-line block labeled Viewpoints, Agreement Check, Vote, and Final Decision",
  supportingClaims: "an array of 0 to 6 claims derived only from accepted or monitor entries in the host resolutionTrace; return an empty array if no claims meet either disposition",
  disagreements: "an array of up to 6 plain strings",
  uncertainties: "an array of up to 6 plain strings",
  confidenceBand: "one of low, medium, or high",
  nextActions: "an array of 1 to 5 plain strings; preserve the model priority order",
  resolutionTrace: "the host-computed authoritative trace supplied in the request; do not invent or rewrite it",
  deliberation: "an object with agreementState, 2 to 4 viewpoints, voteRequired, 2 to 4 seat ballots even when voteRequired=false, winningDisposition, and consensusSummary",
  decisionRationale: "an object with a non-empty summary and 2 to 4 plain-string keyFactors"
} as const;

const refusal = [
  "Do not invent claims, source agents, or evidence status.",
  "Include one ballot for each active seat using that seat's stated viewpoint; do not invent new positions.",
  "The resolutionTrace is host-computed and authoritative; it will be restored from the supplied input.",
  "Supporting claims must be selected only from accepted or monitor entries in the host resolutionTrace; never invent claim counts or source agents. If no claims meet either disposition, return an empty supportingClaims array and state that no claim was accepted.",
  "Every challenged claim must be represented in disagreements. Claims with unchecked, unsupported, or contradicted evidence must be explicitly provisional and must not be presented as verified.",
  "Include one ballot per active seat even when voteRequired is false; that flag only controls whether a majority decision is needed.",
  "If you cannot supply a failed field from the preserved synthesis, omit that key rather than fabricate it.",
  "If decisionRationale is omitted, the host may derive a concise rationale only from already validated synthesis fields."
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
      const deliberation = record.deliberation && typeof record.deliberation === "object"
        ? record.deliberation as Record<string, unknown>
        : undefined;
      if (deliberation) {
        const normalizeDisposition = (value: unknown): unknown => {
          if (typeof value !== "string") return value;
          const normalized = value.trim().toLowerCase();
          if (normalized === "accept") return "accepted";
          if (normalized === "reject") return "rejected";
          return value;
        };
        let normalizedEnum = false;
        const viewpoints = Array.isArray(deliberation.viewpoints)
          ? deliberation.viewpoints.map((item) => {
            if (!item || typeof item !== "object") return item;
            const viewpoint = item as Record<string, unknown>;
            const disposition = normalizeDisposition(viewpoint.disposition);
            if (disposition !== viewpoint.disposition) normalizedEnum = true;
            return { ...viewpoint, disposition };
          })
          : deliberation.viewpoints;
        const votes = Array.isArray(deliberation.votes)
          ? deliberation.votes.map((item) => {
            if (!item || typeof item !== "object") return item;
            const vote = item as Record<string, unknown>;
            const ballot = normalizeDisposition(vote.ballot);
            if (ballot !== vote.ballot) normalizedEnum = true;
            return { ...vote, ballot };
          })
          : deliberation.votes;
        const winningDisposition = normalizeDisposition(deliberation.winningDisposition);
        if (winningDisposition !== deliberation.winningDisposition) normalizedEnum = true;
        if (normalizedEnum) {
          record.deliberation = { ...deliberation, viewpoints, votes, winningDisposition };
          notes.push({ field: "deliberation", action: "normalized common accept/reject shorthand to the canonical accepted/rejected enum values" });
        }
      }
      if (typeof record.finalAnswer === "string") {
        const normalizedFinalAnswer = record.finalAnswer.replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").replace(/\\r/g, "\n");
        if (normalizedFinalAnswer !== record.finalAnswer) {
          record.finalAnswer = normalizedFinalAnswer;
          notes.push({ field: "finalAnswer", action: "converted escaped newline sequences into actual line breaks before applying host evidence caveats" });
        }
      }
      const acceptedTrace = context.resolutionTrace.filter((item) => item.disposition === "accepted");
      const monitorTrace = context.resolutionTrace.filter((item) => item.disposition === "monitor");
      const selectedTrace = (acceptedTrace.length > 0 ? acceptedTrace : monitorTrace).slice(0, 6);
      const canonicalSupportingClaims = selectedTrace.map((item) => ({
        statement: item.statement,
        sourceAgents: item.sourceAgents,
        supportCount: item.sourceAgents.length,
        challengeCount: item.challengedBy.length,
        confidence: item.score
      }));
      if (JSON.stringify(source.supportingClaims) !== JSON.stringify(canonicalSupportingClaims)) {
        notes.push({ field: "supportingClaims", action: "rebuilt from the host-computed resolution trace; model-selected claims and counts are non-authoritative" });
      }
      record.supportingClaims = canonicalSupportingClaims;
      const mergeNotes = (value: unknown, additions: string[]): string[] => {
        const existing = Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
        return [...new Set([...existing, ...additions])].slice(0, 6);
      };
      const noAcceptedClaims = acceptedTrace.length === 0;
      if (noAcceptedClaims) {
        record.confidenceBand = "low";
        const decisionLine = monitorTrace.length > 0
          ? "Final Decision: Monitor — no claim met the host acceptance criteria; resolve outstanding challenges before implementation."
          : "Final Decision: No claims accepted — the host resolution trace rejected all candidate claims.";
        if (typeof record.finalAnswer === "string") {
          const lines = record.finalAnswer.split(/\r?\n/);
          const decisionIndex = lines.findIndex((line) => /^Final Decision\s*:/i.test(line));
          if (decisionIndex >= 0) lines[decisionIndex] = decisionLine;
          else lines.push(decisionLine);
          record.finalAnswer = lines.join("\n");
        }
        const action = monitorTrace.length > 0
          ? "Resolve outstanding peer challenges and attach source evidence before implementation."
          : "Reassess rejected claims with source evidence before implementation.";
        const actions = Array.isArray(record.nextActions) ? record.nextActions.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
        record.nextActions = [action, ...actions].slice(0, 5);
        const rationale = record.decisionRationale && typeof record.decisionRationale === "object" ? record.decisionRationale as Record<string, unknown> : undefined;
        if (rationale && Array.isArray(rationale.keyFactors)) {
          const keyFactors = mergeNotes(rationale.keyFactors, ["No claim met the host acceptance criteria; the conclusion remains provisional."]).slice(0, 4);
          record.decisionRationale = { ...rationale, keyFactors };
        }
        notes.push({ field: "supportingClaims", action: monitorTrace.length > 0 ? "restricted supporting claims to monitor entries because the host trace accepted none" : "cleared model-provided supporting claims because the host trace accepted or monitored none" });
        notes.push({ field: "finalAnswer", action: "replaced the final decision with the host-trace outcome because no claim was accepted" });
      }
      const challengeNotes = context.resolutionTrace
        .filter((item) => item.challengedBy.length > 0)
        .map((item) => item.claimRef + " is challenged by " + item.challengedBy.join(", ") + ": " + item.rationale);
      const uncertaintyNotes = context.resolutionTrace
        .filter((item) => item.evidenceStatus !== "supported")
        .map((item) => item.claimRef + " has evidence status " + item.evidenceStatus + "; do not treat it as independently verified.");

      if (challengeNotes.length > 0) {
        const disagreements = mergeNotes(source.disagreements, challengeNotes);
        if (JSON.stringify(source.disagreements) !== JSON.stringify(disagreements)) {
          notes.push({ field: "disagreements", action: "merged host-trace challenge details so peer objections remain visible in synthesis" });
        }
        record.disagreements = disagreements;
      }
      if (uncertaintyNotes.length > 0) {
        const uncertainties = mergeNotes(source.uncertainties, uncertaintyNotes);
        if (JSON.stringify(source.uncertainties) !== JSON.stringify(uncertainties)) {
          notes.push({ field: "uncertainties", action: "merged host-trace evidence status so unchecked or unsupported claims remain explicitly provisional" });
        }
        record.uncertainties = uncertainties;
        if (record.confidenceBand !== "low") {
          record.confidenceBand = "low";
          notes.push({ field: "confidenceBand", action: "lowered to low because at least one host-traced claim lacks supported evidence" });
        }
        if (typeof record.finalAnswer === "string") {
          const lines = record.finalAnswer.split(/\r?\n/);
          const decisionIndex = lines.findIndex((line) => /^Final Decision\s*:/i.test(line));
          const caveat = "Provisional: at least one claim remains unchecked or unsupported; verify source evidence before implementation.";
          if (decisionIndex >= 0 && !/provisional|unchecked|unsupported/i.test(lines[decisionIndex])) {
            lines[decisionIndex] = lines[decisionIndex] + " " + caveat;
            record.finalAnswer = lines.join("\n");
            notes.push({ field: "finalAnswer", action: "appended a host-derived provisional-evidence caveat to the final decision line" });
          }
        }
        const rationale = record.decisionRationale && typeof record.decisionRationale === "object" ? record.decisionRationale as Record<string, unknown> : undefined;
        if (rationale && Array.isArray(rationale.keyFactors)) {
          const keyFactors = mergeNotes(rationale.keyFactors, ["At least one claim remains unchecked or unsupported; treat the conclusion as provisional."]).slice(0, 4);
          if (JSON.stringify(rationale.keyFactors) !== JSON.stringify(keyFactors)) {
            record.decisionRationale = { ...rationale, keyFactors };
            notes.push({ field: "decisionRationale.keyFactors", action: "added a host-derived provisional-evidence factor" });
          }
        }
        const verificationAction = "Verify each unchecked, unsupported, or contradicted claim against source evidence before implementation.";
        const actions = Array.isArray(record.nextActions) ? record.nextActions.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
        if (!actions.some((item) => item.toLowerCase().includes("verify") && item.toLowerCase().includes("evidence"))) {
          record.nextActions = [verificationAction, ...actions].slice(0, 5);
          notes.push({ field: "nextActions", action: "added a source-evidence verification action for provisional claims" });
        }
      }
      if (Array.isArray(record.nextActions) && record.nextActions.length > 5) {
        record.nextActions = record.nextActions.slice(0, 5);
        notes.push({ field: "nextActions", action: "truncated to the five-item schema maximum while preserving model order" });
      }
      if (source.decisionRationale === undefined || source.decisionRationale === null) {
        const deliberation = source.deliberation && typeof source.deliberation === "object" ? source.deliberation as Record<string, unknown> : undefined;
        const summary = typeof deliberation?.consensusSummary === "string" && deliberation.consensusSummary.trim().length > 0
          ? deliberation.consensusSummary.trim()
          : typeof source.finalAnswer === "string" ? source.finalAnswer.trim() : "";
        const candidates = [
          ...(Array.isArray(record.supportingClaims) ? record.supportingClaims.map((claim) => claim && typeof claim === "object" ? (claim as Record<string, unknown>).statement : undefined) : []),
          ...(Array.isArray(record.nextActions) ? record.nextActions : []),
          ...(Array.isArray(record.uncertainties) ? record.uncertainties : []),
          ...(Array.isArray(record.disagreements) ? record.disagreements : [])
        ];
        const keyFactors = [...new Set(candidates.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim()))].slice(0, 4);
        if (keyFactors.length < 2 && typeof source.confidenceBand === "string") keyFactors.push("Confidence band: " + source.confidenceBand);
        if (summary.length > 0 && keyFactors.length >= 2) {
          record.decisionRationale = { summary, keyFactors };
          notes.push({ field: "decisionRationale", action: "derived from existing model-supplied synthesis fields because the model omitted the required structured rationale" });
        }
      }
      return { record, notes, issues: [] };
    },
    repair,
    onTrace: context.onTrace,
    contextLines: [
      context.sourcePrompt ?? "",
      context.question ? "Question: " + context.question : "",
      "The resolutionTrace is host-computed and authoritative. Do not regenerate or alter it.",
      "Build supportingClaims only from accepted or monitor trace entries; copy sourceAgents, supportCount, challengeCount, and confidence from that trace.",
      "Reflect every challenge and every unchecked evidence status in disagreements and uncertainties; use provisional language rather than presenting unchecked claims as verified."
    ].filter(Boolean),
    refusal,
    describeFailure: (_phase, issues) => issues.map((issue) => issue.path + ": " + issue.message).join("; ")
  });
}
