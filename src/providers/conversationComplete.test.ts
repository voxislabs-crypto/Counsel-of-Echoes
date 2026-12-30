import assert from "node:assert/strict";
import test from "node:test";
import { readRuntimeConfig } from "./index.js";
import {
  createConversationCompleter,
  createOllamaConversationCompleter
} from "./conversationComplete.js";
import { OLLAMA_CONVERSATION_MODEL } from "./ollamaProvider.js";

test("mock conversation does not call the network", async () => {
  const completer = createConversationCompleter({
    ...readRuntimeConfig(),
    providerMode: "mock"
  }, {
    fetchImpl: async () => {
      throw new Error("fetch called");
    }
  });

  const text = await completer.complete({
    system: "You are Council of Echoes in conversation.",
    messages: [{ role: "user", content: "What do you think about this architecture?" }]
  });
  assert.match(text, /architecture/);
  assert.equal(completer.mode, "mock");
});

test("ollama conversation uses one local model and plain text", async () => {
  let payload: Record<string, unknown> | undefined;
  let endpoint = "";
  const completer = createOllamaConversationCompleter("http://127.0.0.1:11434", async (url, body) => {
    endpoint = url;
    payload = body as Record<string, unknown>;
    return { status: 200, body: JSON.stringify({ message: { content: "A single reply." } }) };
  });

  const text = await completer.complete({
    system: "You are Council of Echoes in conversation.",
    messages: [{ role: "user", content: "Keep this conversational." }]
  });
  assert.equal(text, "A single reply.");
  assert.equal(endpoint, "http://127.0.0.1:11434/api/chat");
  assert.equal(payload?.model, OLLAMA_CONVERSATION_MODEL);
  assert.equal(payload?.format, undefined);
  const messages = payload?.messages as Array<{ role: string }>;
  assert.equal(messages[0]?.role, "system");
  assert.equal(messages[1]?.role, "user");
});

test("live conversation fails closed without credentials and sends a message list when configured", async () => {
  const base = readRuntimeConfig();
  assert.throws(() => createConversationCompleter({
    ...base,
    providerMode: "live",
    openAiKey: undefined,
    anthropicKey: undefined,
    xAiKey: undefined
  }), /credentials are missing/);

  let body: Record<string, unknown> | undefined;
  const live = createConversationCompleter({
    ...base,
    providerMode: "live",
    openAiKey: "test-key",
    anthropicKey: undefined,
    xAiKey: undefined
  }, {
    fetchImpl: async (_url, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({
        choices: [{ message: { content: "Live reply." } }]
      }), { status: 200 });
    }
  });

  assert.equal(await live.complete({
    system: "You are Council of Echoes in conversation.",
    messages: [{ role: "user", content: "Hello from the thread." }]
  }), "Live reply.");
  assert.equal(body?.response_format, undefined);
  const messages = body?.messages as Array<{ role: string; content: string }>;
  assert.deepEqual(messages.map((message) => message.role), ["system", "user"]);
});
