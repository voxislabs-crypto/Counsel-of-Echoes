import { z } from "zod";
import { postOllamaJson, type OllamaPost } from "../providers/ollamaChat.js";
import type { HelperInferencePort } from "./helperCapabilities.js";

const ollamaEndpointSchema = z.string().url().superRefine((value, ctx) => {
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  const privateLan = /^10\./.test(host)
    || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (url.protocol !== "http:" || (!loopback && !privateLan) || url.username || url.password || url.search || url.hash) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Ollama helper endpoint must be an unauthenticated HTTP loopback or private-LAN URL without query or fragment." });
  }
  if (url.pathname !== "" && url.pathname !== "/") {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Ollama helper endpoint must be the base URL, without a path." });
  }
});

export function createOllamaHelperInferencePort(input: {
  endpoint: string;
  post?: OllamaPost;
}): HelperInferencePort {
  const endpoint = ollamaEndpointSchema.parse(input.endpoint).replace(/\/$/, "");
  const post = input.post ?? postOllamaJson;

  return {
    async generate(request) {
      if (request.format !== "json") throw new Error("Ollama helper requires JSON-constrained output.");
      if (request.signal?.aborted) {
        const error = new Error("Ollama helper request cancelled.");
        error.name = "AbortError";
        throw error;
      }
      const response = await post(
        `${endpoint}/api/generate`,
        {
          model: request.modelId,
          system: request.system,
          prompt: request.prompt,
          format: "json",
          stream: false,
          options: {
            temperature: 0,
            num_predict: request.maxOutputTokens,
            num_ctx: 2048
          }
        },
        request.timeoutMs,
        request.signal
      );
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`Ollama helper request failed with HTTP ${response.status}.`);
      }
      let body: unknown;
      try {
        body = JSON.parse(response.body);
      } catch {
        throw new Error("Ollama helper returned an invalid response envelope.");
      }
      if (!body || typeof body !== "object" || !("response" in body) || typeof body.response !== "string" || !body.response.trim()) {
        throw new Error("Ollama helper returned an empty or malformed generation.");
      }
      return body.response;
    }
  };
}
