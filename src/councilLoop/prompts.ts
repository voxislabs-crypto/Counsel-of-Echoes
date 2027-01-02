import type { Bid, BlackboardEntry, CouncilLoopSeat, JudgeDialogueLine, ProviderCallTelemetry, Turn } from "./types.js";
import { seatNames } from "./types.js";

export function openingPrompt(question: string, seat: CouncilLoopSeat): string {
  const seatName = seatNames[seat] ?? seat;
  return [
    `You are one seat on a three-person council (you are ${seatName}). You have not seen the others' views.`,
    `Question: ${question}`,
    "Write a short opening stance (2-3 sentences) and your confidence (0-100).",
    "Reply only with:",
    "text: ...",
    "stance: ...",
    "confidence: ..."
  ].join("\n");
}

export function bidPrompt(question: string, blackboard: BlackboardEntry[], transcript: Turn[]): string {
  return [
    "You are one seat on a three-person council. You may not speak next. Submit a bid only.",
    `Question: ${question}`,
    "Blackboard (public, most recent last):",
    renderBlackboard(blackboard),
    "Transcript (most recent last):",
    renderTranscript(transcript),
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

export function speakingPrompt(question: string, bid: Bid, blackboard: BlackboardEntry[], scratch: string): string {
  return [
    "You have the floor.",
    `Your bid: ${JSON.stringify({ move: bid.move, replyTo: bid.replyTo, urgency: bid.urgency, why: bid.why })}`,
    `Question: ${question}`,
    "Blackboard:",
    renderBlackboard(blackboard),
    "Your private scratch notes:",
    scratch.trim() || "(none yet)",
    "Write 2-4 sentences that address the specific turn or question in your bid.",
    "Then give your updated stance and confidence.",
    "Reply only with:",
    "text: ...",
    "stance: ...",
    "confidence: 0-100"
  ].join("\n");
}

export function judgeConversationPrompt(
  question: string,
  blackboard: BlackboardEntry[],
  userMessage: string,
  dialogue: JudgeDialogueLine[] = [],
  transcript: Turn[] = [],
  pendingBids: Bid[] = [],
  judgeNotes: string[] = []
): string {
  const dialogueHistory = dialogue.length
    ? dialogue.map((line) => line.id + " | " + line.role + " | after " + line.afterTurnId + "\n" + line.text).join("\n\n")
    : "(no prior Judge dialogue)";
  const bidState = pendingBids.length
    ? pendingBids.map((bid) => bid.seat + ": " + bid.move + ", urgency " + bid.urgency + ", replyTo " + bid.replyTo + " — " + bid.why).join("\n")
    : "(no pending bids)";
  return [
    "ROLE: You are the Judge, the Council supervisory and public-facing intelligence. You are not a fourth debating seat.",
    "CONTROL STATE: All three deliberating seats are paused while you speak with the user. Do not simulate their voices or make their arguments for them.",
    "RESPONSIBILITIES: Understand the user intent in the context of the complete debate; answer questions accurately; identify whether the user is acknowledging, clarifying, challenging, or redirecting the discussion; preserve relevant new information for the Council.",
    "DECISION DISCIPLINE: Distinguish established facts from uncertain claims. Do not silently change the Council objective.",
    "Original objective: " + question,
    "CURRENT BLACKBOARD:", renderBlackboard(blackboard),
    "FULL DELIBERATION TRANSCRIPT:", renderTranscript(transcript),
    "PENDING SEAT BIDS:", bidState,
    "PRIOR JUDGE OBSERVATIONS:", judgeNotes.length ? judgeNotes.map((note, index) => (index + 1) + ". " + note).join("\n") : "(none)",
    "JUDGE-USER DIALOGUE HISTORY (oldest first):", dialogueHistory,
    "LATEST USER MESSAGE: " + userMessage,
    "",
    "Respond naturally and briefly (1-4 sentences), addressing the user actual message.",
    "At the end, emit exactly one JSON object on its own line with fields done, inject, and decision:",
    '{ "done": boolean, "inject": "concise contextual handoff or empty string", "decision": { "action": "continue_deliberation|redirect_branch|request_workflow|ask_user|conclude", "reason": "...", "confidence": 0.0, "targetSeat": null, "branchObjective": null, "workflow": null, "workflowObjective": null, "requiresUserConfirmation": true } }',
    "Set done=true when the user has received a sufficient answer, explicitly releases the conversation, or the exchange should return to deliberation. Otherwise set done=false.",
    "Use redirect_branch only when a distinct branch should be proposed. Use request_workflow only for a registered workflow: research, planning, engineering, voxis_reflection, or memory_review.",
    "Branch and workflow requests must always set requiresUserConfirmation=true. They are recommendations only; they never authorize execution, repository writes, research acquisition, or Forge.",
    "The inject field must preserve any new fact, correction, question, or direction the seats need to consider. Do not use it to decide a verdict or speak for the seats."
  ].join("\n");
}
export function judgePrompt(question: string, blackboard: BlackboardEntry[], transcript: Turn[], pendingBids: Bid[] = [], judgeNotes: string[] = [], judgeBranch: { status: "pending_confirmation" | "confirmed" | "rejected"; objective: string; reason: string } | null = null, providerCalls: ProviderCallTelemetry[] = []): string {
  const bids = pendingBids.length
    ? pendingBids.map((bid) => bid.seat + ": " + bid.move + ", urgency " + bid.urgency + ", replyTo " + bid.replyTo + " — " + bid.why).join("\n")
    : "(no usable pending bids)";
  const openingTurns = transcript.filter((turn) => turn.move === "opening");
  const nonOpeningTurns = transcript.filter((turn) => turn.move !== "opening");
  const nonOpeningSeats = [...new Set(nonOpeningTurns.map((turn) => turn.seat))];
  const boundedAcceptance = /strictly bounded|bounded acceptance/i.test(question)
    && /one non-opening speaking turn/i.test(question)
    && /MUST conclude/i.test(question);
  return [
    "ROLE: You are the Judge, the Council supervisory intelligence. You are non-voting and do not contribute a fourth debate position.",
    "RESPONSIBILITY: Understand the full problem and the three independent perspectives. Recommend the next valid control action; do not redo the seats reasoning.",
    "ORCHESTRATION: You may recommend which currently bidding seat should speak next. You may recommend pausing for the user, proposing a new branch, requesting a registered workflow, or concluding the deliberation.",
    "SAFETY: A branch or workflow transition is only a recommendation and must require user confirmation. You cannot authorize research acquisition, repository writes, Forge, or any external action.",
    "Original objective: " + question,
    "BLACKBOARD:", renderBlackboard(blackboard),
    "FULL TRANSCRIPT:", renderTranscript(transcript),
    "HOST-DERIVED SEAT-TURN COMPLETION:",
    `openingTurns=${openingTurns.length}; nonOpeningTurns=${nonOpeningTurns.length}; seatsWithNonOpeningTurn=${nonOpeningSeats.join(",") || "none"}; currentPendingBids=${pendingBids.length}`,
    nonOpeningTurns.length ? "Completed non-opening turns: " + nonOpeningTurns.map((turn) => turn.id + "=" + turn.seat + "/" + turn.move).join(", ") : "No completed non-opening seat turns yet.",
    "A transcript turn is the authoritative record of a completed seat turn. Count every turn whose move is not opening as a completed non-opening turn; do not claim seat-turn completion is unverified when such turns appear above.",
    "RUN COMPLETION RULE: The run is active until you return action conclude. Your conclude decision is what completes the run; do not require a run-completed event before concluding. Never make run completion a prerequisite for your own conclude decision.",
    "CURRENT BIDS:", bids,
    "RECORDED PROVIDER CALL TELEMETRY (credential-free, authoritative for this run):",
    providerCalls.length ? providerCalls.map((call) => `${call.seatId} | ${call.providerId}/${call.modelId} | ${call.status} | ${call.durationMs === null ? "duration pending" : call.durationMs + "ms"} | ${call.errorCode ?? call.errorName ?? "no recorded error"}`).join("\n") : "(no provider call records)",
    "Evidence rules: Use this telemetry to describe provider calls. A completed call is not proof that a seat completed its turn or that the Council passed acceptance. A started call is still in flight. Only report a timeout or failure when a failed/interrupted record or explicit error evidence supports it; do not infer failure from latency alone. Do not contradict these records. The latest authoritative telemetry summary is also projected to the shared Blackboard for all seats.",
    "BOUNDED STOPPING RULE: Honor any explicit completion boundary in the Original objective. When the specified stages are present in the transcript, bids, and telemetry, choose conclude. Do not continue merely because more bids are available, and do not invent extra evidence requirements after the stated acceptance boundary is met. If the required stages are not yet complete, continue only far enough to complete them.",
    boundedAcceptance && nonOpeningTurns.length >= 1 && pendingBids.length > 0
      ? "HOST BOUNDARY STATUS: SATISFIED. This objective explicitly requires one non-opening speaking turn and its follow-up bid batch; both are recorded above. You MUST choose conclude now. Any further speaking turn violates the user's exact boundary."
      : "HOST BOUNDARY STATUS: NOT YET SATISFIED. Complete only the missing stage(s) explicitly required by the Original objective.",
    "PRIOR JUDGE OBSERVATIONS:", judgeNotes.length ? judgeNotes.join("\n") : "(none)",
    "BRANCH CONFIRMATION LIFECYCLE:", judgeBranch ? JSON.stringify(judgeBranch) : "(no branch proposal)",
    "If a branch is pending_confirmation, do not propose another branch; wait for explicit user confirmation or rejection. If confirmed, treat it as an accepted discussion direction and do not ask for confirmation again. Confirmation changes deliberation scope only and never authorizes external actions or workflow execution. If rejected, do not repeat the same branch unless materially new evidence changes the rationale.",
    "Return one or two sentences of observation followed by one JSON object with done:false, inject, and a validated decision object.",
    '{ "done": false, "inject": "", "decision": { "action": "continue_deliberation|redirect_branch|request_workflow|ask_user|conclude", "reason": "...", "confidence": 0.0, "targetSeat": null, "branchObjective": null, "workflow": null, "workflowObjective": null, "requiresUserConfirmation": true } }',
    "For continue_deliberation, targetSeat may name only one seat present in CURRENT BIDS; otherwise leave it null.",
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
