import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { RunStore } from "../store/runStore.js";
import { RunStoreBlackboardAdapter } from "../intelligence/collaborationBlackboard.js";
import { isPublicRunEvent } from "../server/runEventVisibility.js";
import { CouncilLoopHost } from "./host.js";
import { openItems, selectNext, stopReason } from "./moderator.js";
import { parseBid, parseStance } from "./parse.js";
import { openingPrompt } from "./prompts.js";
import { CouncilLoop } from "./session.js";
import { councilLoopSeats, type Bid, type CouncilLoopSeat, type SeatSpeaker, type Turn, type TurnMove } from "./types.js";

test("stance and bid parsers keep the protocol fields", () => {
  const stance = parseStance("text: The cost comes first.\nIt is still unpriced.\nstance: Price the cost before the plan.\nconfidence: 64");
  assert.equal(stance.text, "The cost comes first.\nIt is still unpriced.");
  assert.equal(stance.stance, "Price the cost before the plan.");
  assert.equal(stance.confidence, 64);
  const json = parseStance('{"text":"Hold.","stance":"Hold the release.","confidence":70}');
  assert.equal(json.confidence, 70);
  assert.throws(() => parseStance("text: x\nstance: y\nconfidence: 140"), /0 to 100/);

  const bid = parseBid('{"move":"challenge","replyTo":"t2","urgency":8,"why":"The cost is missing. The rest is extra."}', "model_b");
  assert.equal(bid.move, "challenge");
  assert.equal(bid.why, "The cost is missing.");
  assert.throws(() => parseBid('{"move":"agree","replyTo":"question","urgency":3,"why":"No."}', "model_a"), /allowed moves/);
});

test("moderator discards pass, discounts recency, and prefers a close challenge", () => {
  const transcript = [
    turn("t1", "model_a", "opening"),
    turn("t2", "model_b", "opening"),
    turn("t3", "model_c", "opening"),
    turn("t4", "model_a", "extend")
  ];
  const openingOnly = selectNext(transcript.slice(0, 3), []);
  assert.equal(openingOnly.bid.seat, "model_a");
  assert.match(openingOnly.reason, /least recently/);

  const first = selectNext(transcript, []);
  assert.equal(first.bid.seat, "model_b");
  assert.equal(first.protocolAssigned, true);
  assert.match(first.reason, /least recently/);

  const passed = selectNext(transcript, [
    bid("model_b", "pass", 10),
    bid("model_c", "challenge", 1)
  ]);
  assert.equal(passed.bid.seat, "model_c");
  assert.equal(passed.bid.move, "challenge");

  const recent = selectNext(transcript, [
    bid("model_a", "extend", 8),
    bid("model_b", "extend", 6)
  ]);
  assert.equal(recent.bid.seat, "model_b");
  assert.match(recent.reason, /fell to 5/);

  const preferred = selectNext([
    turn("t1", "model_b", "opening"),
    turn("t2", "model_c", "opening"),
    turn("t3", "model_a", "opening"),
    turn("t4", "model_a", "extend")
  ], [
    bid("model_b", "extend", 10),
    bid("model_c", "challenge", 9)
  ]);
  assert.equal(preferred.bid.seat, "model_c");
  assert.match(preferred.reason, /preferred challenge or branch/);

  const tied = selectNext([
    turn("t1", "model_a", "opening"),
    turn("t2", "model_b", "opening"),
    turn("t3", "model_c", "opening"),
    turn("t4", "model_a", "extend")
  ], [
    bid("model_a", "challenge", 5),
    bid("model_c", "challenge", 5)
  ]);
  assert.equal(tied.bid.seat, "model_c");
  assert.match(tied.reason, /tie-break/);

  const penalized = selectNext([
    turn("t1", "model_b", "extend"),
    turn("t2", "model_c", "extend")
  ], [
    bid("model_a", "extend", 10),
    bid("model_c", "challenge", 7)
  ]);
  assert.equal(penalized.bid.move, "challenge");
});

test("stop requires unchanged seats and no open item, not mere agreement", () => {
  const agreed = ["model_a", "model_b", "model_c"].flatMap((seat, index) => [
    turn(`o${index}`, seat as CouncilLoopSeat, "opening", "agree", 20),
    turn(`s${index}`, seat as CouncilLoopSeat, "extend", "agree", 70)
  ]);
  assert.equal(stopReason(agreed), null);

  const stable = ["model_a", "model_b", "model_c"].flatMap((seat, index) => [
    turn(`o${index}`, seat as CouncilLoopSeat, "opening", "hold", 60),
    turn(`s${index}`, seat as CouncilLoopSeat, "extend", "hold", 60)
  ]);
  assert.match(stopReason(stable) ?? "", /unchanged/);
  const challenge = turn("c1", "model_b", "challenge", "hold", 60);
  assert.equal(stopReason([...stable, challenge]), null);
  assert.equal(openItems([...stable, challenge, turn("r1", "model_a", "extend", "hold", 60, "c1")], false).length, 0);
  assert.equal(openItems([...stable, challenge, turn("r2", "model_a", "ask_user", "hold", 60, "c1")], false).length, 1);
  assert.equal(openItems([...stable, challenge, turn("r3", "model_c", "challenge", "hold", 60, "c1")], false).length, 2);
  assert.equal(openItems([...stable, challenge, turn("u1", "user", "pass", "user", 0, "c1")], false).length, 1);
});

test("a user interjection invalidates old bids and collects fresh bids from all seats", async () => {
  const seen: string[] = [];
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const loop = new CouncilLoop(debateSpeaker(seen), "user-turn-canonical", async (type, payload) => { events.push({ type, payload }); });
  await loop.start("Should the cost be written down before the plan?");
  assert.equal(loop.status, "paused");
  assert.match(loop.pauseReason ?? "", /ask_user/);
  assert.equal(loop.transcript.find((item) => item.id === "t4")?.move, "challenge");
  assert.equal(loop.transcript.find((item) => item.id === "t4")?.replyTo, "t3");
  assert.equal(loop.transcript.find((item) => item.id === "t4")?.urgency, 9);
  assert.equal(loop.pendingBids.some((bid) => bid.move === "ask_user"), true);
  const question = "Should the cost be written down before the plan?";
  assert.deepEqual(
    seen.slice(0, 3).sort(),
    councilLoopSeats.map((seat) => openingPrompt(question, seat)).sort()
  );
  assert.equal(loop.pendingBids.length, 2);

  const promptCountBeforeInterjection = seen.length;
  await loop.userMessage("Account for the cost before adding scope.");
  const userIndex = loop.log.findIndex((entry) => entry.kind === "user");
  const afterUser = loop.log.slice(userIndex + 1);
  const firstSelectionIndex = afterUser.findIndex((entry) => entry.kind === "selection");
  const freshBids = afterUser.slice(0, firstSelectionIndex).filter((entry) => entry.kind === "bid");
  assert.deepEqual(freshBids.map((entry) => entry.bid.seat).sort(), ["model_a", "model_b", "model_c"]);
  assert.ok(seen.slice(promptCountBeforeInterjection, promptCountBeforeInterjection + 3).every((prompt) => prompt.includes("Account for the cost before adding scope.")));
  const nextSelection = afterUser.find((entry) => entry.kind === "selection");
  assert.equal(nextSelection?.kind, "selection");
  if (nextSelection?.kind === "selection") {
    assert.equal(nextSelection.protocolAssigned, false);
    assert.equal(nextSelection.bid.seat, "model_b");
    assert.doesNotMatch(nextSelection.reason, /No bids yet/);
  }
  assert.equal(loop.status, "paused");
  assert.equal(events.some((event) => event.type === "council.loop.turn.recorded" && (event.payload.turn as Turn)?.seat === "user"), true);
});

test("a live seat stream is cancelled by interjection and its partial output is retained", async () => {
  const base = debateSpeaker();
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  let activeSignal: AbortSignal | null = null;
  let interruptFirstFloor = true;
  const speaker: SeatSpeaker = {
    complete: (seat, prompt) => base.complete(seat, prompt),
    async judge(prompt) { return base.judge!(prompt); },
    async stream(seat, prompt, onToken, signal) {
      if (!prompt.includes("You have the floor.") || !interruptFirstFloor) return base.complete(seat, prompt);
      interruptFirstFloor = false;
      activeSignal = signal;
      onToken("Partial thought before interruption.");
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("Interrupted", "AbortError")), { once: true });
      });
      throw new Error("Expected the stream to be aborted.");
    }
  };
  const loop = new CouncilLoop(speaker, "test-run", async (type, payload) => { events.push({ type, payload }); });
  const started = loop.start("Should the cost be written down before the plan?");
  for (let attempt = 0; attempt < 30 && !activeSignal; attempt += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(activeSignal, "the selected seat should have started a streaming response");
  loop.interrupt("Re-evaluate with the budget included.");
  await started;
  assert.equal(activeSignal.aborted, true);
  assert.ok(loop.transcript.some((turn) => turn.seat === "user" && turn.text === "Re-evaluate with the budget included."));
  assert.ok(events.some((event) => event.type === "council.loop.seat.delta" && event.payload.text === "Partial thought before interruption."));
  assert.ok(events.some((event) => event.type === "council.loop.user.interjected"));
});

test("unchanged seats stop the loop when nothing is open", async () => {
  const loop = new CouncilLoop(stableSpeaker());
  await loop.start("Should the cost be written down before the plan?");
  assert.equal(loop.status, "stopped");
  assert.match(loop.stopReasonText ?? "", /unchanged/);
  assert.equal(loop.transcript.some((item) => item.move === "challenge" || item.move === "branch"), false);
  assert.match(loop.report ?? "", /Points of agreement/);
});

test("a user can carry the loop to the turn limit", async () => {
  const loop = new CouncilLoop(passingSpeaker());
  await loop.start("Should the cost be written down before the plan?");
  assert.equal(loop.transcript.some((item) => item.move === "challenge"), true);
  while (loop.status === "paused") {
    await loop.userMessage("Keep going.");
  }
  assert.equal(loop.status, "stopped");
  assert.equal(loop.transcript.length, 12);
  assert.match(loop.stopReasonText ?? "", /12/);
});

test("the host persists Council loop lifecycle and seat output through RunStore", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-loop-"));
  try {
    const store = new RunStore(directory);
    await store.initialize();
    const speaker = stableSpeaker();
    speaker.providerAssignments = [
      { seatId: "architect", providerId: "openrouter", modelId: "gpt-test" },
      { seatId: "contrarian", providerId: "openrouter", modelId: "claude-test" },
      { seatId: "catalyst", providerId: "openrouter", modelId: "grok-test" },
      { seatId: "judge", providerId: "openrouter", modelId: "judge-test" }
    ];
    const host = new CouncilLoopHost(() => speaker, store, new RunStoreBlackboardAdapter(store));
    const started = host.start("Should the cost be written down before the plan?");
    assert.ok(started.runId);
    for (let attempt = 0; attempt < 1000 && store.getRun(started.runId!)?.status !== "completed"; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(host.snapshot().status, "stopped");
    const run = await store.readRun(started.runId!);
    assert.equal(run?.status, "completed");
    assert.ok(run?.events.some((event) => event.type === "council.loop.started"));
    const startEvent = run?.events.find((event) => event.type === "council.loop.started");
    assert.equal(Object.hasOwn(startEvent?.payload ?? {}, "providerAssignments"), false);
    const assignmentEvent = run?.events.find((event) => event.type === "collaboration.council.provider.assignments.recorded");
    assert.equal(Array.isArray(assignmentEvent?.payload.assignments), true);
    assert.equal(isPublicRunEvent("collaboration.council.provider.assignments.recorded"), false);
    const providerCalls = run?.events.filter((event) => event.type === "collaboration.council.provider.call.recorded") ?? [];
    assert.ok(providerCalls.length > 0);
    assert.equal(isPublicRunEvent("collaboration.council.provider.call.recorded"), false);
    const startedCalls = providerCalls.filter((event) => event.payload.status === "started");
    const completedCalls = providerCalls.filter((event) => event.payload.status === "completed");
    assert.equal(startedCalls.length, completedCalls.length);
    assert.ok(startedCalls.every((event) => event.payload.providerId === "openrouter" && typeof event.payload.modelId === "string"));
    assert.ok(completedCalls.every((event) => typeof event.payload.durationMs === "number" && typeof event.payload.outputChars === "number"));
    const bidEvents = run?.events.filter((event) => event.type === "collaboration.council.orchestration.bids.recorded") ?? [];
    const selectionEvents = run?.events.filter((event) => event.type === "collaboration.council.orchestration.selection.recorded") ?? [];
    assert.ok(bidEvents.length > 0);
    assert.ok(selectionEvents.length > 0);
    assert.equal(isPublicRunEvent("collaboration.council.orchestration.bids.recorded"), false);
    assert.equal(isPublicRunEvent("collaboration.council.orchestration.selection.recorded"), false);
    const roundResets = run?.events.filter((event) => event.type === "collaboration.council.orchestration.round.reset") ?? [];
    assert.ok(roundResets.length > 0);
    assert.equal(isPublicRunEvent("collaboration.council.orchestration.round.reset"), false);
    assert.ok(run?.events.some((event) => event.type === "council.loop.seat.completed"));
    const blackboardEntries = run?.events.filter((event) => event.type === "council.loop.blackboard.entry.recorded") ?? [];
    assert.ok(blackboardEntries.length >= 4);
    assert.equal(isPublicRunEvent("council.loop.blackboard.entry.recorded"), true);
    const canonicalTurns = run?.events.filter((event) => event.type === "collaboration.conversation.turn.recorded") ?? [];
    assert.ok(canonicalTurns.length >= 3);
    assert.deepEqual(new Set(canonicalTurns.slice(0, 3).map((event) => event.payload.actorId)), new Set(["gpt", "claude", "grok"]));
    assert.ok(run?.events.some((event) => event.type === "council.loop.completed"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a restarted host restores the latest durable Council checkpoint as a paused session", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-recovery-"));
  try {
    const firstStore = new RunStore(directory);
    await firstStore.initialize();
    const run = firstStore.createRun({
      question: "Should the cost be written down before the plan?",
      context: "",
      research: false,
      lens: "general"
    });
    const restored: import("./types.js").LoopSnapshot = {
      status: "running",
      runId: run.runId,
      providerAssignments: [
        { seatId: "architect", providerId: "openrouter", modelId: "gpt-test" },
        { seatId: "contrarian", providerId: "openrouter", modelId: "claude-test" },
        { seatId: "catalyst", providerId: "openrouter", modelId: "grok-test" },
        { seatId: "judge", providerId: "openrouter", modelId: "judge-test" }
      ],
      question: run.request.question,
      transcript: [
        turn("t1", "model_a", "opening", "hold", 60),
        turn("t2", "model_b", "opening", "challenge", 75)
      ],
      dialogue: [{ id: "a1", role: "judge", text: "I am tracking the cost question.", afterTurnId: "t2" }],
      pendingBids: [bid("model_c", "extend", 7)],
      log: [
        { kind: "bid", bid: bid("model_c", "extend", 7) }
      ],
      activeSeat: null,
      scratch: { model_a: "Architect private structured notes." },
      judgeNotes: ["Judge private supervisory observation."],
      judgeDecision: {
        action: "continue_deliberation",
        reason: "Evidence review remains incomplete.",
        confidence: 0.8,
        targetSeat: "model_c",
        branchObjective: null,
        workflow: null,
        workflowObjective: null,
        requiresUserConfirmation: true,
        evidence: { turnIds: [], providerCallIds: [], hostFactsUsed: false }
      }
    };
    await firstStore.setStatus(run.runId, "running");
    await firstStore.appendEvent(run.runId, {
      type: "council.loop.started",
      payload: { question: run.request.question }
    });
    await firstStore.appendEvent(run.runId, {
      type: "collaboration.council.provider.assignments.recorded",
      payload: { schemaVersion: 1, assignments: restored.providerAssignments, recordedAt: run.createdAt }
    });
    await firstStore.appendEvent(run.runId, {
      type: "council.loop.seat.failed",
      payload: { seat: "model_a", phase: "opening", message: "Provider unavailable.", errorName: "Error" }
    });
    await firstStore.appendEvent(run.runId, {
      type: "collaboration.council.orchestration.bids.recorded",
      payload: {
        schemaVersion: 1,
        batchId: run.runId + ":bids:1",
        bids: [bid("model_c", "extend", 7)],
        logIndexes: [0],
        recordedAt: run.createdAt
      }
    });
    await firstStore.appendEvent(run.runId, {
      type: "collaboration.council.orchestration.round.reset",
      payload: { schemaVersion: 1, reason: "seat_selection", recordedAt: run.createdAt }
    });
    const firstBoard = new RunStoreBlackboardAdapter(firstStore);
    for (const item of restored.transcript) {
      const actorId = item.seat === "model_a" ? "gpt" : item.seat === "model_b" ? "claude" : item.seat === "model_c" ? "grok" : "user";
      await firstBoard.appendTurn({ runId: run.runId, turn: {
        turnId: item.id, actorId, text: item.text, stance: item.stance, confidence: item.confidence,
        move: item.move, replyTo: item.replyTo, urgency: item.urgency ?? null, references: [item.replyTo]
      } });
    }
    await firstBoard.appendDialogue({ runId: run.runId, dialogue: {
      dialogueId: "a1", actorId: "judge", text: "I am tracking the cost question.", afterTurnId: "t2"
    } });
    await firstStore.appendEvent(run.runId, {
      type: "collaboration.council.orchestration.bids.recorded",
      payload: {
        schemaVersion: 1,
        batchId: run.runId + ":bids:after-turns",
        bids: [bid("model_c", "extend", 7)],
        logIndexes: [0],
        recordedAt: run.createdAt
      }
    });
    await firstBoard.appendSeatPrivateNote({ runId: run.runId, note: {
      noteId: "recovery_seat_note_12345678",
      scopeId: "council-loop:" + run.runId,
      seatId: "gpt",
      kind: "scratch",
      body: "Architect private structured notes.",
      draft: null,
      createdAt: run.createdAt
    } });
    await firstBoard.appendJudgePrivateNote({ runId: run.runId, note: {
      noteId: "recovery_judge_note_12345678",
      scopeId: "council-loop:" + run.runId,
      kind: "observation",
      body: "Judge private supervisory observation.",
      createdAt: run.createdAt
    } });
    await firstBoard.appendJudgeDecision({ runId: run.runId, record: {
      decision: restored.judgeDecision!,
      source: "deliberation_observer",
      recordedAt: run.createdAt
    } });
    await firstStore.appendEvent(run.runId, {
      type: "collaboration.council.orchestration.preference.recorded",
      payload: { schemaVersion: 1, preferredSeat: "model_c", recordedAt: run.createdAt }
    });
    await firstStore.appendEvent(run.runId, {
      type: "council.loop.blackboard.entry.recorded",
      payload: { schemaVersion: 1, entry: {
        id: "b1", seat: "judge", text: "A durable Judge handoff context entry.",
        references: ["judge-handoff"], timestamp: Date.parse(run.createdAt)
      }, recordedAt: run.createdAt }
    });
    const {
      transcript: _transcript,
      dialogue: _dialogue,
      round: _round,
      scratch: _scratch,
      judgeNotes: _judgeNotes,
      judgeDecision: _judgeDecision,
      providerAssignments: _providerAssignments,
      pendingBids: _pendingBids,
      log: _log,
      ...runtimeSnapshot
    } = restored;
    const canonicalWorkspace = await firstBoard.readConversationalWorkspace({ runId: run.runId });
    await firstStore.appendEvent(run.runId, {
      type: "council.loop.checkpoint",
      payload: {
        snapshot: runtimeSnapshot as unknown as Record<string, unknown>,
        retainedLog: [],
        canonicalCursor: canonicalWorkspace.cursor
      }
    });

    const restartedStore = new RunStore(directory);
    await restartedStore.initialize();
    const host = new CouncilLoopHost(() => stableSpeaker(), restartedStore, new RunStoreBlackboardAdapter(restartedStore));
    assert.equal(host.recoverableRuns().length, 1);
    const snapshot = await host.recover(run.runId);
    assert.equal(snapshot.status, "paused");
    assert.equal(snapshot.transcript.length, 2);
    assert.equal(snapshot.transcript[1]?.text, "model_b opening");
    assert.deepEqual(snapshot.round?.map((item) => item.id), ["t1", "t2"]);
    assert.equal(snapshot.dialogue?.[0]?.text, "I am tracking the cost question.");
    assert.equal(snapshot.scratch?.model_a, "Architect private structured notes.");
    assert.deepEqual(snapshot.judgeNotes, ["Judge private supervisory observation."]);
    assert.equal(snapshot.judgeDecision?.action, "continue_deliberation");
    assert.equal(snapshot.preferredNextSeat, "model_c");
    assert.deepEqual(snapshot.blackboard, [{
      id: "b1", seat: "judge", text: "A durable Judge handoff context entry.",
      references: ["judge-handoff"], timestamp: Date.parse(run.createdAt)
    }]);
    assert.deepEqual(snapshot.providerAssignments, restored.providerAssignments);
    assert.deepEqual(snapshot.failedSeats, ["model_a"]);
    assert.equal(snapshot.pendingBids[0]?.seat, "model_c");
    assert.equal(snapshot.log.some((entry) => entry.kind === "pause" && entry.reason.includes("server restart")), true);
    const persisted = await restartedStore.readRun(run.runId);
    assert.ok(persisted?.events.some((event) => event.type === "council.loop.recovered"));
    const checkpoints = persisted?.events.filter((event) => event.type === "council.loop.checkpoint") ?? [];
    assert.ok(checkpoints.length >= 2);
    const latestCheckpoint = checkpoints[checkpoints.length - 1];
    assert.equal(Object.hasOwn(latestCheckpoint?.payload.snapshot ?? {}, "transcript"), false);
    assert.equal(Object.hasOwn(latestCheckpoint?.payload.snapshot ?? {}, "dialogue"), false);
    assert.equal(Object.hasOwn(latestCheckpoint?.payload.snapshot ?? {}, "scratch"), false);
    assert.equal(Object.hasOwn(latestCheckpoint?.payload.snapshot ?? {}, "judgeNotes"), false);
    assert.equal(Object.hasOwn(latestCheckpoint?.payload.snapshot ?? {}, "judgeDecision"), false);
    assert.equal(Object.hasOwn(latestCheckpoint?.payload.snapshot ?? {}, "providerAssignments"), false);
    assert.equal(Object.hasOwn(latestCheckpoint?.payload.snapshot ?? {}, "round"), false);
    assert.equal(Object.hasOwn(latestCheckpoint?.payload.snapshot ?? {}, "pendingBids"), false);
    assert.equal(Object.hasOwn(latestCheckpoint?.payload.snapshot ?? {}, "log"), false);
    for (const transientField of ["theatrics", "judgeMode", "activeSeat", "failedSeats", "liveLines", "streamingText"]) {
      assert.equal(Object.hasOwn(latestCheckpoint?.payload.snapshot ?? {}, transientField), false, transientField);
    }
    assert.ok(Array.isArray(latestCheckpoint?.payload.retainedLog));
    assert.ok(latestCheckpoint?.payload.canonicalCursor);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the host accepts one loop and a later interjection", async () => {
  const host = new CouncilLoopHost(() => debateSpeaker());
  assert.throws(() => host.start("  "), /question/);
  host.start("Should the cost be written down before the plan?");
  assert.throws(() => host.start("Another question"), /already running/);
  await settle(host);
  assert.equal(host.snapshot().status, "paused");
  assert.throws(() => host.interject("  "), /message/);
  host.interject("tell the Contrarian to challenge that");
  assert.equal(host.snapshot().status, "running");
  assert.equal(host.snapshot().judgeMode, "observing");
  assert.equal(host.snapshot().transcript.at(-1)?.seat, "user");
});

test("the first opening is visible before the other seats finish", async () => {
  let releaseOthers: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    releaseOthers = resolve;
  });
  const loop = new CouncilLoop({
    async complete(seat, prompt) {
      if (prompt.includes("short opening")) {
        if (seat !== "model_a") await gate;
        return labeled(seat, `Opening from ${seat}.`, "hold", 60);
      }
      if (prompt.includes("Submit a bid only.")) {
        return JSON.stringify({ move: "pass", replyTo: "question", urgency: 1, why: "Nothing urgent." });
      }
      if (prompt.startsWith("Write the council end report")) return report();
      return labeled(seat, `Spoken by ${seat}.`, "hold", 60);
    },
    async judge() { return "Observing."; }
  });
  const pending = loop.start("Should the cost be written down before the plan?");
  try {
    for (let i = 0; i < 20 && !loop.transcript.some((turn) => turn.seat === "model_a"); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    assert.equal(loop.transcript.some((turn) => turn.seat === "model_a" && turn.move === "opening"), true);
    assert.equal(loop.transcript.some((turn) => turn.seat === "model_b"), false);
  } finally {
    releaseOthers();
  }
  await pending;
});

test("distilled moves land on the blackboard and the model transcript is the current round", async () => {
  const bidPrompts: string[] = [];
  const speaking: string[] = [];
  const loop = new CouncilLoop({
    async complete(seat, prompt) {
      if (prompt.includes("short opening")) return labeled(seat, `Opening from ${seat}.`, "hold", 60);
      if (prompt.includes("You have the floor.")) {
        speaking.push(prompt);
        return labeled(seat, `Spoken by ${seat}.`, "hold", 60);
      }
      if (prompt.includes("Submit a bid only.")) {
        bidPrompts.push(prompt);
        return JSON.stringify({ move: "pass", replyTo: "question", urgency: 1, why: "Private bid reason." });
      }
      return report();
    },
    async judge() {
      return "The cost is named. The deadline is glossed over.";
    }
  });
  await loop.start("Should the cost be written down before the plan?");
  const board = loop.snapshot().blackboard ?? [];
  assert.equal(board[0]?.seat, "user");
  assert.match(board[0]?.text ?? "", /cost/);
  assert.ok(board.some((entry) => entry.text.includes("Opening from model_a")));
  assert.ok(board.some((entry) => entry.text.includes("Authoritative provider-call telemetry")));
  assert.equal(board.some((entry) => entry.text.includes("Private bid reason.")), false);
  assert.ok(board.some((entry) => entry.seat === "host" && entry.text.includes("Authoritative provider-call telemetry")));
  assert.equal(board.filter((entry) => entry.references.includes("provider-call-telemetry")).length, 1);
  assert.equal(board.some((entry) => entry.seat === "judge" && entry.text.includes("Authoritative provider-call telemetry")), false);
  assert.equal(board.some((entry) => entry.seat === "judge" && !entry.text.includes("Authoritative provider-call telemetry")), false);
  assert.ok((loop.snapshot().judgeNotes ?? []).some((note) => note.includes("glossed")));
  assert.match(loop.scratch.model_a ?? "", /Stance/);
  assert.equal(loop.theatrics.seats.judge?.label, "Scoring.");
  assert.ok(bidPrompts.length >= 2);
  const debateBidPrompt = bidPrompts.find((prompt) => prompt.includes("Spoken by")) ?? "";
  const section = transcriptSection(debateBidPrompt);
  assert.match(section, /Spoken by/);
  assert.doesNotMatch(section, /Opening from model_a/);
  assert.match(debateBidPrompt, /Opening from model_a/);
  assert.match(speaking[0] ?? "", /private scratch/);
  assert.doesNotMatch(speaking[0] ?? "", /Transcript:/);
});

test("coding input emits routed_to_coding and does not start the council", () => {
  const logs: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  try {
    const host = new CouncilLoopHost(() => stableSpeaker());
    const snapshot = host.start("Refactor the sort function in src/app.ts and fix the bug.");
    assert.equal(snapshot.status, "routed");
    assert.equal(snapshot.transcript.length, 0);
    assert.match(logs.join("\n"), /"type":"routed_to_coding"/);
    assert.match(logs.join("\n"), /src\/app\.ts/);
  } finally {
    console.log = original;
  }
});

test("mixed input waits for a manual route override", () => {
  const host = new CouncilLoopHost(() => stableSpeaker());
  const review = host.start("Should I refactor the sort function in src/app.ts?");
  assert.equal(review.status, "review");
  assert.equal(review.routing?.needsOverride, true);
  assert.equal(review.routing?.confidence, "low");
  const started = host.start("Should I refactor the sort function in src/app.ts?", "conversational");
  assert.equal(started.status, "running");
  assert.equal(started.routing?.lane, "conversational");
});

function settle(host: CouncilLoopHost): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(() => resolve());
  });
}

function debateSpeaker(seen: string[] = []): SeatSpeaker {
  return {
    async complete(seat, prompt) {
      seen.push(prompt);
      if (prompt.includes("short opening")) return labeled(seat, `Opening from ${seat}.`, `${seat} opens.`, 40);
      if (prompt.includes("Submit a bid only.")) {
        if (seat === "model_b") return JSON.stringify({ move: "challenge", replyTo: "t4", urgency: 9, why: "The opening missed the cost." });
        if (seat === "model_c" && prompt.includes("| challenge |")) {
          return JSON.stringify({ move: "ask_user", replyTo: "t5", urgency: 8, why: "The challenge needs a call." });
        }
        return JSON.stringify({ move: "pass", replyTo: "question", urgency: 1, why: "Nothing new to add." });
      }
      if (prompt.includes("You have the floor.")) return labeled(seat, `Spoken by ${seat}.`, `${seat} spoke.`, 55);
      return report();
    },
    async judge() { return "Observing."; }
  };
}

function stableSpeaker(): SeatSpeaker {
  const bidCount = { model_a: 0, model_b: 0, model_c: 0 };
  return {
    async complete(seat, prompt) {
      if (prompt.includes("short opening") || prompt.includes("You have the floor.")) return labeled(seat, "Keep the cost visible.", "hold", 60);
      if (prompt.includes("Submit a bid only.")) {
        bidCount[seat] += 1;
        if (seat === "model_b") return JSON.stringify({ move: "concede", replyTo: "question", urgency: 9, why: "The cost is now visible." });
        if (seat === "model_c" && bidCount[seat] === 1) return JSON.stringify({ move: "extend", replyTo: "question", urgency: 2, why: "Add a smaller note." });
        if (seat === "model_c") return JSON.stringify({ move: "concede", replyTo: "question", urgency: 9, why: "The cost is now visible." });
        return JSON.stringify({ move: "extend", replyTo: "question", urgency: 2, why: "The cost is noted." });
      }
      return report();
    },
    async judge() { return "Observing."; }
  };
}

function passingSpeaker(): SeatSpeaker {
  let n = 0;
  return {
    async complete(seat, prompt) {
      n += 1;
      if (prompt.includes("short opening")) return labeled(seat, `Open ${n}.`, `open ${seat}`, 10 + n);
      if (prompt.includes("Submit a bid only.")) return JSON.stringify({ move: "pass", replyTo: "question", urgency: 0, why: "Nothing urgent." });
      if (prompt.includes("You have the floor.")) return labeled(seat, `Speak ${n}.`, `speak ${seat}`, 30 + n);
      return report();
    },
    async judge() { return "Observing."; }
  };
}

function transcriptSection(prompt: string): string {
  const marker = "Transcript (most recent last):\n";
  const start = prompt.indexOf(marker);
  const end = prompt.indexOf("\nChoose exactly one move");
  return start >= 0 && end > start ? prompt.slice(start + marker.length, end) : "";
}

function labeled(seat: CouncilLoopSeat, text: string, stance: string, confidence: number): string {
  return `text: ${text}\nstance: ${stance}\nconfidence: ${confidence}\n${seat}`;
}

function report(): string {
  return [
    "Points of agreement: The cost should be visible.",
    "Remaining differences: model_a and model_b still differ on timing.",
    "Unresolved objections or open branches: none recorded by this report.",
    "What would be required to settle them: a priced example.",
    "Want to keep going?"
  ].join("\n");
}

function turn(
  id: string,
  seat: CouncilLoopSeat | "user",
  move: TurnMove,
  stance = "hold",
  confidence = 50,
  replyTo = "question"
): Turn {
  return { id, seat, text: `${seat} ${move}`, stance, confidence, move, replyTo };
}

function bid(seat: CouncilLoopSeat, move: Bid["move"], urgency: number): Bid {
  return { seat, move, replyTo: "question", urgency, why: "One reason." };
}

test("legacy full checkpoints remain recoverable without canonical conversation events", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-legacy-recovery-"));
  try {
    const store = new RunStore(directory);
    await store.initialize();
    const run = store.createRun({
      question: "Should the legacy conversation remain readable after migration?",
      context: "",
      research: false,
      lens: "general"
    });
    await store.setStatus(run.runId, "running");
    const legacySnapshot: import("./types.js").LoopSnapshot = {
      status: "running",
      runId: run.runId,
      question: run.request.question,
      transcript: [turn("t1", "model_a", "opening", "hold", 60)],
      dialogue: [{ id: "a1", role: "judge", text: "Legacy Judge dialogue.", afterTurnId: "t1" }],
      pendingBids: [],
      log: [],
      activeSeat: null
    };
    await store.appendEvent(run.runId, {
      type: "council.loop.started",
      payload: { question: run.request.question }
    });
    await store.appendEvent(run.runId, {
      type: "council.loop.checkpoint",
      payload: { snapshot: legacySnapshot as unknown as Record<string, unknown> }
    });

    const host = new CouncilLoopHost(() => stableSpeaker(), store);
    const recovered = await host.recover(run.runId);
    assert.equal(recovered.transcript[0]?.text, legacySnapshot.transcript[0]?.text);
    assert.equal(recovered.dialogue?.[0]?.text, "Legacy Judge dialogue.");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
