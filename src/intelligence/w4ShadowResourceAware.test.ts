import test from "node:test";
import assert from "node:assert/strict";
import {
  createResourceAwareOllamaProvider,
  validatePrivateOllamaUrl,
  W4_RESOURCE_AWARE_PROFILE,
  W4_RESOURCE_AWARE_MODELS
} from "./w4ShadowResourceAware.js";

test("resource-aware profile uses bounded context/output and unloads every model after each call", async () => {
  let request: Record<string, unknown> | undefined;
  const provider = createResourceAwareOllamaProvider({
    seatId: "gpt",
    baseUrl: "http://192.168.1.2:11434",
    fetchImpl: async (_url, init) => {
      request = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ message: { content: '{"summary":"ok","findings":["one"],"challenges":[],"uncertainty":[]}' } }), { status: 200 });
    }
  });
  const result = await provider.respond("test prompt");
  assert.match(result, /"summary":"ok"/);
  assert.equal(request?.model, W4_RESOURCE_AWARE_MODELS.gpt);
  assert.equal(request?.keep_alive, 0);
  assert.equal((request?.format as Record<string, unknown>).type, "object");
  assert.deepEqual((request?.format as Record<string, unknown>).required, ["summary", "findings", "challenges", "uncertainty"]);
  assert.equal((request?.options as Record<string, unknown>).num_ctx, 2048);
  assert.equal((request?.options as Record<string, unknown>).num_predict, 256);
  assert.equal((request?.options as Record<string, unknown>).temperature, 0.1);
  assert.equal(provider.providerName, "ollama-resource-aware-shadow");
  assert.equal(W4_RESOURCE_AWARE_PROFILE.maxTotalDurationMs, 600_000);
});

test("resource-aware providers fail closed on HTTP errors and malformed response envelopes", async () => {
  const failed = createResourceAwareOllamaProvider({
    seatId: "claude",
    baseUrl: "http://127.0.0.1:11434",
    fetchImpl: async () => new Response("unavailable", { status: 503 })
  });
  await assert.rejects(() => failed.respond("test"), /HTTP 503/);
  const malformed = createResourceAwareOllamaProvider({
    seatId: "grok",
    baseUrl: "http://127.0.0.1:11434",
    fetchImpl: async () => new Response(JSON.stringify({ response: "not a chat envelope" }), { status: 200 })
  });
  await assert.rejects(() => malformed.respond("test"), /invalid chat response/);
});

test("resource-aware endpoint accepts loopback/private LAN only", () => {
  assert.equal(validatePrivateOllamaUrl("http://192.168.1.2:11434"), "http://192.168.1.2:11434");
  assert.equal(validatePrivateOllamaUrl("http://127.0.0.1:11434"), "http://127.0.0.1:11434");
  assert.throws(() => validatePrivateOllamaUrl("https://example.com"), /private-LAN origin/);
  assert.throws(() => validatePrivateOllamaUrl("http://192.168.1.2:11434/admin"), /private-LAN origin/);
  assert.throws(() => validatePrivateOllamaUrl("http://user:pass@192.168.1.2:11434"), /private-LAN origin/);
});
