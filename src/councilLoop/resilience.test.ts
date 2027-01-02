import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { RunStore } from "../store/runStore.js";
import { CouncilLoopHost } from "./host.js";
import { CouncilLoop } from "./session.js";
import type { CouncilLoopSeat, SeatSpeaker } from "./types.js";

function response(seat: CouncilLoopSeat, prompt: string): string {
  if (prompt.includes("short opening") || prompt.includes("You have the floor.")) {
    return `text: Contribution from ${seat}.\nstance: Keep the decision evidence-based.\nconfidence: 70`;
  }
  if (prompt.includes("Submit a bid only.")) {
    return JSON.stringify({ move: "extend", replyTo: "question", urgency: 8, why: "Add one concrete consideration." });
  }
  return [
    "Points of agreement: Keep the decision evidence-based.",
    "Remaining differences: None established.",
    "Unresolved objections or open branches: None recorded.",
    "What would be required to settle them: Confirm the evidence.",
    "Want to keep going?"
  ].join("\n");
}

test("one unavailable seat is isolated while the other Council seats continue", async () => {
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const speaker: SeatSpeaker = {
    async complete(seat, prompt) {
      if (seat === "model_a") {
        const cause = Object.assign(new Error("Connect Timeout Error"), { code: "UND_ERR_CONNECT_TIMEOUT" });
        throw new TypeError("fetch failed", { cause });
      }
      return response(seat, prompt);
    },
    async judge() { return "Observing."; }
  };
  const loop = new CouncilLoop(speaker, "resilience-one-seat", async (type, payload) => {
    events.push({ type, payload });
  });
  await loop.start("Test whether one failed provider can be isolated.");
  assert.notEqual(loop.status, "error");
  assert.ok(loop.transcript.some((turn) => turn.seat !== "model_a" && turn.move !== "opening"));
  assert.deepEqual(loop.snapshot().failedSeats, ["model_a"]);
  assert.ok(events.some((event) =>
    event.type === "council.loop.seat.failed" &&
    event.payload.seat === "model_a" &&
    event.payload.errorCode === "UND_ERR_CONNECT_TIMEOUT"
  ));
});

test("all opening failures pause for recovery instead of failing the whole run", async () => {
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const speaker: SeatSpeaker = {
    async complete() { throw new Error("Provider connection unavailable."); },
    async judge() { return "Observing."; }
  };
  const loop = new CouncilLoop(speaker, "resilience-all-seats", async (type, payload) => {
    events.push({ type, payload });
  });
  await loop.start("Test recovery when every provider is unavailable.");
  assert.equal(loop.status, "paused");
  assert.equal(loop.transcript.length, 0);
  assert.match(loop.pauseReason ?? "", /None of the three seats/);
  assert.equal(events.filter((event) => event.type === "council.loop.seat.failed").length, 3);
});

test("host marks the run failed when its mandatory Judge provider fails", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-judge-failure-"));
  try {
    const store = new RunStore(directory);
    await store.initialize();
    const host = new CouncilLoopHost(() => ({
      async complete(seat, prompt) { return response(seat, prompt); },
      async judge() { throw new Error("Judge provider timed out."); }
    }), store);
    const started = host.start("Verify that Judge failure is a supervisory run failure.", "conversational");
    for (let attempt = 0; attempt < 100 && host.snapshot().status !== "error"; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(host.snapshot().status, "error");
    let run = await store.readRun(started.runId!);
    for (let attempt = 0; attempt < 50 && run?.status !== "failed"; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      run = await store.readRun(started.runId!);
    }
    assert.ok(run);
    assert.equal(run.status, "failed");
    assert.ok(run.events.some((event) => event.type === "council.loop.failed" && /Mandatory Judge/.test(String(event.payload.message))));
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("host persists per-seat provider failures as valid RunStore events", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-seat-failure-"));
  try {
    const store = new RunStore(directory);
    await store.initialize();
    const host = new CouncilLoopHost(() => ({
      async complete() { throw new Error("Provider connection unavailable."); },
      async judge() { return "Observing."; }
    }), store);
    const started = host.start("Should provider failures be recorded durably?");
    for (let attempt = 0; attempt < 50 && host.snapshot().status !== "paused"; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(host.snapshot().status, "paused");
    const run = await store.readRun(started.runId!);
    assert.ok(run);
    assert.equal(run.events.filter((event) => event.type === "council.loop.seat.failed").length, 3);
    assert.equal(run.events.some((event) => event.type === "council.loop.checkpoint"), true);
    assert.equal(run.status, "running");
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
