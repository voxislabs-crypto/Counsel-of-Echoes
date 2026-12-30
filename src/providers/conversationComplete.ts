import type { RuntimeConfig } from "./index.js";
import { requestOllamaChat, type OllamaPost } from "./ollamaChat.js";
import { OLLAMA_CONVERSATION_MODEL, OLLAMA_NUM_CTX } from "./ollamaProvider.js";
import type { ProviderMode } from "./types.js";
import type { ContextTurn } from "../conversation/context.js";

export type ConversationCompletion = {
  system: string;
  messages: ContextTurn[];
};

export type ConversationCompleter = {
  providerName: string;
  modelName: string;
  mode: ProviderMode;
  complete(input: ConversationCompletion): Promise<string>;
  stream?(input: ConversationCompletion, onToken: (token: string) => void): Promise<string>;
};

type LiveTarget = {
  kind: "openai" | "anthropic" | "xai";
  providerName: string;
  apiKey: string;
  modelName: string;
};

const LIVE_TIMEOUT_MS = 120_000;

export function createConversationCompleter(
  config: RuntimeConfig,
  deps: { fetchImpl?: typeof fetch; postOllama?: OllamaPost } = {}
): ConversationCompleter {
  if (config.providerMode === "ollama") {
    return createOllamaConversationCompleter(config.ollamaUrl, deps.postOllama);
  }

  if (config.providerMode === "live") {
    const target = selectLiveTarget(config);
    if (!target) {
      throw new Error("Live conversation credentials are missing. Configure a live provider; production never falls back to a mock conversation.");
    }
    return createLiveConversationCompleter(target, deps.fetchImpl ?? fetch);
  }

  if (config.providerMode === "mock") return createMockConversationCompleter();
  throw new Error("Ollama conversation must be created through its configured local adapter.");
}

export function createMockConversationCompleter(): ConversationCompleter {
  return {
    providerName: "mock",
    modelName: "mock-conversation",
    mode: "mock",
    async complete({ messages }) {
      const lastUser = [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
      const recommendation = /recommend|proposal|what should we/i.test(lastUser)
        ? `\n\n\`\`\`recommendation\n${JSON.stringify({
          objective: "Keep the change as a recommendation.",
          rationale: "The conversation asked for a proposal and did not authorize execution.",
          scope: "Describe the change only.",
          risks: ["A recommendation can be mistaken for permission."]
        })}\n\`\`\``
        : "";
      return `I can keep talking about this. ${lastUser.slice(0, 240)}${recommendation}`;
    }
  };
}

export function createOllamaConversationCompleter(
  baseUrl: string,
  postOllama?: OllamaPost
): ConversationCompleter {
  const endpoint = `${baseUrl.replace(/\/$/, "")}/api/chat`;

  return {
    providerName: "ollama",
    modelName: OLLAMA_CONVERSATION_MODEL,
    mode: "ollama",
    async complete({ system, messages }) {
      const content = await requestOllamaChat(endpoint, {
        model: OLLAMA_CONVERSATION_MODEL,
        stream: false,
        messages: [
          { role: "system", content: system },
          ...messages
        ],
        options: {
          temperature: 0.4,
          num_ctx: OLLAMA_NUM_CTX
        }
      }, postOllama);
      if (!content.trim()) throw new Error("malformed empty response");
      return content;
    }
  };
}

export function createLiveConversationCompleter(
  target: LiveTarget,
  fetchImpl: typeof fetch
): ConversationCompleter {
  return {
    providerName: target.providerName,
    modelName: target.modelName,
    mode: "live",
    async complete({ system, messages }) {
      const content = target.kind === "anthropic"
        ? await completeAnthropic(target, system, messages, fetchImpl)
        : await completeOpenAiCompatible(target, system, messages, fetchImpl);
      if (!content.trim()) throw new Error("malformed empty response");
      return content;
    }
  };
}

function selectLiveTarget(config: RuntimeConfig): LiveTarget | null {
  if (config.openAiKey) {
    return { kind: "openai", providerName: "openai", apiKey: config.openAiKey, modelName: config.openAiModel };
  }
  if (config.anthropicKey) {
    return { kind: "anthropic", providerName: "anthropic", apiKey: config.anthropicKey, modelName: config.anthropicModel };
  }
  if (config.xAiKey) {
    return { kind: "xai", providerName: "xai", apiKey: config.xAiKey, modelName: config.xAiModel };
  }
  return null;
}

async function completeOpenAiCompatible(
  target: LiveTarget,
  system: string,
  messages: ContextTurn[],
  fetchImpl: typeof fetch
): Promise<string> {
  const endpoint = target.kind === "xai"
    ? "https://api.x.ai/v1/chat/completions"
    : "https://api.openai.com/v1/chat/completions";
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${target.apiKey}`
    },
    body: JSON.stringify({
      model: target.modelName,
      temperature: 0.4,
      messages: [
        { role: "system", content: system },
        ...messages
      ]
    }),
    signal: AbortSignal.timeout(LIVE_TIMEOUT_MS)
  });

  if (!response.ok) throw new Error(`${target.providerName} request failed with ${response.status}`);
  const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  const content = body.choices?.[0]?.message?.content;
  if (!content) throw new Error(`${target.providerName} returned an empty response`);
  return content;
}

async function completeAnthropic(
  target: LiveTarget,
  system: string,
  messages: ContextTurn[],
  fetchImpl: typeof fetch
): Promise<string> {
  const response = await fetchImpl("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": target.apiKey,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      model: target.modelName,
      max_tokens: 2000,
      temperature: 0.4,
      system,
      messages
    }),
    signal: AbortSignal.timeout(LIVE_TIMEOUT_MS)
  });

  if (!response.ok) throw new Error(`anthropic request failed with ${response.status}`);
  const body = await response.json() as { content?: Array<{ type?: string; text?: string }> };
  const content = body.content?.find((item) => item.type === "text")?.text;
  if (!content) throw new Error("anthropic returned an empty response");
  return content;
}
