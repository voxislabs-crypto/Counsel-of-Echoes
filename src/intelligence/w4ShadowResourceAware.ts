import type { AgentId } from "../core/agents.js";
import type { CouncilProvider } from "../providers/types.js";

export const W4_RESOURCE_AWARE_PROFILE = {
  id: "bypass-8gb-cpu-v1",
  numContext: 2048,
  maxOutputTokens: 256,
  keepAlive: 0,
  temperature: 0.1,
  maxQuestionChars: 1200,
  maxContextChars: 1200,
  maxOutputCharsPerCall: 3000,
  maxTotalDurationMs: 600_000
} as const;

export const W4_RESOURCE_AWARE_MODELS = {
  gpt: "qwen2.5-coder:1.5b",
  claude: "granite3.1-moe:1b",
  grok: "deepseek-coder:1.3b"
} as const;

type SeatId = keyof typeof W4_RESOURCE_AWARE_MODELS;
type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const SHADOW_OUTPUT_JSON_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    findings: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 6 },
    challenges: { type: "array", items: { type: "string" }, maxItems: 6 },
    uncertainty: { type: "array", items: { type: "string" }, maxItems: 4 }
  },
  required: ["summary", "findings", "challenges", "uncertainty"],
  additionalProperties: false
} as const;

export function createResourceAwareOllamaProvider(input: {
  seatId: SeatId;
  baseUrl: string;
  fetchImpl?: FetchLike;
}): CouncilProvider {
  const baseUrl = validatePrivateOllamaUrl(input.baseUrl);
  const modelName = W4_RESOURCE_AWARE_MODELS[input.seatId];
  const fetchImpl = input.fetchImpl ?? fetch;
  const seatRoles: Record<SeatId, string> = {
    gpt: "Strategic planner: produce a clear plan with concrete next actions.",
    claude: "Analyst: pressure-test assumptions, structure reasoning, and surface risks.",
    grok: "Critical challenger: identify weak assumptions, practical gaps, and unnecessary complexity."
  };

  return {
    agentId: input.seatId as AgentId,
    providerName: "ollama-resource-aware-shadow",
    modelName,
    endpoint: baseUrl,
    mode: "ollama",
    async propose() { throw new Error("Resource-aware shadow provider supports respond() only."); },
    async critique() { throw new Error("Resource-aware shadow provider supports respond() only."); },
    async synthesize() { throw new Error("Resource-aware shadow provider supports respond() only."); },
    async respond(prompt, signal) {
      const response = await fetchImpl(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal,
        body: JSON.stringify({
          model: modelName,
          stream: false,
          format: SHADOW_OUTPUT_JSON_SCHEMA,
          keep_alive: W4_RESOURCE_AWARE_PROFILE.keepAlive,
          messages: [
            {
              role: "system",
              content: `You are the ${input.seatId} seat in an isolated evaluation. ${seatRoles[input.seatId]} Return only the requested JSON object. Do not use tools or claim external actions.`
            },
            { role: "user", content: `${prompt}\n\nResource-aware brevity constraint: keep the summary under 25 words, return exactly one finding under 20 words, at most one challenge under 20 words, and at most one uncertainty under 15 words. Finish the complete JSON object within the token budget.` }
          ],
          options: {
            temperature: W4_RESOURCE_AWARE_PROFILE.temperature,
            num_ctx: W4_RESOURCE_AWARE_PROFILE.numContext,
            num_predict: W4_RESOURCE_AWARE_PROFILE.maxOutputTokens
          }
        })
      });
      if (!response.ok) throw new Error(`Ollama returned HTTP ${response.status} for ${modelName}.`);
      const payload: unknown = await response.json();
      if (!payload || typeof payload !== "object" || !("message" in payload) ||
          !payload.message || typeof payload.message !== "object" ||
          !("content" in payload.message) || typeof payload.message.content !== "string") {
        throw new Error(`Ollama returned an invalid chat response for ${modelName}.`);
      }
      return payload.message.content;
    }
  };
}

export function validatePrivateOllamaUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Ollama URL must be a valid HTTP(S) URL.");
  }
  const host = url.hostname.toLowerCase();
  const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
  const octets = host.split(".").map(Number);
  const isPrivateV4 = octets.length === 4 && octets.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) &&
    (octets[0] === 10 || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
      (octets[0] === 192 && octets[1] === 168) || (octets[0] === 169 && octets[1] === 254));
  if (!["http:", "https:"].includes(url.protocol) || (!isLoopback && !isPrivateV4) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Ollama endpoint must be a loopback or private-LAN origin without credentials, path, query, or fragment.");
  }
  return url.origin;
}
