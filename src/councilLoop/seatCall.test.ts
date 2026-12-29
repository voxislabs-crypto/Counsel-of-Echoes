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
