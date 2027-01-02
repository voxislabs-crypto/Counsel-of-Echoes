import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ConversationService } from "../conversation/service.js";
import { ConversationStore } from "../conversation/store.js";
import { EvalService } from "../evals/service.js";
import { EvalStore } from "../evals/store.js";
import { createMockConversationCompleter } from "../providers/conversationComplete.js";
import type { RuntimeConfig } from "../providers/index.js";
import { MockProvider } from "../providers/mockProvider.js";
import type { CouncilProvider } from "../providers/types.js";
import { createApp } from "../server/app.js";
import { RunStore } from "../store/runStore.js";
import { CouncilService } from "./council.js";
import type { RunRecord } from "./schemas.js";
import { createAdvisoryPacket } from "../intelligence/advisory.js";

test("advisory submissions enter the run as non-voting context without adding a seat", async () => {
  const started = await openCouncil();
  try {
    const council = new CouncilService(started.store, lifecycleConfig());
    const advisory = createAdvisoryPacket([{
      id: "operator-note-1",
      sourceKind: "human",
      sourceRef: "operator:note:1",
      author: "operator",
      content: "Preserve the three-seat voting contract.",
      trust: "user_supplied",
      receivedAt: "2026-12-11T08:00:00.000Z",
      voting: false,
      authority: "advisory_only"
    }]);
    const run = await council.startRun({
      question: "How should this advisory note inform the council's analysis?",
      context: "Original run context must remain available.",
      seatContexts: { gpt: "Seat-specific context must remain available." },
      mode: "mock",
      research: false,
      advisory
    });

    assert.deepEqual(run.agents, ["gpt", "claude", "grok"]);
    const record = await waitForStatus(started.store, run.runId, "completed");
    assert.equal(record.request.advisory?.voting, false);
    assert.match(record.request.context, /NON-VOTING ADVISORY INPUT/);
    assert.match(record.request.context, /Preserve the three-seat voting contract/);
    assert.match(record.request.context, /Original run context must remain available/);
    assert.match(record.request.seatContexts?.gpt ?? "", /NON-VOTING ADVISORY INPUT/);
    assert.match(record.request.seatContexts?.gpt ?? "", /Seat-specific context must remain available/);
    const event = record.events.find((item) => item.type === "advisory.input");
    assert.ok(event);
    assert.equal(event.payload.voting, false);
    assert.equal(event.payload.authority, "advisory_only");
    assert.equal(event.payload.count, 1);
  } finally {
    await started.close();
  }
});

test("VIP runs suppress Voxis context reads and writeback even in Ollama mode", async () => {
  const started = await openCouncil();
  try {
    let fetchCalls = 0;
    let writeCalls = 0;
    const voxis = {
      fetchSeatContext: async () => { fetchCalls += 1; return "unexpected Voxis context"; },
      writeRound: async () => { writeCalls += 1; return { ok: true, written: 1 }; }
    };
    const council = new CouncilService(
      started.store,
      { ...lifecycleConfig(), voxisContext: true },
      voxis,
      undefined,
      undefined,
      () => seats().map((agentId) => delegate(agentId, {
        mode: "ollama",
        providerName: "ollama"
      }))
    );
    const run = await council.startRun({
      question: "Can a VIP Shadow Review run without reading or writing Voxis context?",
      mode: "ollama",
      research: false,
      disableVoxisIntegration: true
    });
    const record = await waitForStatus(started.store, run.runId, "completed");
    assert.equal(record.request.disableVoxisIntegration, true);
    assert.equal(fetchCalls, 0);
    assert.equal(writeCalls, 0);
    assert.equal(record.events.some((event) => event.type === "voxis.write"), false);
  } finally {
    await started.close();
  }
});

test("one seat failure does not abort the other seats", async () => {
  const started = await openCouncil();
  try {
    let claudeSignal: AbortSignal | undefined;
    let releaseClaude: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseClaude = resolve;
    });
    const council = new CouncilService(started.store, lifecycleConfig(), undefined, undefined, undefined, () => (
      seats().map((agentId) => delegate(agentId, {
        propose: async (input) => {
          if (agentId === "gpt") throw new Error("gpt proposal exploded");
          if (agentId === "claude") {
            claudeSignal = input.signal;
            await gate;
          }
          return new MockProvider(agentId).propose({ ...input, signal: undefined });
        }
      }))
    ));
    const run = await council.startRun({
      question: "Should one failed seat abort its siblings in this run?",
      mode: "mock",
      research: false
    });
    assert.deepEqual(run.agents, ["gpt", "claude", "grok"]);
    await waitFor(() => claudeSignal !== undefined);
    releaseClaude();
    const record = await waitForStatus(started.store, run.runId, "failed");
    const completed = record.events.filter((event) => event.type === "proposal.completed").map((event) => event.agentId);
    assert.deepEqual(completed.sort(), ["claude", "grok"]);
    assert.equal(record.events.some((event) => event.type === "proposal.failed" && event.agentId === "gpt"), true);
    assert.equal(record.events.some((event) => event.type === "run.completed"), false);
    assert.equal(claudeSignal?.aborted, false);
    assert.match(record.error ?? "", /gpt proposal exploded/);
  } finally {
    await started.close();
  }
});

test("cancelling one run does not abort another", async () => {
  const started = await openCouncil();
  try {
    const slots: Gate[] = [];
    const council = new CouncilService(started.store, lifecycleConfig(), undefined, undefined, undefined, () => {
      const gate = createGate();
      slots.push(gate);
      return seats().map((agentId) => delegate(agentId, {
        propose: async (input) => {
          if (input.signal) gate.signals.push(input.signal);
          await Promise.race([gate.pending, whenAborted(input.signal)]);
          return new MockProvider(agentId).propose({ ...input, signal: undefined });
        }
      }));
    });
    const first = await council.startRun({
      question: "Should cancelling run A leave run B intact and running?",
      mode: "mock",
      research: false
    });
    await waitFor(() => slots[0]?.signals.length === 3);
    const second = await council.startRun({
      question: "Should run B still finish after run A is cancelled?",
      mode: "mock",
      research: false
    });
    await waitFor(() => slots[1]?.signals.length === 3);
    assert.equal(council.cancelRun(first.runId), true);
    assert.equal(council.cancelRun(first.runId), false);
    assert.equal(council.cancelRun("missing-run"), false);
    const cancelled = await waitForStatus(started.store, first.runId, "failed");
    assert.equal(cancelled.error, "Run cancelled.");
    assert.equal(cancelled.events.some((event) => event.type === "run.completed"), false);
    assert.equal(started.store.getRun(second.runId)?.status, "running");
    assert.equal(slots[1].signals.every((signal) => signal.aborted === false), true);
    slots[1].release();
    const finished = await waitForStatus(started.store, second.runId, "completed");
    assert.equal(finished.events.some((event) => event.type === "run.completed"), true);
    assert.equal(slots[1].signals.every((signal) => signal.aborted === false), true);
    slots[0].release();
  } finally {
    await started.close();
  }
});

test("a cancelled ollama run does not start the next seat", async () => {
  const started = await openCouncil();
  try {
    const calls: string[] = [];
    let releaseFirst: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const council = new CouncilService(started.store, lifecycleConfig(), undefined, undefined, undefined, () => (
      seats().map((agentId) => delegate(agentId, {
        mode: "ollama",
        providerName: "ollama",
        propose: async (input) => {
          calls.push(agentId);
          if (agentId === "gpt") await Promise.race([gate, whenAborted(input.signal)]);
          return new MockProvider(agentId).propose({ ...input, signal: undefined });
        }
      }))
    ));
    const run = await council.startRun({
      question: "Should a cancelled local run stop before the next seat?",
      mode: "ollama",
      research: false
    });
    await waitFor(() => calls.includes("gpt") && !calls.includes("claude"));
    assert.equal(council.cancelRun(run.runId), true);
    releaseFirst();
    const record = await waitForStatus(started.store, run.runId, "failed");
    assert.equal(record.error, "Run cancelled.");
    assert.deepEqual(calls, ["gpt"]);
    assert.equal(record.events.some((event) => event.type === "proposal.started" && event.agentId === "claude"), false);
  } finally {
    await started.close();
  }
});

test("synthesis abort or timeout fails the run without a heuristic verdict", async () => {
  const started = await openCouncil();
  try {
    const aborted = new CouncilService(started.store, lifecycleConfig(), undefined, undefined, undefined, () => (
      seats().map((agentId) => delegate(agentId, {
        synthesize: (input) => new Promise((_resolve, reject) => {
          const fail = () => reject(cancelledError());
          if (input.signal?.aborted) {
            fail();
            return;
          }
          input.signal?.addEventListener("abort", fail, { once: true });
        })
      }))
    ));
    const run = await aborted.startRun({
      question: "Should cancelling synthesis avoid a heuristic verdict?",
      mode: "mock",
      research: false,
      judgeAgentId: "grok"
    });
    await waitFor(() => started.store.getRun(run.runId)?.events.some((event) => event.type === "synthesis.started") === true);
    const synthesisStarted = started.store.getRun(run.runId)?.events.find((event) => event.type === "synthesis.started");
    assert.equal(synthesisStarted?.payload.judgeAgentId, "grok");
    assert.equal(synthesisStarted?.payload.judgeSelection, "explicit");
    assert.equal(aborted.cancelRun(run.runId), true);
    const cancelled = await waitForStatus(started.store, run.runId, "failed");
    assert.equal(cancelled.error, "Run cancelled.");
    assert.equal(cancelled.events.some((event) => event.type === "synthesis.fallback"), false);
    assert.equal(cancelled.events.some((event) => event.type === "synthesis.completed"), false);
    assert.equal(cancelled.synthesis, undefined);

    const timedOut = new CouncilService(started.store, lifecycleConfig(), undefined, undefined, undefined, () => (
      seats().map((agentId) => delegate(agentId, {
        synthesize: async () => {
          const error = new Error("openai request timed out after 120s");
          error.name = "TimeoutError";
          throw error;
        }
      }))
    ));
    const record = await timedOut.runAndWait({
      question: "Should a judge timeout fail the run instead of guessing?",
      mode: "mock",
      research: false
    });
    assert.equal(record.status, "failed");
    assert.match(record.error ?? "", /timed out after 120s/);
    assert.equal(record.events.some((event) => event.type === "synthesis.fallback"), false);
    assert.equal(record.events.some((event) => event.type === "run.completed"), false);
  } finally {
    await started.close();
  }
});

test("cancel route requires CSRF and only cancels the active run", async () => {
  const started = await openCouncil();
  const gate = createGate();
  const council = new CouncilService(started.store, lifecycleConfig(), undefined, undefined, undefined, () => (
    seats().map((agentId) => delegate(agentId, {
      propose: async (input) => {
        if (input.signal) gate.signals.push(input.signal);
        await Promise.race([gate.pending, whenAborted(input.signal)]);
        return new MockProvider(agentId).propose({ ...input, signal: undefined });
      }
    }))
  ));
  const conversations = new ConversationStore(path.join(started.dir, "conversations"));
  await conversations.initialize();
  const service = new ConversationService(conversations, council, createMockConversationCompleter(), started.store);
  const evals = new EvalService(council, lifecycleConfig(), new EvalStore(path.join(started.dir, "evals")));
  const server = http.createServer(createApp({
    council,
    store: started.store,
    config: lifecycleConfig(),
    evals,
    conversations: service
  }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;
  try {
    const missing = await fetch(`${base}/api/runs/missing-run/cancel`, { method: "POST" });
    assert.equal(missing.status, 403);
    const inactive = await send(base, "/api/runs/missing-run/cancel");
    assert.equal(inactive.status, 409);
    const accepted = await send(base, "/api/runs", {
      body: {
        question: "Should the cancel route stop only this active run?",
        mode: "mock",
        research: false
      }
    });
    assert.equal(accepted.status, 202);
    const runId = String(accepted.body.runId);
    await waitFor(() => gate.signals.length === 3);
    const cancelling = await send(base, `/api/runs/${runId}/cancel`);
    assert.equal(cancelling.status, 202);
    assert.equal(cancelling.body.cancelling, true);
    const record = await waitForStatus(started.store, runId, "failed");
    assert.equal(record.error, "Run cancelled.");
    const again = await send(base, `/api/runs/${runId}/cancel`);
    assert.equal(again.status, 409);
  } finally {
    gate.release();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await started.close();
  }
});

test("the run snapshot keeps the endpoint captured at the start", async () => {
  const started = await openCouncil();
  try {
    let endpoint = "https://first.example/v1";
    const council = new CouncilService(started.store, lifecycleConfig(), undefined, undefined, undefined, () => (
      seats().map((agentId) => delegate(agentId, { endpoint }))
    ));
    const first = await council.runAndWait({
      question: "Should the first snapshot keep its original endpoint?",
      mode: "mock",
      research: false
    });
    endpoint = "https://second.example/v1";
    const second = await council.runAndWait({
      question: "Should the second snapshot record the endpoint used then?",
      mode: "mock",
      research: false
    });
    const storedFirst = started.store.getRun(first.runId);
    assert.deepEqual(storedFirst?.configurationSnapshot?.map((item) => item.endpoint), [
      "https://first.example/v1",
      "https://first.example/v1",
      "https://first.example/v1"
    ]);
    assert.deepEqual(second.configurationSnapshot?.map((item) => item.endpoint), [
      "https://second.example/v1",
      "https://second.example/v1",
      "https://second.example/v1"
    ]);
    const payload = storedFirst?.events.find((event) => event.type === "run.started")?.payload.configurationSnapshot;
    assert.equal(Array.isArray(payload) && payload[0] && typeof payload[0] === "object" && "endpoint" in payload[0]
      ? payload[0].endpoint
      : "", "https://first.example/v1");
  } finally {
    await started.close();
  }
});

test("a cancelled Voxis context load does not start proposals", async () => {
  const started = await openCouncil();
  try {
    let seen = false;
    const council = new CouncilService(started.store, { ...lifecycleConfig(), voxisContext: true }, {
      async fetchSeatContext(_seatId, _topic, signal) {
        seen = true;
        await new Promise<void>((_resolve, reject) => {
          if (signal?.aborted) {
            reject(cancelledError());
            return;
          }
          signal?.addEventListener("abort", () => reject(cancelledError()), { once: true });
        });
        return "context";
      },
      async writeRound() {
        return { ok: false, written: 0 };
      }
    }, undefined, undefined, () => seats().map((agentId) => delegate(agentId, { mode: "ollama" })));
    const run = await council.startRun({
      question: "Should a cancelled context load skip proposals entirely?",
      mode: "ollama",
      research: false
    });
    await waitFor(() => seen);
    assert.equal(council.cancelRun(run.runId), true);
    const record = await waitForStatus(started.store, run.runId, "failed");
    assert.equal(record.error, "Run cancelled.");
    assert.equal(record.events.some((event) => event.type === "proposal.started"), false);
  } finally {
    await started.close();
  }
});

test("chamber POST starts one run from the checkbox and does not consult competence", async () => {
  const started = await openCouncil();
  const council = new CouncilService(started.store, lifecycleConfig());
  const conversations = new ConversationStore(path.join(started.dir, "conversations"));
  await conversations.initialize();
  const service = new ConversationService(conversations, council, createMockConversationCompleter(), started.store);
  const evals = new EvalService(council, lifecycleConfig(), new EvalStore(path.join(started.dir, "evals")));
  const server = http.createServer(createApp({
    council,
    store: started.store,
    config: lifecycleConfig(),
    evals,
    conversations: service
  }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;
  const cases = [
    { question: "Where is the timeout set in conversationComplete?", research: false },
    { question: "What is the official height of Mount Everest?", research: false },
    { question: "Should we decide between the queue and the log, and what tradeoffs matter?", research: true },
    { question: "please look it up", research: false }
  ];
  try {
    const appSource = await readFile(fileURLToPath(new URL("../server/app.ts", import.meta.url)), "utf8");
    assert.equal(appSource.includes("decideCompetence"), false);
    for (const item of cases) {
      const before = started.store.listRuns().length;
      const accepted = await send(base, "/api/runs", {
        body: {
          question: item.question,
          mode: "mock",
          research: item.research
        }
      });
      assert.equal(accepted.status, 202);
      assert.equal(typeof accepted.body.runId, "string");
      assert.match(String(accepted.body.runId), /^[0-9a-f-]{36}$/i);
      assert.equal(accepted.body.conversation, undefined);
      assert.equal(accepted.body.turn, undefined);
      assert.equal(accepted.body.messages, undefined);
      const runId = String(accepted.body.runId);
      assert.equal(started.store.listRuns().length, before + 1);
      const record = started.store.getRun(runId);
      assert.equal(record?.request.research, item.research);
      assert.equal(record?.events.filter((event) => event.type === "run.started").length, 1);
      await waitFor(() => {
        const status = started.store.getRun(runId)?.status;
        return status === "completed" || status === "failed";
      });
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await started.close();
  }
});

type Gate = {
  signals: AbortSignal[];
  pending: Promise<void>;
  release: () => void;
};

async function openCouncil(): Promise<{ dir: string; store: RunStore; close: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(tmpdir(), "coe-lifecycle-"));
  const store = new RunStore(path.join(dir, "runs"));
  await store.initialize();
  return {
    dir,
    store,
    close: () => rm(dir, { recursive: true, force: true })
  };
}

function lifecycleConfig(): RuntimeConfig {
  return {
    port: 3000,
    providerMode: "mock",
    includeVoxis: true,
    ollamaUrl: "http://127.0.0.1:9",
    openAiModel: "gpt-test",
    anthropicModel: "claude-test",
    xAiModel: "grok-test",
    baselineAgent: "claude",
    voxisContext: false,
    voxisUrl: "http://127.0.0.1:9",
    voxisTimeoutMs: 200,
    voxisMaxChars: 500
  };
}

function seats(): Array<"gpt" | "claude" | "grok"> {
  return ["gpt", "claude", "grok"];
}

function delegate(
  agentId: "gpt" | "claude" | "grok",
  overrides: Partial<CouncilProvider> & { propose?: CouncilProvider["propose"]; synthesize?: CouncilProvider["synthesize"] }
): CouncilProvider {
  const mock = new MockProvider(agentId);
  return {
    agentId,
    providerName: overrides.providerName ?? mock.providerName,
    modelName: mock.modelName,
    endpoint: overrides.endpoint ?? mock.endpoint,
    mode: overrides.mode ?? mock.mode,
    propose: overrides.propose ?? ((input) => mock.propose(input)),
    critique: overrides.critique ?? ((input) => mock.critique(input)),
    synthesize: overrides.synthesize ?? ((input) => mock.synthesize(input)),
    respond: overrides.respond ?? ((prompt, signal) => mock.respond(prompt, signal))
  };
}

function createGate(): Gate {
  let release: () => void = () => undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { signals: [], pending, release };
}

function whenAborted(signal?: AbortSignal): Promise<never> {
  if (!signal) return new Promise(() => undefined);
  if (signal.aborted) return Promise.reject(cancelledError());
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(cancelledError()), { once: true });
  });
}

function cancelledError(): Error {
  const error = new Error("Run cancelled.");
  error.name = "AbortError";
  return error;
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > 5_000) throw new Error("timed out waiting for the council");
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

async function waitForStatus(store: RunStore, runId: string, status: RunRecord["status"]): Promise<RunRecord> {
  await waitFor(() => store.getRun(runId)?.status === status);
  const record = store.getRun(runId);
  if (!record) throw new Error("missing run");
  return record;
}

async function send(base: string, pathname: string, init: { body?: unknown } = {}) {
  const response = await fetch(`${base}${pathname}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: new URL(base).origin,
      "X-COE-CSRF": "1"
    },
    body: JSON.stringify(init.body ?? {})
  });
  const raw = await response.text();
  const body = raw.startsWith("{") ? JSON.parse(raw) as Record<string, unknown> : {};
  return { status: response.status, body };
}
