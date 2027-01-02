import assert from "node:assert/strict";
import test from "node:test";
import { createSeatSpeaker } from "./seatCall.js";
import type { RuntimeConfig } from "../providers/index.js";
import type { ProviderRegistry } from "../providers/registry.js";
import type { SeatBinding } from "../providers/seatBindings.js";

const bindings: SeatBinding[] = [
  { seatId: "gpt", providerId: "openrouter", modelId: "test/model-a" },
  { seatId: "claude", providerId: "openrouter", modelId: "test/model-b" },
  { seatId: "grok", providerId: "openrouter", modelId: "test/model-c" },
  { seatId: "judge", providerId: "openrouter", modelId: "test/judge-model" }
];

function speaker(fetchImpl: typeof fetch) {
  const registry = {
    get: () => ({ enabled: true, endpoint: "https://provider.test/v1", apiKey: "test-key" })
  } as unknown as ProviderRegistry;
  return createSeatSpeaker({} as RuntimeConfig, registry, bindings, fetchImpl);
}

test("each CouncilLoop seat reaches its immutable provider and model assignment", async () => {
  const assigned: SeatBinding[] = [
    { seatId: "gpt", providerId: "xai", modelId: "xai/architect-model" },
    { seatId: "claude", providerId: "anthropic", modelId: "anthropic/contrarian-model" },
    { seatId: "grok", providerId: "groq", modelId: "groq/catalyst-model" },
    { seatId: "judge", providerId: "openai", modelId: "openai/judge-model" }
  ];
  const endpoints: Record<string, string> = {
    xai: "https://xai.test/v1",
    anthropic: "https://anthropic.test/v1",
    groq: "https://groq.test/v1",
    openai: "https://openai.test/v1"
  };
  const requests: Array<{ url: string; provider: string; model: string }> = [];
  const registry = {
    get: (providerId: string) => ({
      enabled: true,
      endpoint: endpoints[providerId],
      apiKey: `key-${providerId}`
    })
  } as unknown as ProviderRegistry;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const provider = Object.keys(endpoints).find((key) => url.startsWith(endpoints[key]!))!;
    const body = JSON.parse(String(init?.body)) as { model: string };
    requests.push({ url, provider, model: body.model });
    return provider === "anthropic"
      ? new Response(JSON.stringify({ content: [{ type: "text", text: "contrarian response" }] }), { status: 200 })
      : new Response(JSON.stringify({ choices: [{ message: { content: `${provider} response` } }] }), { status: 200 });
  };
  const seats = createSeatSpeaker({} as RuntimeConfig, registry, assigned, fetchImpl);
  assert.deepEqual(seats.providerAssignments, [
    { seatId: "architect", providerId: "xai", modelId: "xai/architect-model" },
    { seatId: "contrarian", providerId: "anthropic", modelId: "anthropic/contrarian-model" },
    { seatId: "catalyst", providerId: "groq", modelId: "groq/catalyst-model" },
    { seatId: "judge", providerId: "openai", modelId: "openai/judge-model" }
  ]);

  const results = await Promise.all([
    seats.complete("model_a", "Architect task"),
    seats.complete("model_b", "Contrarian task"),
    seats.complete("model_c", "Catalyst task"),
    seats.judge!("Judge task")
  ]);
  assert.deepEqual(results, ["xai response", "contrarian response", "groq response", "openai response"]);
  assert.deepEqual(requests.map(({ provider, model }) => ({ provider, model })).sort((a, b) => a.provider.localeCompare(b.provider)), [
    { provider: "anthropic", model: "anthropic/contrarian-model" },
    { provider: "groq", model: "groq/catalyst-model" },
    { provider: "openai", model: "openai/judge-model" },
    { provider: "xai", model: "xai/architect-model" }
  ]);
});

function streamResponse(text = "STREAM_OK"): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    }
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

test("Council speaker requires an enabled, credentialed Judge provider binding", () => {
  const registry = {
    get: (_providerId: string) => ({ enabled: true, endpoint: "https://provider.test/v1", apiKey: "test-key" })
  } as unknown as ProviderRegistry;
  assert.throws(
    () => createSeatSpeaker({} as RuntimeConfig, registry, bindings.filter((binding) => binding.seatId !== "judge")),
    /mandatory supervisory seat/
  );
  const disabledRegistry = {
    get: () => ({ enabled: false, endpoint: "https://provider.test/v1", apiKey: "test-key" })
  } as unknown as ProviderRegistry;
  assert.throws(
    () => createSeatSpeaker({} as RuntimeConfig, disabledRegistry, bindings),
    /Judge provider openrouter is disabled/
  );
  const uncredentialedRegistry = {
    get: () => ({ enabled: true, endpoint: "https://provider.test/v1" })
  } as unknown as ProviderRegistry;
  assert.throws(
    () => createSeatSpeaker({} as RuntimeConfig, uncredentialedRegistry, bindings),
    /has no configured credential/
  );
});

test("Council live streams cap concurrent provider streams at two", async () => {
  let active = 0;
  let maximumActive = 0;
  const fetchImpl: typeof fetch = async () => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "STREAM_OK" } }] })}\n\n`));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
        active -= 1;
      },
      cancel() { active -= 1; }
    });
    return new Response(body, { status: 200 });
  };
  const seats = speaker(fetchImpl);
  const results = await Promise.all((["model_a", "model_b", "model_c"] as const).map((seat) =>
    seats.stream!(seat, "Say STREAM_OK", () => undefined, new AbortController().signal)
  ));
  assert.deepEqual(results, ["STREAM_OK", "STREAM_OK", "STREAM_OK"]);
  assert.equal(maximumActive, 2);
});

test("Council stream retries a connection-establishment failure before receiving headers", async () => {
  let attempts = 0;
  const fetchImpl: typeof fetch = async () => {
    attempts += 1;
    if (attempts === 1) {
      const cause = Object.assign(new Error("Connect Timeout Error"), { code: "UND_ERR_CONNECT_TIMEOUT" });
      throw new TypeError("fetch failed", { cause });
    }
    return streamResponse();
  };
  const seats = speaker(fetchImpl);
  const result = await seats.stream!("model_a", "Say STREAM_OK", () => undefined, new AbortController().signal);
  assert.equal(result, "STREAM_OK");
  assert.equal(attempts, 2);
});

test("Council stream retries a reset that arrives before any tokens", async () => {
  let attempts = 0;
  const fetchImpl: typeof fetch = async () => {
    attempts += 1;
    if (attempts === 1) {
      const cause = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new TypeError("terminated", { cause }));
        }
      });
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }
    return streamResponse();
  };
  const seats = speaker(fetchImpl);
  const result = await seats.stream!("model_c", "Say STREAM_OK", () => undefined, new AbortController().signal);
  assert.equal(result, "STREAM_OK");
  assert.equal(attempts, 2);
});

test("Council stream does not retry a reset after tokens have already arrived", async () => {
  let attempts = 0;
  const fetchImpl: typeof fetch = async () => {
    attempts += 1;
    const cause = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    const encoder = new TextEncoder();
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "PARTIAL" } }] })}\n\n`));
          return;
        }
        controller.error(new TypeError("terminated", { cause }));
      }
    });
    return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
  const seats = speaker(fetchImpl);
  await assert.rejects(
    seats.stream!("model_c", "Say STREAM_OK", () => undefined, new AbortController().signal),
    /terminated/
  );
  assert.equal(attempts, 1);
});

test("Council stream does not retry an HTTP authentication failure", async () => {
  let attempts = 0;
  const fetchImpl: typeof fetch = async () => {
    attempts += 1;
    return new Response("unauthorized", { status: 401 });
  };
  const seats = speaker(fetchImpl);
  await assert.rejects(
    seats.stream!("model_a", "Say STREAM_OK", () => undefined, new AbortController().signal),
    /request failed with 401/
  );
  assert.equal(attempts, 1);
});

test("Council stream preserves structured provider error details instead of [object Object]", async () => {
  const encoder = new TextEncoder();
  const providerError = { type: "invalid_request_error", code: "model_not_available", message: "The requested model is unavailable." };
  const fetchImpl: typeof fetch = async () => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: providerError })}\n\n`));
      controller.close();
    }
  }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
  const seats = speaker(fetchImpl);
  await assert.rejects(
    seats.stream!("model_b", "Say STREAM_OK", () => undefined, new AbortController().signal),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /invalid_request_error/);
      assert.match(error.message, /model_not_available/);
      assert.match(error.message, /The requested model is unavailable/);
      assert.doesNotMatch(error.message, /\\[object Object\\]/);
      return true;
    }
  );
});
