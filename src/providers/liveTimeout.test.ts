import assert from "node:assert/strict";
import test from "node:test";
import { LiveProvider } from "./liveProvider.js";

test("a caller abort is reported as aborted rather than timed out", async () => {
  const provider = new LiveProvider({
    kind: "openai",
    apiKey: "sk-test",
    modelName: "gpt-test",
    agentId: "gpt",
    timeoutMs: 5_000,
    fetchImpl: hangingFetch()
  });
  const controller = new AbortController();
  const pending = provider.respond("return the finding", controller.signal);
  controller.abort();
  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /aborted/i);
    assert.doesNotMatch(error.message, /timed out/i);
    return true;
  });
});

test("a stalled live call fails with the provider timeout", async () => {
  const provider = new LiveProvider({
    kind: "openai",
    apiKey: "sk-test",
    modelName: "gpt-test",
    agentId: "gpt",
    timeoutMs: 40,
    fetchImpl: hangingFetch()
  });
  await assert.rejects(provider.respond("return the finding"), /timed out/i);
});

test("aborting one live provider does not reject another", async () => {
  let settleB: (value: Response) => void = () => undefined;
  const providerA = new LiveProvider({
    kind: "openai",
    apiKey: "sk-a",
    modelName: "gpt-a",
    agentId: "gpt",
    timeoutMs: 5_000,
    fetchImpl: hangingFetch()
  });
  const providerB = new LiveProvider({
    kind: "anthropic",
    apiKey: "sk-b",
    modelName: "claude-b",
    agentId: "claude",
    timeoutMs: 5_000,
    fetchImpl: () => new Promise<Response>((resolve) => {
      settleB = resolve;
    })
  });
  const controllerA = new AbortController();
  const controllerB = new AbortController();
  const pendingA = providerA.respond("a", controllerA.signal);
  const pendingB = providerB.respond("b", controllerB.signal);
  let settledB = false;
  pendingB.then(() => {
    settledB = true;
  }, () => {
    settledB = true;
  });
  controllerA.abort();
  await assert.rejects(pendingA, /aborted/i);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(settledB, false);
  assert.equal(controllerB.signal.aborted, false);
  settleB(new Response(JSON.stringify({
    content: [{ type: "text", text: "{\"ok\":true}" }]
  }), { status: 200 }));
  assert.equal(await pendingB, "{\"ok\":true}");
});

function hangingFetch(): typeof fetch {
  return ((_input: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) {
      reject(new Error("missing signal"));
      return;
    }
    const fail = () => reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
    if (signal.aborted) {
      fail();
      return;
    }
    signal.addEventListener("abort", fail, { once: true });
  })) as typeof fetch;
}
