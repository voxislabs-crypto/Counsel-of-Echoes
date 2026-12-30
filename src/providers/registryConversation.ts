import type { RuntimeConfig } from "./index.js";
import { requestOllamaChat } from "./ollamaChat.js";
import type { ProviderRegistry } from "./registry.js";
import type { SeatBinding } from "./seatBindings.js";
import {
  createMockConversationCompleter,
  type ConversationCompleter,
  type ConversationCompletion
} from "./conversationComplete.js";

const TIMEOUT_MS = 120_000;

export function createRegistryConversationCompleter(
  config: RuntimeConfig,
  registry: ProviderRegistry,
  bindings: SeatBinding[],
  fetchImpl: typeof fetch = fetch
): ConversationCompleter {
  const binding = bindings.find((item) => item.seatId === "gpt");
  if (!binding) {
    if (config.providerMode === "mock") return createMockConversationCompleter();
    throw new Error("Assign a provider and model to Architect before starting a conversation.");
  }
  const provider = registry.get(binding.providerId, config);
  if (!provider.enabled) throw new Error(`${binding.providerId} is disabled.`);
  if (binding.providerId !== "ollama" && !provider.apiKey) {
    throw new Error(`${binding.providerId} has no configured API key.`);
  }

  return {
    providerName: binding.providerId,
    modelName: binding.modelId,
    mode: binding.providerId === "ollama" ? "ollama" : "live",
    async complete(input: ConversationCompletion): Promise<string> {
      return streamRegistryCompletion(binding, provider, fetchImpl, input, () => undefined, false);
    },
    async stream(input: ConversationCompletion, onToken: (token: string) => void): Promise<string> {
      return streamRegistryCompletion(binding, provider, fetchImpl, input, onToken, true);
    }
  };
}

async function streamRegistryCompletion(
  binding: SeatBinding,
  provider: { endpoint: string; apiKey?: string; enabled: boolean },
  fetchImpl: typeof fetch,
  input: ConversationCompletion,
  onToken: (token: string) => void,
  streaming: boolean
): Promise<string> {
  const base = provider.endpoint.replace(/\/$/, "");
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const isOllama = binding.providerId === "ollama";
  const anthropic = binding.providerId === "anthropic";
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (anthropic) {
    headers["x-api-key"] = provider.apiKey!;
    headers["anthropic-version"] = "2023-06-01";
  } else if (!isOllama) {
    headers.Authorization = `Bearer ${provider.apiKey}`;
    if (binding.providerId === "openrouter") {
      headers["HTTP-Referer"] = "http://localhost";
      headers["X-OpenRouter-Title"] = "Counsel of Echoes";
    }
  }
  const response = await fetchImpl(isOllama ? `${base}/api/chat` : anthropic ? `${base}/messages` : `${base}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(isOllama
      ? { model: binding.modelId, stream: streaming, messages: [{ role: "system", content: input.system }, ...input.messages], options: { temperature: 0.4 } }
      : anthropic
        ? { model: binding.modelId, max_tokens: 2000, temperature: 0.4, system: input.system, messages: input.messages, stream: streaming }
        : { model: binding.modelId, temperature: 0.4, messages: [{ role: "system", content: input.system }, ...input.messages], stream: streaming }),
    signal
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new Error(`${binding.providerId} request failed with ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  if (!streaming) {
    const body = await response.json() as {
      choices?: Array<{ message?: { content?: string } }>;
      content?: Array<{ type?: string; text?: string }>;
      message?: { content?: string };
    };
    const content = isOllama
      ? body.message?.content
      : anthropic ? body.content?.find((item) => item.type === "text")?.text
        : body.choices?.[0]?.message?.content;
    if (!content?.trim()) throw new Error(`${binding.providerId} returned an empty response.`);
    return content;
  }
  if (!response.body) throw new Error(`${binding.providerId} did not provide a streaming response body.`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let result = "";
  const consume = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let token = "";
    try {
      if (isOllama) {
        const event = JSON.parse(trimmed) as { message?: { content?: string }; done?: boolean; error?: string };
        if (event.error) throw new Error(event.error);
        token = event.message?.content ?? "";
      } else if (trimmed.startsWith("data:")) {
        const data = trimmed.slice(5).trim();
        if (data === "[DONE]") return;
        const event = JSON.parse(data) as {
          choices?: Array<{ delta?: { content?: string } }>;
          type?: string;
          delta?: { text?: string };
        };
        token = anthropic ? (event.type === "content_block_delta" ? event.delta?.text ?? "" : "") : event.choices?.[0]?.delta?.content ?? "";
      }
    } catch (error) {
      if (error instanceof Error && !/JSON/.test(error.message)) throw error;
    }
    if (token) {
      result += token;
      onToken(token);
    }
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) consume(line);
      if (done) break;
    }
    if (buffer.trim()) consume(buffer);
  } finally {
    reader.releaseLock();
  }
  if (!result.trim()) throw new Error(`${binding.providerId} returned an empty streaming response.`);
  return result;
}
