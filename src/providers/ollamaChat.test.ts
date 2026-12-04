import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { OLLAMA_CHAT_TIMEOUT_MS, postOllamaJson, requestOllamaChat } from "./ollamaChat.js";

const endpoint = "http://127.0.0.1:9/api/chat";

test("a transient fetch failure is retried once and then recovers", async () => {
  let calls = 0;
  const content = await requestOllamaChat(endpoint, { model: "qwen2.5:7b" }, async (_url, _payload, timeoutMs) => {
    assert.equal(timeoutMs, OLLAMA_CHAT_TIMEOUT_MS);
    calls += 1;
    if (calls === 1) throw new TypeError("fetch failed");
    return { status: 200, body: JSON.stringify({ message: { content: "{\"ok\":true}" } }) };
  });

  assert.equal(calls, 2);
  assert.equal(content, "{\"ok\":true}");
});

test("a hard fetch failure stays a fetch error and does not look like a schema failure", async () => {
  let calls = 0;

  await assert.rejects(
    () => requestOllamaChat(endpoint, { model: "qwen2.5:7b" }, async () => {
      calls += 1;
      throw Object.assign(new TypeError("fetch failed"), {
        cause: { code: "UND_ERR_HEADERS_TIMEOUT", message: "Headers Timeout Error" }
      });
    }),
    (error: unknown) => {
      assert.equal(calls, 2);
      assert.ok(error instanceof Error);
      assert.equal(error.message, `fetch timed out after ${OLLAMA_CHAT_TIMEOUT_MS / 1000}s`);
      assert.doesNotMatch(error.message, /on the first attempt/);
      assert.doesNotMatch(error.message, /claims/);
      return true;
    }
  );
});

test("an HTTP failure is not retried", async () => {
  let calls = 0;

  await assert.rejects(
    () => requestOllamaChat(endpoint, { model: "qwen2.5:7b" }, async () => {
      calls += 1;
      return { status: 500, body: "nope" };
    }),
    /ollama request failed with 500/
  );
  assert.equal(calls, 1);
});

test("an already aborted caller does not post or retry", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  await assert.rejects(
    () => requestOllamaChat(endpoint, { model: "qwen2.5:7b" }, async () => {
      calls += 1;
      return { status: 200, body: JSON.stringify({ message: { content: "{\"ok\":true}" } }) };
    }, controller.signal),
    (error: unknown) => {
      assert.equal(calls, 0);
      assert.ok(error instanceof Error);
      assert.equal(error.name, "AbortError");
      assert.doesNotMatch(error.message, /timed out after 600/);
      return true;
    }
  );
});

test("a caller abort is not retried or rewritten as the chat timeout", async () => {
  let calls = 0;
  const controller = new AbortController();
  await assert.rejects(
    () => requestOllamaChat(endpoint, { model: "qwen2.5:7b" }, async () => {
      calls += 1;
      controller.abort();
      const error = new Error("ollama request aborted");
      error.name = "AbortError";
      throw error;
    }, controller.signal),
    (error: unknown) => {
      assert.equal(calls, 1);
      assert.ok(error instanceof Error);
      assert.equal(error.name, "AbortError");
      assert.equal(error.message, "ollama request aborted");
      return true;
    }
  );
});

test("aborting one ollama request leaves the next request able to complete", async () => {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { model?: string };
      if (payload.model === "hold") return;
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ message: { content: "{\"ok\":true}" } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;
  const url = `http://127.0.0.1:${port}/api/chat`;
  try {
    const controller = new AbortController();
    const hanging = postOllamaJson(url, { model: "hold" }, 5_000, controller.signal);
    controller.abort();
    await assert.rejects(hanging, (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.name, "AbortError");
      return true;
    });
    const completed = await postOllamaJson(url, { model: "ok" }, 5_000);
    assert.equal(completed.status, 200);
    const parsed = JSON.parse(completed.body) as { message?: { content?: string } };
    assert.equal(parsed.message?.content, "{\"ok\":true}");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
