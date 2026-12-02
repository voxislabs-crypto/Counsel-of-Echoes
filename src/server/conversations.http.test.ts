import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ConversationService } from "../conversation/service.js";
import { ConversationStore } from "../conversation/store.js";
import { CouncilService } from "../core/council.js";
import { EvalService } from "../evals/service.js";
import { EvalStore } from "../evals/store.js";
import { createMockConversationCompleter } from "../providers/conversationComplete.js";
import { readRuntimeConfig } from "../providers/index.js";
import { RunStore } from "../store/runStore.js";
import { createApp } from "./app.js";

test("conversation http create, reply, deliberate, and missing id", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "coe-http-"));
  const runs = new RunStore(path.join(dir, "runs"));
  await runs.initialize();
  const config = {
    ...readRuntimeConfig(),
    providerMode: "mock" as const,
    includeVoxis: false,
    voxisContext: false
  };
  const council = new CouncilService(runs, config);
  const conversations = new ConversationStore(path.join(dir, "conversations"));
  await conversations.initialize();
  const service = new ConversationService(conversations, council, createMockConversationCompleter(), runs);
  const stopWatch = service.watchRuns(runs);
  const evals = new EvalService(council, config, new EvalStore(path.join(dir, "evals")));
  const server = http.createServer(createApp({ council, store: runs, config, evals, conversations: service }));

  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing port");
    const base = `http://127.0.0.1:${address.port}`;

    const created = await request(base, "/api/conversations", { method: "POST", body: {} });
    assert.equal(created.status, 201);
    const conversationId = created.body.conversationId as string;

    const reply = await request(base, `/api/conversations/${conversationId}/messages`, {
      method: "POST",
      body: { text: "What do you think about this architecture?", mode: "mock" }
    });
    assert.equal(reply.status, 200);
    assert.equal(turnStatus(reply.body), "completed");
    assert.equal(runs.listRuns().length, 0);

    const missing = await request(base, "/api/conversations/00000000-0000-4000-8000-000000000000");
    assert.equal(missing.status, 404);

    const started = await request(base, `/api/conversations/${conversationId}/messages`, {
      method: "POST",
      body: {
        text: "Run the council on whether the event log should be the source of truth",
        mode: "mock"
      }
    });
    assert.equal(started.status, 200);
    assert.equal(turnStatus(started.body), "deliberating");
    assert.equal(runs.listRuns().length, 1);

    const deadline = Date.now() + 15000;
    let verdict = "";
    while (Date.now() < deadline) {
      const current = await request(base, `/api/conversations/${conversationId}`);
      const messages = current.body.messages as Array<{ content: string; kind: string }>;
      const interpretation = messages.find((message) => message.kind === "interpretation");
      if (interpretation) {
        verdict = interpretation.content;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    assert.match(verdict, /Nothing was executed/);
    const page = await request(base, "/");
    assert.equal(page.status, 200);
    assert.match(String(page.raw), /id="conversation-view"/);

    // The interpretation is posted from the run.completed event. The run file
    // is written after that event, so the temp directory has to stay until the
    // terminal record is on disk.
    await settleRunFile(dir, runs);
    await service.whenIdle();
  } finally {
    stopWatch();
    await closeServer(server);
    await rm(dir, { recursive: true, force: true });
  }
});

async function settleRunFile(dir: string, runs: RunStore): Promise<void> {
  const run = runs.listRuns()[0];
  assert.ok(run, "the deliberation run is missing");
  const target = path.join(dir, "runs", `${run.runId}.json`);
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const status = runs.getRun(run.runId)?.status;
    if (status === "completed" || status === "failed") {
      try {
        const parsed = JSON.parse(await readFile(target, "utf8")) as { status?: string };
        if (parsed.status === status) return;
      } catch {
        // The last persist is still opening the file.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`run ${run.runId} did not settle on disk`);
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
    server.closeAllConnections();
  });
}

function turnStatus(body: Record<string, unknown>): string {
  const turn = body.turn as { status?: string } | undefined;
  return turn?.status ?? "";
}

async function request(base: string, pathname: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(`${base}${pathname}`, {
    method: init.method ?? "GET",
    headers: init.body ? { "Content-Type": "application/json" } : undefined,
    body: init.body ? JSON.stringify(init.body) : undefined
  });
  const raw = await response.text();
  let body: Record<string, unknown> = {};
  if (raw.startsWith("{") || raw.startsWith("[")) body = JSON.parse(raw) as Record<string, unknown>;
  return { status: response.status, body, raw };
}
