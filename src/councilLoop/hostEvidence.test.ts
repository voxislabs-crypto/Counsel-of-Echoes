import assert from "node:assert/strict";
import test from "node:test";
import { CouncilLoop } from "./session.js";
import type { CouncilLoopSeat, SeatSpeaker } from "./types.js";

const QUESTION = "Draft a safe implementation approach for the shared service.";
const OPENING = "text: Opening stance.\nstance: hold\nconfidence: 60";
const SPEAKING = "text: Speaking stance.\nstance: shifted\nconfidence: 70";
const REPORT = [
  "Points of agreement: The approach is bounded.",
  "Remaining differences: None.",
  "Unresolved objections or open branches: None.",
  "What would be required to settle them: None.",
  "Want to keep going?"
].join("\n");
const CONTINUE = '{"done":false,"inject":"","decision":{"action":"continue_deliberation","reason":"Continue the review.","confidence":0.8,"evidence":{"turnIds":[],"providerCallIds":[],"hostFactsUsed":true}}}';
const ASK_USER = '{"done":false,"inject":"","decision":{"action":"ask_user","reason":"The user should weigh in.","confidence":0.8,"evidence":{"turnIds":[],"providerCallIds":[],"hostFactsUsed":true}}}';
const ASIDE_CONCLUDE = '{"done":true,"inject":"","decision":{"action":"conclude","reason":"The user asked to finish.","confidence":0.8,"evidence":{"turnIds":[],"providerCallIds":[],"hostFactsUsed":true}}}';

type BidPromptRecord = { seat: CouncilLoopSeat; prompt: string };
type SpeakingPromptRecord = { seat: CouncilLoopSeat; prompt: string };

function evidenceSpeaker(judge: (prompt: string, call: number) => string): {
  speaker: SeatSpeaker;
  bidPrompts: BidPromptRecord[];
  speakingPrompts: SpeakingPromptRecord[];
  judgePrompts: string[];
} {
  const bidPrompts: BidPromptRecord[] = [];
  const speakingPrompts: SpeakingPromptRecord[] = [];
  const judgePrompts: string[] = [];
  let judgeCalls = 0;
  const speaker: SeatSpeaker = {
    async complete(seat, prompt) {
      if (prompt.includes("short opening")) return OPENING;
      if (prompt.includes("Submit a bid only.")) {
        bidPrompts.push({ seat, prompt });
        return JSON.stringify({
          move: "challenge",
          replyTo: "question",
          urgency: seat === "model_a" ? 9 : 5,
          why: "Push the discussion forward."
        });
      }
      if (prompt.includes("You have the floor.")) {
        speakingPrompts.push({ seat, prompt });
        return SPEAKING;
      }
      return REPORT;
    },
    async judge(prompt) {
      judgeCalls += 1;
      judgePrompts.push(prompt);
      return judge(prompt, judgeCalls);
    }
  };
  return { speaker, bidPrompts, speakingPrompts, judgePrompts };
}

function until(check: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    let tries = 0;
    const step = () => {
      if (check()) {
        resolve();
        return;
      }
      if (tries >= 50) {
        reject(new Error("timed out waiting for the council loop"));
        return;
      }
      tries += 1;
      setImmediate(step);
    };
    step();
  });
}

test("bid and speaking prompts carry current host turn counts and latest provider-call status", async () => {
  const { speaker, bidPrompts, speakingPrompts } = evidenceSpeaker((_prompt, call) =>
    call === 1 ? CONTINUE : ASK_USER
  );
  const loop = new CouncilLoop(speaker, "p6-seat-prompt-evidence");
  await loop.start(QUESTION);

  const initialBid = bidPrompts[0];
  assert.ok(initialBid);
  assert.match(initialBid.prompt, /HOST EVIDENCE/);
  assert.match(initialBid.prompt, /HOST-DERIVED SEAT-TURN COMPLETION:/);
  assert.match(initialBid.prompt, /openingTurns=3; nonOpeningTurns=0; userMessages=0;/);
  assert.match(initialBid.prompt, /perSeat=\[model_a: opening=1, nonOpening=0; model_b: opening=1, nonOpening=0; model_c: opening=1, nonOpening=0\]/);
  const openingCall = (loop.snapshot().providerCallTelemetry ?? []).find((call) =>
    call.seatId === "architect" && call.status === "completed"
  );
  assert.ok(openingCall);
  assert.match(initialBid.prompt, new RegExp(`${openingCall.callId} \\| architect \\| unresolved/unresolved \\| completed \\| attempt 1`));

  const speaking = speakingPrompts[0];
  assert.ok(speaking);
  assert.match(speaking.prompt, /HOST EVIDENCE/);
  assert.match(speaking.prompt, /openingTurns=3; nonOpeningTurns=0; userMessages=0;/);
  const speakingEvidenceCall = (loop.snapshot().providerCallTelemetry ?? []).find((call) =>
    call.seatId === "contrarian" && call.status === "completed"
  );
  assert.ok(speakingEvidenceCall);
  assert.match(speaking.prompt, new RegExp(`${speakingEvidenceCall.callId} \\| contrarian \\| unresolved/unresolved \\| completed \\| attempt 1`));

  assert.equal(loop.status, "paused");
  await loop.userMessage("Please include the cost constraint.");
  const latestBid = bidPrompts.at(-1);
  assert.ok(latestBid);
  assert.match(latestBid.prompt, /openingTurns=3; nonOpeningTurns=1; userMessages=1;/);
  assert.match(latestBid.prompt, /seatsWithNonOpeningTurn=model_a/);
});

test("a seat sees another seat's completed provider call in its next bid prompt", async () => {
  const { speaker, bidPrompts } = evidenceSpeaker((_prompt, call) =>
    call === 1 ? CONTINUE : ASK_USER
  );
  const loop = new CouncilLoop(speaker, "p6-seat-sees-other-call");
  await loop.start(QUESTION);
  const selection = loop.log.find((entry) => entry.kind === "selection");
  assert.ok(selection && selection.kind === "selection");
  const speakingSeat = selection.bid.seat;
  const seatId = ({ model_a: "architect", model_b: "contrarian", model_c: "catalyst" } as const)[speakingSeat];
  const completedForSpeakingSeat = (loop.snapshot().providerCallTelemetry ?? []).filter((call) =>
    call.seatId === seatId && call.status === "completed"
  );
  const speakingCall = completedForSpeakingSeat.at(-1);
  assert.ok(speakingCall);

  const postSpeakingBids = bidPrompts.slice(3);
  assert.equal(postSpeakingBids.length, 2);
  const otherSeatBid = postSpeakingBids.find((record) => record.seat !== speakingSeat);
  assert.ok(otherSeatBid);
  assert.match(otherSeatBid.prompt, new RegExp(`${speakingCall.callId} \\| ${seatId} \\| unresolved/unresolved \\| completed \\| attempt 1`));
  assert.equal(otherSeatBid.prompt.split(speakingCall.callId).length - 1, 1);
  assert.doesNotMatch(otherSeatBid.prompt, new RegExp(`${speakingCall.callId} \\| ${seatId} \\| unresolved/unresolved \\| started`));
});

test("repeated telemetry projections replace a single host summary entry", async () => {
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const { speaker } = evidenceSpeaker(() => ASK_USER);
  const loop = new CouncilLoop(speaker, "p6-summary-replacement", async (type, payload) => {
    events.push({ type, payload });
  });
  await loop.start(QUESTION);

  const summaries = (loop.snapshot().blackboard ?? []).filter((entry) =>
    entry.references.includes("provider-call-telemetry")
  );
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0]?.seat, "host");
  const judgeCall = (loop.snapshot().providerCallTelemetry ?? []).find((call) =>
    call.seatId === "judge" && call.status === "completed"
  );
  assert.ok(judgeCall);
  assert.match(summaries[0]?.text ?? "", /judge: unresolved\/unresolved completed attempt 1/);
  assert.match(summaries[0]?.text ?? "", /completed=\d+; failed=0; inFlight=0/);

  const summaryEvents = events.filter((event) => {
    if (event.type !== "council.loop.blackboard.entry.recorded") return false;
    const entry = event.payload.entry as { references?: string[] } | undefined;
    return entry?.references?.includes("provider-call-telemetry") ?? false;
  });
  assert.ok(summaryEvents.length >= 2);
  const summaryIds = new Set(summaryEvents.map((event) =>
    (event.payload.entry as { id?: string } | undefined)?.id
  ));
  assert.equal(summaryIds.size, 1);
  assert.equal((loop.snapshot().blackboard ?? []).some((entry) =>
    entry.seat === "judge" && entry.text.includes("Authoritative provider-call telemetry")
  ), false);
});

test("Judge observation and aside paths receive the same deduplicated host evidence and aside telemetry reaches the summary", async () => {
  const { speaker, judgePrompts } = evidenceSpeaker((prompt) =>
    prompt.includes("LATEST USER MESSAGE:") ? ASIDE_CONCLUDE : ASK_USER
  );
  const loop = new CouncilLoop(speaker, "p6-judge-aside-evidence");
  await loop.start(QUESTION);
  assert.equal(loop.status, "paused");
  await loop.receiveUser("What did the Architect mean?");
  await until(() => loop.status === "stopped");

  const observationPrompt = judgePrompts.find((prompt) => prompt.includes("CURRENT BIDS:"));
  const asidePrompt = judgePrompts.find((prompt) => prompt.includes("LATEST USER MESSAGE:"));
  assert.ok(observationPrompt);
  assert.ok(asidePrompt);
  const completedSeatCall = (loop.snapshot().providerCallTelemetry ?? []).find((call) =>
    call.seatId === "architect" && call.status === "completed"
  );
  assert.ok(completedSeatCall);
  for (const prompt of [observationPrompt, asidePrompt]) {
    assert.match(prompt, /HOST EVIDENCE/);
    assert.match(prompt, /HOST-DERIVED SEAT-TURN COMPLETION:/);
    assert.match(prompt, /RECORDED PROVIDER CALL TELEMETRY/);
    assert.match(prompt, /openingTurns=3; nonOpeningTurns=0; userMessages=0;/);
    assert.match(prompt, /perSeat=\[model_a: opening=1, nonOpening=0; model_b: opening=1, nonOpening=0; model_c: opening=1, nonOpening=0\]/);
    assert.match(prompt, new RegExp(`${completedSeatCall.callId} \\| architect \\| unresolved/unresolved \\| completed \\| attempt 1`));
    assert.equal(prompt.split(completedSeatCall.callId).length - 1, 1);
  }

  const asideCall = /([0-9a-f-]{36}) \| judge \| unresolved\/unresolved \| started \| attempt 1/.exec(asidePrompt);
  assert.ok(asideCall);
  const asideCallId = asideCall[1]!;
  assert.deepEqual(
    (loop.snapshot().providerCallTelemetry ?? [])
      .filter((call) => call.callId === asideCallId)
      .map((call) => call.status),
    ["started", "completed"]
  );
  const summary = (loop.snapshot().blackboard ?? []).find((entry) =>
    entry.references.includes("provider-call-telemetry")
  );
  assert.ok(summary);
  assert.equal(summary.seat, "host");
  assert.equal(summary.text.match(/judge: unresolved\/unresolved completed attempt 1/g)?.length, 2);
});
