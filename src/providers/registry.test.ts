import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createBoundProviders, providerModeFor, readRuntimeConfig } from "./index.js";
import { discoverProviderModels, ProviderRegistry } from "./registry.js";
import { SeatBindingStore } from "./seatBindings.js";

test("provider credentials persist encrypted and are never included in public details", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "coe-provider-registry-"));
  const secret = "test-only-encryption-secret-that-is-long-enough";
  const runtime = runtimeConfig();
  try {
    const registry = new ProviderRegistry(dir, secret);
    await registry.initialize();
    await registry.save("openai", { apiKey: "sk-test-secret" });

    const disk = await readFile(path.join(dir, "registry.json"), "utf8");
    assert.equal(disk.includes("sk-test-secret"), false);
    assert.equal(JSON.stringify(registry.list(runtime)).includes("sk-test-secret"), false);
    await registry.updateModels("openai", ["model-a"]);

    const reloaded = new ProviderRegistry(dir, secret);
    await reloaded.initialize();
    assert.equal(reloaded.get("openai", runtime).apiKey, "sk-test-secret");
    assert.equal(reloaded.list(runtime).find((item) => item.providerId === "openai")?.credentialSource, "saved");
    assert.equal(reloaded.list(runtime).find((item) => item.providerId === "openai")?.connectionStatus, "connected");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("saving provider keys requires a server encryption secret", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "coe-provider-registry-"));
  try {
    const registry = new ProviderRegistry(dir, undefined);
    await registry.initialize();
    await assert.rejects(registry.save("anthropic", { apiKey: "sk-test-secret" }), /COE_CREDENTIAL_ENCRYPTION_KEY/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("provider model discovery returns IDs without including response errors", async () => {
  let authorization = "";
  const models = await discoverProviderModels("openai", "https://provider.test/v1", "sk-private", async (_input, init) => {
    authorization = new Headers(init?.headers).get("authorization") ?? "";
    return new Response(JSON.stringify({ data: [{ id: "model-a" }, { id: "model-b" }] }), { status: 200 });
  });
  assert.equal(authorization, "Bearer sk-private");
  assert.deepEqual(models, ["model-a", "model-b"]);
});

test("seat assignments persist independently of provider credentials", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "coe-seat-bindings-"));
  const bindings = [
    { seatId: "gpt", providerId: "openai", modelId: "model-a" },
    { seatId: "claude", providerId: "anthropic", modelId: "model-b" },
    { seatId: "grok", providerId: "xai", modelId: "model-c" }
  ] as const;
  try {
    const store = new SeatBindingStore(dir);
    await store.initialize();
    await store.save([...bindings]);

    const reloaded = new SeatBindingStore(dir);
    await reloaded.initialize();
    assert.deepEqual(reloaded.getBindings(), bindings);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("saved per-seat Ollama models become the runtime Council providers", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "coe-bound-providers-"));
  try {
    const registry = new ProviderRegistry(dir, undefined);
    await registry.initialize();
    await registry.save("ollama", { endpoint: "http://localhost:11434" });
    const providers = createBoundProviders(readRuntimeConfig(), registry, [
      { seatId: "gpt", providerId: "ollama", modelId: "strategy-model" },
      { seatId: "claude", providerId: "ollama", modelId: "analysis-model" },
      { seatId: "grok", providerId: "ollama", modelId: "challenge-model" }
    ]);

    assert.equal(providerModeFor(providers), "ollama");
    assert.deepEqual(providers.map(({ agentId, providerName, modelName }) => ({
      agentId, providerName, modelName
    })), [
      { agentId: "gpt", providerName: "ollama", modelName: "strategy-model" },
      { agentId: "claude", providerName: "ollama", modelName: "analysis-model" },
      { agentId: "grok", providerName: "ollama", modelName: "challenge-model" }
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function runtimeConfig() {
  return {
    openAiKey: undefined,
    anthropicKey: undefined,
    xAiKey: undefined,
    ollamaUrl: "http://localhost:11434",
    openAiModel: "gpt-default",
    anthropicModel: "claude-default",
    xAiModel: "grok-default"
  };
}
