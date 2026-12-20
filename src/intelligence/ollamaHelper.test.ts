import assert from "node:assert/strict";
import testCase from "node:test";
import { createOllamaHelperInferencePort } from "./ollamaHelper.js";
import type { OllamaPost } from "../providers/ollamaChat.js";

testCase("Ollama helper adapter sends bounded non-streaming JSON generation requests", async () => {
  let captured: unknown;
  let timeout = 0;
  const expectedOutput = JSON.stringify({ cases: [] });
  const post: OllamaPost = async (_url, payload, timeoutMs) => {
    captured = payload;
    timeout = timeoutMs;
    return { status: 200, body: JSON.stringify({ response: expectedOutput }) };
  };
  const port = createOllamaHelperInferencePort({ endpoint: "http://192.168.1.20:11434/", post });
  const output = await port.generate({
    modelId: "qwen2.5-coder:1.5b",
    system: "bounded",
    prompt: "generate cases",
    format: "json",
    maxOutputTokens: 500,
    timeoutMs: 12000
  });
  assert.equal(output, expectedOutput);
  assert.equal(timeout, 12000);
  assert.deepEqual(captured, {
    model: "qwen2.5-coder:1.5b",
    system: "bounded",
    prompt: "generate cases",
    format: "json",
    stream: false,
    options: { temperature: 0, num_predict: 500, num_ctx: 2048 }
  });
});

testCase("Ollama helper adapter restricts endpoints to loopback or private LAN", () => {
  assert.throws(() => createOllamaHelperInferencePort({ endpoint: "https://127.0.0.1:11434" }), /loopback or private-LAN/);
  assert.throws(() => createOllamaHelperInferencePort({ endpoint: "http://example.com:11434" }), /loopback or private-LAN/);
  assert.throws(() => createOllamaHelperInferencePort({ endpoint: "http://192.168.1.20:11434/api" }), /base URL/);
  assert.doesNotThrow(() => createOllamaHelperInferencePort({ endpoint: "http://127.0.0.1:11434" }));
});

testCase("Ollama helper adapter rejects error status and malformed response envelopes", async () => {
  const failed = createOllamaHelperInferencePort({
    endpoint: "http://127.0.0.1:11434",
    post: async () => ({ status: 503, body: "{}" })
  });
  await assert.rejects(failed.generate({
    modelId: "qwen2.5-coder:1.5b", system: "bounded", prompt: "prompt",
    format: "json", maxOutputTokens: 50, timeoutMs: 1000
  }), /HTTP 503/);
  const malformed = createOllamaHelperInferencePort({
    endpoint: "http://127.0.0.1:11434",
    post: async () => ({ status: 200, body: "{bad" })
  });
  await assert.rejects(malformed.generate({
    modelId: "qwen2.5-coder:1.5b", system: "bounded", prompt: "prompt",
    format: "json", maxOutputTokens: 50, timeoutMs: 1000
  }), /invalid response envelope/);
});
