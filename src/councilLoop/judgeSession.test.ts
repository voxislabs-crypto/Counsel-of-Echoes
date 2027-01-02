import assert from "node:assert/strict";
import test from "node:test";
import { CouncilLoopHost } from "./host.js";
import { CouncilLoop } from "./session.js";
import type { SeatSpeaker } from "./types.js";

const QUESTION = "Should the cost be written down before the plan?";

test("the initial Judge observation receives real bids and recorded provider telemetry", async () => {
  const judgePrompts: string[] = [];
  const events: string[] = [];
  let judgeCalls = 0;
  const loop = new CouncilLoop({
    async complete(seat, prompt) {
      if (prompt.includes("short opening")) return "text: Opening from " + seat + ".\nstance: hold\nconfidence: 60";
      if (prompt.includes("Submit a bid only.")) return JSON.stringify({ move: seat === "model_b" ? "concede" : "extend", replyTo: "question", urgency: 5, why: "Continue the evidence review." });
      if (prompt.includes("You have the floor.")) return "text: The evidence review is complete.\nstance: hold\nconfidence: 75";
      return "Points of agreement: The evidence is bounded.\nRemaining differences: None.\nUnresolved objections or open branches: None.\nWhat would be required to settle them: None.\nWant to keep going?";
    },
    async judge(prompt) {
      judgePrompts.push(prompt);
      judgeCalls += 1;
      if (judgeCalls === 1) return '{"done":false,"inject":"","decision":{"action":"continue_deliberation","reason":"All initial bids are available; continue with Architect.","confidence":0.9,"targetSeat":"model_a","branchObjective":null,"workflow":null,"workflowObjective":null,"requiresUserConfirmation":true,"evidence":{"turnIds":[],"providerCallIds":[],"hostFactsUsed":true}}}';
      return '{"done":false,"inject":"","decision":{"action":"conclude","reason":"The bounded test deliberation is complete.","confidence":0.9,"targetSeat":null,"branchObjective":null,"workflow":null,"workflowObjective":null,"requiresUserConfirmation":false,"evidence":{"turnIds":[],"providerCallIds":[],"hostFactsUsed":true}}}';
    }
  }, "initial-bids-and-telemetry", async (type) => { events.push(type); });

  await loop.start(QUESTION);
  const initialJudgePrompt = judgePrompts[0] ?? "";
  assert.match(initialJudgePrompt, /CURRENT BIDS:\nmodel_a: extend/);
  assert.match(initialJudgePrompt, /model_b: concede/);
  assert.match(initialJudgePrompt, /model_c: extend/);
  assert.match(initialJudgePrompt, /RECORDED PROVIDER CALL TELEMETRY/);
  assert.match(initialJudgePrompt, /BOUNDED STOPPING RULE/);
  const telemetrySummaries = loop.blackboard.filter((entry) => entry.references.includes("provider-call-telemetry"));
  assert.equal(telemetrySummaries.length, 1);
  assert.equal(telemetrySummaries[0]?.seat, "host");
  assert.match(telemetrySummaries[0]?.text ?? "", /Authoritative provider-call telemetry \(latest record per call\): \d+ calls; completed=\d+; failed=0; inFlight=0\./);
  assert.match(telemetrySummaries[0]?.text ?? "", /openingTurns=3/);
  assert.match(initialJudgePrompt, /architect \| unresolved\/unresolved \| completed/);
  assert.match(initialJudgePrompt, /contrarian \| unresolved\/unresolved \| completed/);
  assert.match(initialJudgePrompt, /catalyst \| unresolved\/unresolved \| completed/);
  assert.ok(events.indexOf("collaboration.council.orchestration.bids.recorded") < events.indexOf("council.loop.judge.decision"));
});

test("a casual aside talks to the Judge, then a seat can challenge the injected note", async () => {
  const bidPrompts: string[] = [];
  const judgePrompts: string[] = [];
  let seatCalls = 0;
  let seashellBids = 0;
  const loop = new CouncilLoop(speaker(bidPrompts, judgePrompts, () => {
    seatCalls += 1;
  }, (prompt) => {
    if (!prompt.includes("LATEST USER MESSAGE:")) return "The cost is named. The deadline is glossed over.";
    return [
      "The film never shows a method. That blank is the joke.",
      '{"done": true, "inject": "The seashells were left unexplained on purpose."}'
    ].join("\n");
  }, (prompt) => {
    if (!prompt.includes("seashells")) return null;
    seashellBids += 1;
    if (seashellBids <= 3) {
      return JSON.stringify({ move: "challenge", replyTo: "question", urgency: 9, why: "The new note changes the reading." });
    }
    return null;
  }));

  await loop.start(QUESTION);
  assert.equal(loop.status, "paused");
  const callsAtPause = seatCalls;
  loop.receiveUser("Really? I didn't know that.");
  const snapshot = loop.snapshot();
  assert.equal(snapshot.judgeMode, "conversing");
  assert.equal(snapshot.dialogue?.at(-1)?.role, "user");
  assert.equal(snapshot.transcript.some((turn) => turn.seat === "user" && turn.text.includes("didn't know")), false);
  assert.equal(snapshot.theatrics?.seats.model_a?.id, "paused");
  assert.equal(snapshot.theatrics?.seats.model_b?.label, "Paused.");
  assert.equal(snapshot.theatrics?.seats.judge?.label, "Talking with you.");
  assert.equal(seatCalls, callsAtPause);

  await until(() => loop.judgeMode === "observing" && bidPrompts.some((prompt) => prompt.includes("seashells")));
  assert.equal(loop.judgeMode, "observing");
  assert.equal(loop.snapshot().blackboard?.some((entry) => entry.seat === "judge" && entry.text.includes("unexplained on purpose")), true);
  assert.equal(loop.snapshot().dialogue?.some((line) => line.role === "judge" && line.text.includes("never shows a method")), true);
  assert.equal(loop.transcript.some((turn) => String(turn.seat) === "judge"), false);
  await until(() => loop.transcript.some((turn) => turn.move === "challenge"));
  assert.equal(loop.transcript.some((turn) => turn.move === "challenge"), true);
  await until(() => loop.status === "paused");
  assert.equal(judgePrompts.some((prompt) => prompt.includes("LATEST USER MESSAGE:")), true);
});

test("a Judge branch proposal persists its confirmation lifecycle and changes the deliberation objective only after explicit approval", async () => {
  const bidPrompts: string[] = [];
  let judgeCalls = 0;
  const loop = new CouncilLoop(speaker(bidPrompts, [], () => undefined, (prompt) => {
    if (!prompt.includes("LATEST USER MESSAGE:")) return "Observing.";
    judgeCalls += 1;
    if (judgeCalls === 1) return [
      "A separate cost branch would clarify the decision.",
      '{"done":true,"inject":"Consider the cost separately.","decision":{"action":"redirect_branch","reason":"The cost question needs isolation.","confidence":0.9,"branchObjective":"Evaluate the cost independently","requiresUserConfirmation":true}}'
    ].join("\n");
    return "The branch is now confirmed.";
  }));
  await loop.start(QUESTION);
  loop.receiveUser("Can you clarify the cost issue?");
  await until(() => loop.judgeBranch?.status === "pending_confirmation");
  assert.equal(loop.snapshot().judgeBranch?.objective, "Evaluate the cost independently");
  assert.ok(bidPrompts.every((prompt) => prompt.includes(QUESTION)));
  loop.receiveUser("yes");
  await until(() => loop.judgeBranch?.status === "confirmed" && bidPrompts.some((prompt) => prompt.includes("Evaluate the cost independently")));
  assert.ok(bidPrompts.some((prompt) => prompt.includes("Evaluate the cost independently")));
  assert.equal(loop.snapshot().judgeBranch?.status, "confirmed");
});

test("a Judge failure is terminal and does not silently release the seats", async () => {
  let judgeCalls = 0;
  const loop = new CouncilLoop(speaker([], [], () => undefined, () => {
    judgeCalls += 1;
    if (judgeCalls <= 2) return "Observing.";
    throw new Error("Judge timed out.");
  }));
  await loop.start(QUESTION);
  loop.receiveUser("Can you expand on that?");
  await until(() => loop.status === "error");
  assert.equal(loop.judgeMode, "observing");
  assert.ok(loop.snapshot().blackboard?.some((entry) => entry.seat === "host" && entry.text.includes("Authoritative provider-call telemetry")));
  assert.equal(loop.snapshot().blackboard?.some((entry) => entry.seat === "host" && entry.text.includes("failed=1")), true);
  assert.equal(loop.snapshot().blackboard?.some((entry) => entry.seat === "judge" && entry.text.includes("Authoritative provider-call telemetry")), false);
  assert.match(loop.error ?? "", /Mandatory Judge supervisory conversation failed/);
  assert.equal(loop.snapshot().providerCallTelemetry?.some((call) => call.seatId === "judge" && call.status === "failed"), true);
});

test("the third exchange releases the seats even without a done flag", async () => {
  const conversation: string[] = [];
  const loop = new CouncilLoop(speaker([], [], () => undefined, (prompt) => {
    if (!prompt.includes("LATEST USER MESSAGE:")) return "Observing.";
    conversation.push(prompt);
    return "Here is a shorter version of that point.";
  }));
  await loop.start(QUESTION);
  loop.receiveUser("Really? I didn't know that.");
  await until(() => conversation.length === 1 && loop.judgeMode === "conversing");
  loop.receiveUser("Can you expand on that?");
  await until(() => conversation.length === 2 && loop.judgeMode === "conversing");
  loop.receiveUser("Wait, what do you mean by X?");
  await until(() => loop.judgeMode === "observing");
  assert.equal(conversation.length, 3);
  assert.equal(loop.snapshot().blackboard?.some((entry) => entry.seat === "judge"), true);
  await until(() => loop.status === "paused");
});

test("an explicit seat instruction skips the Judge conversation", async () => {
  const judgePrompts: string[] = [];
  const loop = new CouncilLoop(speaker([], judgePrompts, () => undefined, (prompt) => {
    if (prompt.includes("LATEST USER MESSAGE:")) return "This should not be said.";
    return "Observing.";
  }));
  await loop.start(QUESTION);
  loop.receiveUser("tell the Contrarian to challenge that");
  assert.equal(loop.snapshot().judgeMode, "observing");
  assert.equal(loop.snapshot().transcript.at(-1)?.seat, "user");
  assert.match(loop.snapshot().transcript.at(-1)?.text ?? "", /Contrarian/);
  await until(() => loop.status === "paused");
  assert.equal(judgePrompts.some((prompt) => prompt.includes("LATEST USER MESSAGE:")), false);
});

test("got it ends the aside without another Judge call", async () => {
  const conversation: string[] = [];
  const loop = new CouncilLoop(speaker([], [], () => undefined, (prompt) => {
    if (!prompt.includes("LATEST USER MESSAGE:")) return "Observing.";
    conversation.push(prompt);
    return "The short version is that the cost was never priced.";
  }));
  await loop.start(QUESTION);
  loop.receiveUser("Really? I didn't know that.");
  await until(() => conversation.length === 1 && loop.judgeMode === "conversing");
  loop.receiveUser("got it");
  await until(() => loop.judgeMode === "observing");
  assert.equal(conversation.length, 1);
  assert.equal(loop.snapshot().blackboard?.some((entry) => entry.seat === "judge"), true);
  await until(() => loop.status === "paused");
});

test("host enforces a stop-after seat-turn boundary even when the Judge returns continue_deliberation", async () => {
  const events: string[] = [];
  const { speaker: boundarySpeaker } = makeBoundarySpeaker(() => CONTINUE_DECISION);
  const loop = new CouncilLoop(boundarySpeaker, "boundary-stop-after", async (type) => { events.push(type); });
  await loop.start("Please stop after 1 non-opening seat turn.");
  assert.equal(loop.status, "stopped");
  assert.match(loop.stopReasonText ?? "", /Host stopping boundary satisfied/);
  assert.equal(nonOpeningSeatTurns(loop).length, 1);
  assert.equal(loop.snapshot().hostBoundary?.maxNonOpeningSeatTurns, 1);
  assert.equal(events.includes("council.loop.boundary.enforced"), true);
});

test("a user aside is not counted as a non-opening seat turn", async () => {
  const events: string[] = [];
  const { speaker: boundarySpeaker, judgePrompts } = makeBoundarySpeaker((_prompt, call) =>
    call === 1 ? ASK_USER_DECISION : CONTINUE_DECISION
  );
  const loop = new CouncilLoop(boundarySpeaker, "boundary-user-turn", async (type) => { events.push(type); });
  await loop.start(QUESTION);
  assert.equal(loop.status, "paused");
  await loop.receiveUser("What did the Architect mean? Also stop after 1 non-opening seat turn.");
  await until(() => loop.status === "stopped");
  assert.equal(loop.transcript.some((turn) => turn.seat === "user"), false);
  assert.equal(nonOpeningSeatTurns(loop).length, 1);
  const promptAfterUserTurn = judgePrompts.find((prompt) => prompt.includes("LATEST USER MESSAGE:") && prompt.includes("stop after 1 non-opening seat turn"));
  assert.ok(promptAfterUserTurn);
  assert.match(promptAfterUserTurn, /nonOpeningTurns=0/);
  assert.doesNotMatch(promptAfterUserTurn, /HOST BOUNDARY STATUS: SATISFIED/);
  assert.equal(events.includes("council.loop.boundary.enforced"), true);
});

test("conclude now as a live user message forces the run to finish even when the Judge returns continue_deliberation", async () => {
  const events: string[] = [];
  const { speaker: boundarySpeaker } = makeBoundarySpeaker((_prompt, call) =>
    call === 1 ? ASK_USER_DECISION : CONTINUE_DECISION
  );
  const loop = new CouncilLoop(boundarySpeaker, "boundary-conclude-now", async (type) => { events.push(type); });
  await loop.start(QUESTION);
  assert.equal(loop.status, "paused");
  await loop.receiveUser("conclude now");
  await until(() => loop.status === "stopped");
  assert.match(loop.stopReasonText ?? "", /Host stopping boundary satisfied/);
  assert.equal(loop.snapshot().hostBoundary?.concludeNow, true);
  assert.equal(nonOpeningSeatTurns(loop).length, 0);
  assert.equal(events.includes("council.loop.boundary.enforced"), true);
});

test("a Judge conclude decision from a user aside ends the run instead of resuming debate", async () => {
  const events: string[] = [];
  const conclude = '{"done":true,"inject":"","decision":{"action":"conclude","reason":"The user asked to finish.","confidence":0.9}}';
  const { speaker: boundarySpeaker } = makeBoundarySpeaker((_prompt, call) =>
    call === 1 ? ASK_USER_DECISION : conclude
  );
  const loop = new CouncilLoop(boundarySpeaker, "aside-judge-conclude", async (type) => { events.push(type); });
  await loop.start(QUESTION);
  assert.equal(loop.status, "paused");
  await loop.receiveUser("Can you finish this up?");
  await until(() => loop.status === "stopped");
  assert.equal(loop.stopReasonText, "The user asked to finish.");
  assert.equal(nonOpeningSeatTurns(loop).length, 0);
  assert.equal(events.includes("council.loop.boundary.enforced"), false);
});

test("Judge decisions citing missing evidence are rejected before the host acts on them", async () => {
  const events: string[] = [];
  const invalid = '{"done":false,"inject":"","decision":{"action":"ask_user","reason":"The Architect provider timed out.","confidence":0.9,"evidence":{"turnIds":["t999"],"providerCallIds":["missing-call"],"hostFactsUsed":false}}}';
  const validAsk = '{"done":false,"inject":"","decision":{"action":"ask_user","reason":"The user should weigh in.","confidence":0.9,"evidence":{"turnIds":[],"providerCallIds":[],"hostFactsUsed":false}}}';
  const { speaker: boundarySpeaker, judgePrompts } = makeBoundarySpeaker((_prompt, call) =>
    call === 1 ? invalid : validAsk
  );
  const loop = new CouncilLoop(boundarySpeaker, "invalid-judge-evidence", async (type) => { events.push(type); });
  await loop.start(QUESTION);
  assert.equal(judgePrompts.length, 2);
  assert.equal(loop.status, "paused");
  assert.equal(loop.judgeDecision?.action, "ask_user");
  assert.match(loop.pauseReason ?? "", /The user should weigh in/);
  assert.equal(events.includes("council.loop.judge.decision"), true);
});

test("the user-aside path receives seat counts and telemetry and records its own call", async () => {
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const judgePrompts: string[] = [];
  let judgeCalls = 0;
  const asideReply = [
    "The Architect meant the plan needs a cost estimate.",
    '{"done":true,"inject":"","decision":{"action":"continue_deliberation","reason":"Answered the user.","confidence":0.8,"evidence":{"turnIds":[],"providerCallIds":[],"hostFactsUsed":true}}}'
  ].join("\n");
  const loop = new CouncilLoop({
    async complete(_seat, prompt) {
      if (prompt.includes("short opening")) return "text: Opening position.\nstance: hold\nconfidence: 60";
      if (prompt.includes("Submit a bid only.")) {
        return JSON.stringify({ move: "challenge", replyTo: "question", urgency: 7, why: "Push the discussion forward." });
      }
      if (prompt.includes("You have the floor.")) return "text: A speaking turn.\nstance: shifted\nconfidence: 70";
      return [
        "Points of agreement: none.",
        "Remaining differences: none.",
        "Unresolved objections or open branches: none.",
        "What would be required to settle them: none.",
        "Want to keep going?"
      ].join("\n");
    },
    async judge(prompt) {
      judgePrompts.push(prompt);
      judgeCalls += 1;
      if (prompt.includes("LATEST USER MESSAGE:")) return asideReply;
      return judgeCalls === 1 ? ASK_USER_DECISION : CONTINUE_DECISION;
    }
  }, "aside-evidence", async (type, payload) => { events.push({ type, payload }); });
  await loop.start(QUESTION);
  assert.equal(loop.status, "paused");
  await loop.receiveUser("What did the Architect mean? Also stop after 1 non-opening seat turn.");
  await until(() => loop.status === "stopped");
  const asidePrompt = judgePrompts.find((prompt) => prompt.includes("LATEST USER MESSAGE:"));
  assert.ok(asidePrompt);
  assert.match(asidePrompt, /HOST-DERIVED SEAT-TURN COMPLETION:/);
  assert.match(asidePrompt, /openingTurns=3; nonOpeningTurns=0/);
  assert.match(asidePrompt, /RECORDED PROVIDER CALL TELEMETRY/);
  assert.match(asidePrompt, /EVIDENCE CONTRACT:/);
  assert.match(asidePrompt, /attempt 1/);
  const asideCall = /([0-9a-f-]{36}) \| judge \| unresolved\/unresolved \| started \| attempt 1/.exec(asidePrompt);
  assert.ok(asideCall);
  const asideCallId = asideCall[1]!;
  const telemetry = loop.snapshot().providerCallTelemetry ?? [];
  assert.deepEqual(
    telemetry.filter((call) => call.callId === asideCallId).map((call) => call.status),
    ["started", "completed"]
  );
  const recordedAsideEvents = events.filter((event) =>
    event.type === "collaboration.council.provider.call.recorded" && event.payload.callId === asideCallId
  );
  assert.deepEqual(recordedAsideEvents.map((event) => event.payload.status), ["started", "completed"]);
  const completedSeatCall = telemetry.find((call) => call.seatId === "architect" && call.status === "completed");
  assert.ok(completedSeatCall);
  assert.equal(asidePrompt.split(completedSeatCall.callId).length - 1, 1);
});

test("silence releases the seats after the cap", async () => {
  const loop = new CouncilLoop(speaker([], [], () => undefined, (prompt) => {
    if (prompt.includes("LATEST USER MESSAGE:")) return "One more sentence, then the seats can pick it up.";
    return "Observing.";
  }));
  loop.silenceMs = 30;
  await loop.start(QUESTION);
  loop.receiveUser("Wait, what do you mean by X?");
  await until(() => loop.judgeMode === "conversing");
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(loop.judgeMode, "observing");
  assert.equal(loop.snapshot().blackboard?.some((entry) => entry.seat === "judge"), true);
  await until(() => loop.status === "paused");
});

test("stop ends the loop without asking for an end report", async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const host = new CouncilLoopHost(() => ({
    async complete(_seat, prompt) {
      if (prompt.includes("short opening")) await gate;
      return "text: Hold.\nstance: hold\nconfidence: 40";
    }
  }));
  host.start(QUESTION);
  assert.equal(host.snapshot().status, "running");
  const stopped = host.stop();
  assert.equal(stopped.status, "stopped");
  assert.match(stopped.stopReason ?? "", /Stopped by you/);
  assert.equal(stopped.report, undefined);
  release();
  await until(() => host.snapshot().status === "stopped" && host.snapshot().activeSeat === null);
  assert.equal(host.snapshot().report, undefined);
});

const CONTINUE_DECISION = '{"done":false,"inject":"","decision":{"action":"continue_deliberation","reason":"There is still more to discuss.","confidence":0.9,"evidence":{"turnIds":[],"providerCallIds":[],"hostFactsUsed":true}}}';
const ASK_USER_DECISION = '{"done":false,"inject":"","decision":{"action":"ask_user","reason":"The user should weigh in.","confidence":0.9,"evidence":{"turnIds":[],"providerCallIds":[],"hostFactsUsed":true}}}';

function nonOpeningSeatTurns(loop: CouncilLoop) {
  return loop.transcript.filter((turn) =>
    (turn.seat === "model_a" || turn.seat === "model_b" || turn.seat === "model_c")
    && turn.move !== "opening"
  );
}

function makeBoundarySpeaker(judge: (prompt: string, call: number) => string): {
  speaker: SeatSpeaker;
  judgePrompts: string[];
} {
  const judgePrompts: string[] = [];
  const speaker: SeatSpeaker = {
    async complete(_seat, prompt) {
      if (prompt.includes("short opening")) return "text: Opening position.\nstance: hold\nconfidence: 60";
      if (prompt.includes("Submit a bid only.")) {
        return JSON.stringify({ move: "challenge", replyTo: "question", urgency: 7, why: "Push the discussion forward." });
      }
      if (prompt.includes("You have the floor.")) return "text: A speaking turn.\nstance: shifted\nconfidence: 70";
      return [
        "Points of agreement: none.",
        "Remaining differences: none.",
        "Unresolved objections or open branches: none.",
        "What would be required to settle them: none.",
        "Want to keep going?"
      ].join("\n");
    },
    async judge(prompt) {
      judgePrompts.push(prompt);
      return judge(prompt, judgePrompts.length);
    }
  };
  return { speaker, judgePrompts };
}

function speaker(
  bidPrompts: string[],
  judgePrompts: string[],
  onSeat: () => void,
  judge: (prompt: string) => string,
  bidOverride?: (prompt: string) => string | null
): SeatSpeaker {
  return {
    async complete(seat, prompt) {
      onSeat();
      if (prompt.includes("short opening") || prompt.includes("You have the floor.")) {
        return `text: Spoken by ${seat}.\nstance: hold\nconfidence: 60`;
      }
      if (prompt.includes("Submit a bid only.")) {
        bidPrompts.push(prompt);
        return bidOverride?.(prompt) ?? JSON.stringify({ move: "ask_user", replyTo: "question", urgency: 8, why: "Need a call." });
      }
      return [
        "Points of agreement: The cost should be visible.",
        "Remaining differences: model_a and model_b still differ on timing.",
        "Unresolved objections or open branches: none recorded by this report.",
        "What would be required to settle them: a priced example.",
        "Want to keep going?"
      ].join("\n");
    },
    async judge(prompt) {
      judgePrompts.push(prompt);
      return judge(prompt);
    }
  };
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
        reject(new Error("timed out waiting for the counsil loop"));
        return;
      }
      tries += 1;
      setImmediate(step);
    };
    step();
  });
}
