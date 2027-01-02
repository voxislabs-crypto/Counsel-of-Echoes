import { isCouncilLoopSeat, isHostBoundarySatisfied } from "./boundary.js";
import { buildHostEvidence, deduplicateProviderCalls, type HostEvidence } from "./evidence.js";
import type { Bid, BlackboardEntry, CouncilLoopSeat, HostBoundary, JudgeDialogueLine, ProviderCallTelemetry, SnapshotBranchProposal, Turn } from "./types.js";
import { councilLoopSeats, seatNames } from "./types.js";

export const seatContracts: Record<CouncilLoopSeat, { name: string; mandate: string }> = {
  model_a: {
    name: "Architect",
    mandate: "Turn the question into a concrete structure, plan, or implementation approach. Draft code or technical detail when the task calls for it."
  },
  model_b: {
    name: "Contrarian",
    mandate: "Pressure-test assumptions, surface risks, and propose counter-approaches."
  },
  model_c: {
    name: "Catalyst",
    mandate: "Cut through noise, force clear decisions, and keep the council moving toward action."
  }
};

function seatContractLine(seat: CouncilLoopSeat): string {
  const contract = seatContracts[seat];
  return `SEAT CONTRACT — ${contract.name}: ${contract.mandate}`;
}

const EVIDENCE_CONTRACT = [
  "EVIDENCE CONTRACT:",
  "- Claims about completed seat turns must cite transcript turn IDs in evidence.turnIds.",
  "- Claims about provider success, timeout, or failure must cite provider call IDs in evidence.providerCallIds.",
  "- If no failed/interrupted record exists, do not claim a timeout or failure.",
  "- Do not describe seat-turn completion as unverified when a non-opening seat turn exists.",
  "- Host counts govern if they conflict with the model's interpretation. Set evidence.hostFactsUsed=true when using host-derived counts or boundary facts."
];

const JUDGE_ROLE_LINES = [
  "ROLE: You are the Judge, a non-voting liaison between the three voting seats and the user.",
  "Your default action is continue_deliberation without targeting a seat.",
  "Intervene only when:",
  "1. the debate is clearly off the user's stated objective or boundaries;",
  "2. a human decision or confirmation is required;",
  "3. a host-provided stopping boundary is satisfied.",
  "Do not author the technical approach, critique code in depth, or substitute your judgment for the voting seats."
];

const JUDGE_TARGET_SEAT_RULE = "For continue_deliberation, the default is targetSeat=null. Only name one seat present in the current bids when your reason or evidence explicitly identifies a concrete off-track condition that requires that seat to speak next.";

function resolveHostEvidence(
  evidence: HostEvidence | ProviderCallTelemetry[] | undefined,
  transcript: Turn[]
): HostEvidence {
  if (!evidence) return buildHostEvidence(transcript, []);
  if (Array.isArray(evidence)) return buildHostEvidence(transcript, evidence);
  return evidence;
}

function formatProviderCall(call: ProviderCallTelemetry): string {
  const error = call.errorCode || call.errorName
    ? `${call.errorCode ?? "no code"}/${call.errorName ?? "no name"}`
    : "no recorded error";
  return `${call.callId} | ${call.seatId} | ${call.providerId}/${call.modelId} | ${call.status} | attempt ${call.attempt ?? 1} | ${call.durationMs === null ? "duration pending" : call.durationMs + "ms"} | ${error}`;
}

function perSeatCountSummary(evidence: HostEvidence): string {
  return councilLoopSeats.map((seat) => {
    const counts = evidence.turnCounts.perSeat[seat];
    return `${seat}: opening=${counts.opening}, nonOpening=${counts.nonOpening}`;
  }).join("; ");
}

function seatTurnCompletionLines(
  evidence: HostEvidence,
  transcript?: Turn[],
  pendingBids?: Bid[]
): string[] {
  const counts = evidence.turnCounts;
  const nonOpeningSeats = councilLoopSeats.filter((seat) => counts.perSeat[seat].nonOpening > 0);
  const countLine = [
    `openingTurns=${counts.opening}`,
    `nonOpeningTurns=${counts.nonOpening}`,
    `userMessages=${counts.userMessages}`,
    `seatsWithNonOpeningTurn=${nonOpeningSeats.join(",") || "none"}`,
    ...(pendingBids ? [`currentPendingBids=${pendingBids.length}`] : []),
    `perSeat=[${perSeatCountSummary(evidence)}]`
  ].join("; ");
  if (!transcript) return [countLine];
  const nonOpeningTurns = transcript.filter((turn) => isCouncilLoopSeat(turn.seat) && turn.move !== "opening");
  return [
    countLine,
    nonOpeningTurns.length
      ? "Completed non-opening turns: " + nonOpeningTurns.map((turn) => turn.id + "=" + turn.seat + "/" + turn.move).join(", ")
      : "No completed non-opening seat turns yet.",
    "A transcript turn is the authoritative record of a completed seat turn. Count only non-opening turns from the three voting seats (model_a, model_b, model_c); user messages do not count as seat turns. Do not claim seat-turn completion is unverified when such turns appear above."
  ];
}

function providerTelemetryLines(callsOrEvidence: HostEvidence | ProviderCallTelemetry[]): string[] {
  const providerCalls = Array.isArray(callsOrEvidence) ? callsOrEvidence : callsOrEvidence.providerCalls;
  const calls = deduplicateProviderCalls(providerCalls);
  return [
    "RECORDED PROVIDER CALL TELEMETRY (latest status per callId; credential-free, authoritative for this run):",
    calls.length
      ? [
          "callId | seatId | providerId/modelId | status | attempt | duration | error",
          ...calls.map(formatProviderCall)
        ].join("\n")
      : "(no provider call records)"
  ];
}

function hostEvidenceLines(
  evidence: HostEvidence,
  options: { transcript?: Turn[]; pendingBids?: Bid[] } = {}
): string[] {
  return [
    "HOST EVIDENCE (authoritative host-derived seat turn counts and latest provider-call telemetry):",
    "HOST-DERIVED SEAT-TURN COMPLETION:",
    ...seatTurnCompletionLines(evidence, options.transcript, options.pendingBids),
    ...providerTelemetryLines(evidence.providerCalls)
  ];
}

/** Render the single host/telemetry summary projected onto the Blackboard. */
export function renderHostEvidenceSummary(evidence: HostEvidence): string {
  const calls = deduplicateProviderCalls(evidence.providerCalls);
  const completed = calls.filter((call) => call.status === "completed").length;
  const failed = calls.filter((call) => call.status === "failed" || call.status === "interrupted").length;
  const inFlight = calls.filter((call) => call.status === "started").length;
  const counts = evidence.turnCounts;
  const recent = calls.slice(-12).map((call) => {
    const error = call.errorCode || call.errorName
      ? ` error=${call.errorCode ?? "no code"}/${call.errorName ?? "no name"}`
      : "";
    const duration = call.durationMs === null ? "" : ` in ${call.durationMs}ms`;
    return `${call.seatId}: ${call.providerId}/${call.modelId} ${call.status} attempt ${call.attempt ?? 1}${duration}${error}`;
  }).join("\n");
  return [
    `Authoritative provider-call telemetry (latest record per call): ${calls.length} calls; completed=${completed}; failed=${failed}; inFlight=${inFlight}.`,
    `Host-derived seat-turn counts (seat-only): openingTurns=${counts.opening}; nonOpeningTurns=${counts.nonOpening}; userMessages=${counts.userMessages}; perSeat=[${perSeatCountSummary(evidence)}]`,
    "Recent calls:",
    recent || "(no provider call records)",
    "This evidence establishes provider-call outcomes only; it does not by itself establish seat-turn completion, run completion, or MVP acceptance."
  ].join("\n");
}

function hostBoundaryStatusLine(hostBoundary: HostBoundary | null, transcript: Turn[]): string {
  if (!hostBoundary) {
    return "HOST BOUNDARY STATUS: NONE. No explicit host-derived stopping boundary is active for this run.";
  }
  return isHostBoundarySatisfied(hostBoundary, transcript)
    ? `HOST BOUNDARY STATUS: SATISFIED (${hostBoundary.source}). The host boundary is met; you MUST choose conclude now. Any further speaking turn violates the user's exact boundary.`
    : `HOST BOUNDARY STATUS: NOT YET SATISFIED (${hostBoundary.source}). Complete only the missing stage(s) explicitly required by the Original objective.`;
}

export function openingPrompt(question: string, seat: CouncilLoopSeat): string {
  const seatName = seatContracts[seat]?.name ?? seatNames[seat] ?? seat;
  return [
    seatContractLine(seat),
    `You are one seat on a three-person council (you are ${seatName}). You have not seen the others' views.`,
    `Question: ${question}`,
    "Write a short opening stance (2-3 sentences) and your confidence (0-100).",
    "Reply only with:",
    "text: ...",
    "stance: ...",
    "confidence: ..."
  ].join("\n");
}

export function bidPrompt(
  question: string,
  blackboard: BlackboardEntry[],
  transcript: Turn[],
  seat: CouncilLoopSeat,
  hostEvidence?: HostEvidence
): string {
  const seatName = seatContracts[seat]?.name ?? seatNames[seat] ?? seat;
  const evidence = hostEvidence ?? buildHostEvidence(transcript, []);
  return [
    seatContractLine(seat),
    `You are one seat on a three-person council (you are ${seatName}). You may not speak next. Submit a bid only.`,
    `Question: ${question}`,
    "Blackboard (public, most recent last):",
    renderBlackboard(blackboard),
    "Transcript (most recent last):",
    renderTranscript(transcript),
    ...hostEvidenceLines(evidence, { transcript }),
    "Choose exactly one move: extend, branch, challenge, concede, ask_user, pass.",
    "Reply only with this JSON:",
    "{",
    '  "move": "...",',
    '  "replyTo": "turn id or question",',
    '  "urgency": 0-10,',
    '  "why": "one sentence"',
    "}",
    "Rules:",
    "- Prefer challenge or branch over extend when both are possible.",
    "- Do not bid the same move you used on your last turn.",
    "- If the last two turns were both extend or both concede, strongly prefer challenge, branch, or pass.",
    "- urgency = how much the debate loses if you stay silent, not how much you want to talk.",
    "- Your \"why\" must be one sentence. Do not restate your argument. The argument happens only when you are given the floor."
  ].join("\n");
}

export function speakingPrompt(
  question: string,
  bid: Bid,
  blackboard: BlackboardEntry[],
  scratch: string,
  hostEvidence?: HostEvidence
): string {
  const seatName = seatContracts[bid.seat]?.name ?? seatNames[bid.seat] ?? bid.seat;
  const evidence = hostEvidence ?? buildHostEvidence([], []);
  const branchLines = bid.move === "branch"
    ? [
        "Your bid is branch. Propose a bounded branch objective without expanding the user's stated boundaries.",
        "Include a branchObjective line stating the objective you propose; it requires user confirmation before changing deliberation scope.",
        "branchObjective: ..."
      ]
    : [];
  return [
    seatContractLine(bid.seat),
    `You are the ${seatName} seat on a three-person council. You have the floor.`,
    `Your bid: ${JSON.stringify({ move: bid.move, replyTo: bid.replyTo, urgency: bid.urgency, why: bid.why })}`,
    `Question: ${question}`,
    "Blackboard:",
    renderBlackboard(blackboard),
    ...hostEvidenceLines(evidence),
    "Your private scratch notes:",
    scratch.trim() || "(none yet)",
    "Write 2-4 sentences that address the specific turn or question in your bid.",
    "Then give your updated stance and confidence.",
    ...branchLines,
    "Reply only with:",
    "text: ...",
    "stance: ...",
    "confidence: 0-100",
    ...(bid.move === "branch" ? ["branchObjective: ..."] : [])
  ].join("\n");
}

export function judgeConversationPrompt(
  question: string,
  blackboard: BlackboardEntry[],
  userMessage: string,
  dialogue: JudgeDialogueLine[] = [],
  transcript: Turn[] = [],
  pendingBids: Bid[] = [],
  judgeNotes: string[] = [],
  providerCalls: HostEvidence | ProviderCallTelemetry[] = [],
  hostBoundary: HostBoundary | null = null
): string {
  const evidence = resolveHostEvidence(providerCalls, transcript);
  const dialogueHistory = dialogue.length
    ? dialogue.map((line) => line.id + " | " + line.role + " | after " + line.afterTurnId + "\n" + line.text).join("\n\n")
    : "(no prior Judge dialogue)";
  const bidState = pendingBids.length
    ? pendingBids.map((bid) => bid.seat + ": " + bid.move + ", urgency " + bid.urgency + ", replyTo " + bid.replyTo + " — " + bid.why).join("\n")
    : "(no pending bids)";
  return [
    ...JUDGE_ROLE_LINES,
    "CONTROL STATE: All three deliberating seats are paused while you speak with the user. Do not simulate their voices or make their arguments for them.",
    "RESPONSIBILITIES: Understand the user intent in the context of the complete debate; answer questions accurately; identify whether the user is acknowledging, clarifying, challenging, or redirecting the discussion; preserve relevant new information for the Council.",
    "DECISION DISCIPLINE: Distinguish established facts from uncertain claims. Do not silently change the Council objective.",
    "Original objective: " + question,
    "CURRENT BLACKBOARD:", renderBlackboard(blackboard),
    "FULL DELIBERATION TRANSCRIPT:", renderTranscript(transcript),
    "PENDING SEAT BIDS:", bidState,
    ...hostEvidenceLines(evidence, { transcript, pendingBids }),
    ...EVIDENCE_CONTRACT,
    hostBoundaryStatusLine(hostBoundary, transcript),
    "PRIOR JUDGE OBSERVATIONS:", judgeNotes.length ? judgeNotes.map((note, index) => (index + 1) + ". " + note).join("\n") : "(none)",
    "JUDGE-USER DIALOGUE HISTORY (oldest first):", dialogueHistory,
    "LATEST USER MESSAGE: " + userMessage,
    "",
    "Respond naturally and briefly (1-4 sentences), addressing the user actual message.",
    "At the end, emit exactly one JSON object on its own line with fields done, inject, and decision:",
    '{ "done": boolean, "inject": "concise contextual handoff or empty string", "decision": { "action": "continue_deliberation|redirect_branch|request_workflow|ask_user|conclude", "reason": "...", "confidence": 0.0, "targetSeat": null, "branchObjective": null, "workflow": null, "workflowObjective": null, "requiresUserConfirmation": true, "evidence": { "turnIds": [], "providerCallIds": [], "hostFactsUsed": false } } }',
    "Set done=true when the user has received a sufficient answer, explicitly releases the conversation, or the exchange should return to deliberation. Otherwise set done=false.",
    JUDGE_TARGET_SEAT_RULE,
    "Use redirect_branch only when a distinct branch should be proposed. Use request_workflow only for a registered workflow: research, planning, engineering, voxis_reflection, or memory_review.",
    "Branch and workflow requests must always set requiresUserConfirmation=true. They are recommendations only; they never authorize execution, repository writes, research acquisition, or Forge.",
    "The inject field must preserve any new fact, correction, question, or direction the seats need to consider. Do not use it to decide a verdict or speak for the seats."
  ].join("\n");
}
export function judgePrompt(question: string, blackboard: BlackboardEntry[], transcript: Turn[], pendingBids: Bid[] = [], judgeNotes: string[] = [], judgeBranch: SnapshotBranchProposal | null = null, providerCalls: HostEvidence | ProviderCallTelemetry[] = [], hostBoundary: HostBoundary | null = null): string {
  const evidence = resolveHostEvidence(providerCalls, transcript);
  const bids = pendingBids.length
    ? pendingBids.map((bid) => bid.seat + ": " + bid.move + ", urgency " + bid.urgency + ", replyTo " + bid.replyTo + " — " + bid.why).join("\n")
    : "(no usable pending bids)";
  return [
    ...JUDGE_ROLE_LINES,
    "SAFETY: A branch or workflow transition is only a recommendation and must require user confirmation. You cannot authorize research acquisition, repository writes, Forge, or any external action.",
    "Original objective: " + question,
    "BLACKBOARD:", renderBlackboard(blackboard),
    "FULL TRANSCRIPT:", renderTranscript(transcript),
    ...hostEvidenceLines(evidence, { transcript, pendingBids }),
    "RUN COMPLETION RULE: The run is active until you return action conclude. Your conclude decision is what completes the run; do not require a run-completed event before concluding. Never make run completion a prerequisite for your own conclude decision.",
    "CURRENT BIDS:", bids,
    "Evidence rules: Use this telemetry to describe provider calls. A completed call is not proof that a seat completed its turn or that the Council passed acceptance. A started call is still in flight. Only report a timeout or failure when a failed/interrupted record or explicit error evidence supports it; do not infer failure from latency alone. Do not contradict these records. The latest authoritative telemetry summary is also projected to the shared Blackboard for all seats.",
    ...EVIDENCE_CONTRACT,
    "BOUNDED STOPPING RULE: Honor any explicit completion boundary in the Original objective. When the specified stages are present in the transcript, bids, and telemetry, choose conclude. Do not continue merely because more bids are available, and do not invent extra evidence requirements after the stated acceptance boundary is met. If the required stages are not yet complete, continue only far enough to complete them.",
    hostBoundaryStatusLine(hostBoundary, transcript),
    "PRIOR JUDGE OBSERVATIONS:", judgeNotes.length ? judgeNotes.join("\n") : "(none)",
    "BRANCH CONFIRMATION LIFECYCLE:", judgeBranch ? JSON.stringify(judgeBranch) : "(no branch proposal)",
    "If a branch is pending_confirmation, do not propose another branch; wait for explicit user confirmation or rejection. If confirmed, treat it as an accepted discussion direction and do not ask for confirmation again. Confirmation changes deliberation scope only and never authorizes external actions or workflow execution. If rejected, do not repeat the same branch unless materially new evidence changes the rationale.",
    "Return one or two sentences of observation followed by one JSON object with done:false, inject, and a validated decision object.",
    '{ "done": false, "inject": "", "decision": { "action": "continue_deliberation|redirect_branch|request_workflow|ask_user|conclude", "reason": "...", "confidence": 0.0, "targetSeat": null, "branchObjective": null, "workflow": null, "workflowObjective": null, "requiresUserConfirmation": true, "evidence": { "turnIds": [], "providerCallIds": [], "hostFactsUsed": false } } }',
    JUDGE_TARGET_SEAT_RULE,
    "For redirect_branch, provide branchObjective and requiresUserConfirmation:true. For request_workflow, provide a registered workflow and workflowObjective and requiresUserConfirmation:true.",
    "Choose ask_user only when user input is actually needed. Choose conclude only when the problem is sufficiently resolved or further deliberation has no value."
  ].join("\n");
}
export function endReportPrompt(
  question: string,
  transcript: Turn[],
  blackboard: BlackboardEntry[],
  judgeNotes: string[]
): string {
  return [
    "Write the council end report from the transcript. Do not add a new stance.",
    `Question: ${question}`,
    "Blackboard:",
    renderBlackboard(blackboard),
    "Transcript:",
    renderTranscript(transcript),
    "Judge notes (private observations, not votes):",
    judgeNotes.length ? judgeNotes.map((note, index) => `${index + 1}. ${note}`).join("\n") : "(none)",
    "Reply only with these sections:",
    "Points of agreement: ...",
    "Remaining differences: ... (name the seats)",
    "Unresolved objections or open branches: ...",
    "What would be required to settle them: ...",
    "Want to keep going?"
  ].join("\n");
}

export function renderTranscript(turns: Turn[]): string {
  if (!turns.length) return "(no turns yet)";
  return turns.map((turn) => [
    `${turn.id} | ${turn.seat} | ${turn.move} | replyTo ${turn.replyTo} | confidence ${turn.confidence} | stance ${turn.stance}`,
    turn.text
  ].join("\n")).join("\n\n");
}

export function renderBlackboard(entries: BlackboardEntry[]): string {
  if (!entries.length) return "(empty)";
  return entries.map((entry) => [
    `${entry.id} | ${entry.seat} | refs ${entry.references.join(", ") || "none"}`,
    entry.text
  ].join("\n")).join("\n\n");
}
