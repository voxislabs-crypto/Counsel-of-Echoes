import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createBoundProviders, providerModeFor, readRuntimeConfig } from "./index.js";
import { discoverProviderModels, ProviderRegistry, providerIds, testCloudflareConnection } from "./registry.js";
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

test("Groq model discovery uses the OpenAI-compatible catalog and bearer credential", async () => {
  let requestedUrl = "";
  let authorization = "";
  const models = await discoverProviderModels("groq", "https://api.groq.com/openai/v1", "gsk-private", async (input, init) => {
    requestedUrl = String(input);
    authorization = new Headers(init?.headers).get("authorization") ?? "";
    return new Response(JSON.stringify({ data: [{ id: "openai/gpt-oss-120b" }] }), { status: 200 });
  });
  assert.equal(requestedUrl, "https://api.groq.com/openai/v1/models");
  assert.equal(authorization, "Bearer gsk-private");
  assert.deepEqual(models, ["openai/gpt-oss-120b"]);
});

test("NVIDIA NIM and OpenRouter model discovery use their configured endpoints and bearer keys", async () => {
  const cases = [
    { provider: "nvidia" as const, endpoint: "https://integrate.api.nvidia.com/v1", key: "nvapi-private", model: "nvidia/nemotron-nano-9b-v2" },
    { provider: "openrouter" as const, endpoint: "https://openrouter.ai/api/v1", key: "sk-or-private", model: "openrouter/auto" }
  ];
  for (const item of cases) {
    let requestedUrl = "";
    let authorization = "";
    const models = await discoverProviderModels(item.provider, item.endpoint, item.key, async (input, init) => {
      requestedUrl = String(input);
      authorization = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(JSON.stringify({ data: [{ id: item.model }] }), { status: 200 });
    });
    assert.equal(requestedUrl, `${item.endpoint}/models`);
    assert.equal(authorization, `Bearer ${item.key}`);
    assert.deepEqual(models, [item.model]);
  }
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

test("saved Groq credentials can back a configured Council seat", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "coe-groq-seat-"));
  try {
    const registry = new ProviderRegistry(dir, "test-only-encryption-secret-that-is-long-enough");
    await registry.initialize();
    await registry.save("groq", { apiKey: "gsk-test-key" });
    await registry.save("openai", { apiKey: "sk-test-key" });
    await registry.save("xai", { apiKey: "xai-test-key" });
    await registry.updateModels("groq", ["openai/gpt-oss-120b"]);
    const providers = createBoundProviders(readRuntimeConfig(), registry, [
      { seatId: "gpt", providerId: "groq", modelId: "openai/gpt-oss-120b" },
      { seatId: "claude", providerId: "openai", modelId: "gpt-test" },
      { seatId: "grok", providerId: "xai", modelId: "grok-test" }
    ]);
    assert.equal(providers.find((provider) => provider.agentId === "gpt")?.providerName, "groq");
    assert.equal(providers.find((provider) => provider.agentId === "gpt")?.modelName, "openai/gpt-oss-120b");
    assert.equal(providers.find((provider) => provider.agentId === "gpt")?.endpoint, "https://api.groq.com/openai/v1");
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

test("Cohere and Cloudflare are registered and can back Council seats", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "coe-compatible-providers-"));
  try {
    const registry = new ProviderRegistry(dir, "test-only-encryption-secret-that-is-long-enough");
    await registry.initialize();
    const runtime = readRuntimeConfig();
    const available = registry.list(runtime);
    assert.ok(providerIds.includes("cohere"));
    assert.ok(providerIds.includes("cloudflare"));
    assert.equal(available.find((item) => item.providerId === "cohere")?.endpoint, "https://api.cohere.ai/compatibility/v1");
    assert.equal(available.find((item) => item.providerId === "cohere")?.models[0], "command-a-plus-05-2026");
    assert.equal(available.find((item) => item.providerId === "cloudflare")?.models[0], "@cf/zai-org/glm-4.7-flash");

    await registry.save("cohere", { apiKey: "cohere-test-key" });
    await registry.save("cloudflare", {
      apiKey: "cloudflare-test-token",
      endpoint: "https://api.cloudflare.com/client/v4/accounts/test-account/ai/v1"
    });
    await registry.save("groq", { apiKey: "groq-test-key" });
    await registry.updateModels("cohere", ["command-a-plus-05-2026"]);
    await registry.updateModels("cloudflare", ["@cf/zai-org/glm-4.7-flash"]);
    await registry.updateModels("groq", ["openai/gpt-oss-120b"]);

    const providers = createBoundProviders(runtime, registry, [
      { seatId: "gpt", providerId: "cohere", modelId: "command-a-plus-05-2026" },
      { seatId: "claude", providerId: "cloudflare", modelId: "@cf/zai-org/glm-4.7-flash" },
      { seatId: "grok", providerId: "groq", modelId: "openai/gpt-oss-120b" }
    ]);
    assert.equal(providers.find((provider) => provider.agentId === "gpt")?.providerName, "cohere");
    assert.equal(providers.find((provider) => provider.agentId === "claude")?.endpoint, "https://api.cloudflare.com/client/v4/accounts/test-account/ai/v1");
    assert.equal(providers.find((provider) => provider.agentId === "claude")?.modelName, "@cf/zai-org/glm-4.7-flash");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Cohere model discovery accepts the provider models response shape", async () => {
  const models = await discoverProviderModels("cohere", "https://api.cohere.ai/compatibility/v1", "cohere-test-key", async () => {
    return new Response(JSON.stringify({ models: [{ name: "command-a-plus-05-2026" }] }), { status: 200 });
  });
  assert.deepEqual(models, ["command-a-plus-05-2026"]);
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


test("Cloudflare connection test uses chat completions instead of unsupported model discovery", async () => {
  let requestedUrl = ""; let requestBody: Record<string, unknown> = {}; let authorization = "";
  await testCloudflareConnection("https://api.cloudflare.com/client/v4/accounts/test-account/ai/v1", "cf-test-token", "@cf/zai-org/glm-4.7-flash", async (input, init) => {
    requestedUrl = String(input); authorization = new Headers(init?.headers).get("authorization") ?? ""; requestBody = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ id: "chatcmpl-test", choices: [{ message: { role: "assistant", content: "OK" } }] }), { status: 200 });
  });
  assert.equal(requestedUrl, "https://api.cloudflare.com/client/v4/accounts/test-account/ai/v1/chat/completions");
  assert.equal(authorization, "Bearer cf-test-token"); assert.equal(requestBody.model, "@cf/zai-org/glm-4.7-flash"); assert.equal(requestBody.stream, false);
});

test("Cloudflare connection test surfaces HTTP status without exposing credentials", async () => {
  await assert.rejects(testCloudflareConnection("https://api.cloudflare.com/client/v4/accounts/test-account/ai/v1", "cf-secret-token", "@cf/zai-org/glm-4.7-flash", async () => new Response(JSON.stringify({ errors: [{ message: "unauthorized" }] }), { status: 401 })), /HTTP 401/);
});
