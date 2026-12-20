import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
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
import { ProviderRegistry } from "../providers/registry.js";
import { SeatBindingStore } from "../providers/seatBindings.js";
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
  service.watchRuns(runs);
  const evals = new EvalService(council, config, new EvalStore(path.join(dir, "evals")));
  const providerRegistry = new ProviderRegistry(path.join(dir, "providers"), "test-encryption-key-material-32-bytes-minimum");
  await providerRegistry.initialize();
  await providerRegistry.save("openai", { apiKey: "sk-http-test-secret" });
  await providerRegistry.updateModels("openai", ["test-model"]);
  const seatBindings = new SeatBindingStore(path.join(dir, "settings"));
  await seatBindings.initialize();
  const server = http.createServer(createApp({
    council,
    store: runs,
    config,
    evals,
    conversations: service,
    providerRegistry,
    seatBindings
  }));

  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing port");
    const base = `http://127.0.0.1:${address.port}`;

    const listedProviders = await request(base, "/api/providers");
    assert.equal(listedProviders.status, 200);
    assert.equal(listedProviders.raw.includes("sk-http-test-secret"), false);
    assert.equal(listedProviders.raw.includes("test-model"), true);
    const providerIds = (listedProviders.body as { providers: Array<{ providerId: string }> }).providers.map((provider) => provider.providerId);
    assert.equal(providerIds.includes("groq"), true);
    assert.equal(providerIds.includes("nvidia"), true);
    assert.equal(providerIds.includes("openrouter"), true);

    const savedGroq = await request(base, "/api/providers/groq", {
      method: "POST",
      body: { apiKey: "gsk-http-test-secret" }
    });
    assert.equal(savedGroq.status, 200);
    assert.equal(savedGroq.raw.includes("gsk-http-test-secret"), false);

    const savedNvidia = await request(base, "/api/providers/nvidia", {
      method: "POST",
      body: { apiKey: "nvapi-http-test-secret" }
    });
    assert.equal(savedNvidia.status, 200);
    assert.equal(savedNvidia.raw.includes("nvapi-http-test-secret"), false);

    const savedOpenRouter = await request(base, "/api/providers/openrouter", {
      method: "POST",
      body: { apiKey: "sk-or-http-test-secret" }
    });
    assert.equal(savedOpenRouter.status, 200);
    assert.equal(savedOpenRouter.raw.includes("sk-or-http-test-secret"), false);

    const savedSeats = await request(base, "/api/seats", {
      method: "PUT",
      body: {
        bindings: ["gpt", "claude", "grok"].map((seatId) => ({
          seatId,
          providerId: "openai",
          modelId: "test-model"
        }))
      }
    });
    assert.equal(savedSeats.status, 200);
    assert.equal(seatBindings.getBindings().length, 3);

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
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

function turnStatus(body: Record<string, unknown>): string {
  const turn = body.turn as { status?: string } | undefined;
  return turn?.status ?? "";
}

async function request(base: string, pathname: string, init: { method?: string; body?: unknown } = {}) {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = {};
  if (init.body) headers["Content-Type"] = "application/json";
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    headers.Origin = new URL(base).origin;
    headers["X-COE-CSRF"] = "1";
  }
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: init.body ? JSON.stringify(init.body) : undefined
  });
  const raw = await response.text();
  let body: Record<string, unknown> = {};
  if (raw.startsWith("{") || raw.startsWith("[")) body = JSON.parse(raw) as Record<string, unknown>;
  return { status: response.status, body, raw };
}
