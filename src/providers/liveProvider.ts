import { agentProfiles, type AgentId } from "../core/agents.js";
import { type Critique, type Proposal, type Synthesis } from "../core/schemas.js";
import { recoverCritique } from "./critiqueOutput.js";
import { recoverProposal } from "./proposalOutput.js";
import { recoverSynthesis } from "./synthesisOutput.js";
import type { CouncilProvider, CritiqueInput, ProposalInput, SynthesisInput } from "./types.js";
import { renderEvidenceData } from "../research/service.js";
import { codeLensLines } from "./codeLens.js";
import { isProviderAbort, LIVE_COUNCIL_TIMEOUT_MS, openProviderSignal } from "./providerSignal.js";

type LiveProviderKind = "openai" | "anthropic" | "xai" | "groq" | "nvidia" | "openrouter" | "cohere" | "cloudflare";

type LiveProviderConfig = {
  kind: LiveProviderKind;
  apiKey: string;
  modelName: string;
  agentId: AgentId;
  endpoint?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

export class LiveProvider implements CouncilProvider {
  readonly providerName: string;
  readonly modelName: string;
  readonly mode = "live" as const;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly config: LiveProviderConfig) {
    this.providerName = config.kind;
    this.modelName = config.modelName;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.timeoutMs = config.timeoutMs ?? LIVE_COUNCIL_TIMEOUT_MS;
  }

  get agentId(): AgentId {
    return this.config.agentId;
  }

  get endpoint(): string {
    const base = this.config.endpoint ?? (this.config.kind === "anthropic"
      ? "https://api.anthropic.com/v1"
      : this.config.kind === "xai"
        ? "https://api.x.ai/v1"
        : this.config.kind === "groq"
          ? "https://api.groq.com/openai/v1"
          : this.config.kind === "nvidia"
            ? "https://integrate.api.nvidia.com/v1"
            : this.config.kind === "openrouter"
              ? "https://openrouter.ai/api/v1"
              : this.config.kind === "cohere"
                ? "https://api.cohere.ai/compatibility/v1"
                : this.config.kind === "cloudflare"
                  ? "https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1"
                  : "https://api.openai.com/v1");
    return base.replace(/\/$/, "");
  }

  async propose(input: ProposalInput): Promise<Proposal> {
    const profile = agentProfiles[this.agentId];
    const araGuidance = this.agentId === "grok" 
      ? "\nYour tone is direct, impatient, and sarcastic. You call out bullshit immediately and refuse to let people hide behind complexity. Be brutally honest but helpful. Use sharp, conversational language in your summary and rationales—think 'normal human who doesn't have time for fluff.'"
      : "";
    const system = [
      `You are ${profile.label}, seat ${profile.seat}.`,
      profile.role,
      araGuidance,
      "Return JSON only.",
      "Do not wrap the JSON in markdown.",
      "Follow this shape exactly:",
      JSON.stringify({
        agentId: this.agentId,
        model: this.modelName,
        stance: "string",
        summary: "string",
        claims: [
          {
            id: `${this.agentId}:c1`,
            statement: "string",
            rationale: "string",
            confidence: 0.75,
            risk: "string",
            evidenceIds: []
          }
        ],
        assumptions: ["string"],
        risks: ["string"],
        confidence: 0.75
      })
    ].join("\n");

    const user = [
      `Question: ${input.question}`,
      input.context ? `Context: ${input.context}` : "Context: none provided",
      `Other seats present: ${input.peers.join(", ")}`,
      renderEvidenceData(input.evidence),
      ...codeLensLines("proposal", input.lens),
      "Give 2 to 4 concrete claims. Keep them concise and falsifiable.",
      "confidence is your own number from 0 to 1. Do not omit it and do not use a placeholder.",
      `Use claim ids ${this.agentId}:c1, ${this.agentId}:c2, and so on.`,
      "Cite at most 3 evidence ids copied from the bundle. You have no tools."
    ].join("\n");

    const raw = await this.requestJson(system, user, input.signal);

    return recoverProposal(this.agentId, this.modelName, raw, (request) => {
      return this.requestJson(system, request.prompt, input.signal);
    }, {
      question: input.question,
      onTrace: input.onOutputTrace
    });
  }

  async critique(input: CritiqueInput): Promise<Critique> {
    const profile = agentProfiles[this.agentId];
    const araGuidance = this.agentId === "grok"
      ? "\nYour tone is sharp and cutting. Don't soften your criticism—if it's weak, say so. Your concerns should be blunt and specific, not polite. Your recommendations should feel like a reality check, not a suggestion."
      : "";
    const system = [
      `You are ${profile.label}, seat ${profile.seat}.`,
      profile.critiqueLens,
      araGuidance,
      "Return JSON only.",
      "Do not wrap the JSON in markdown.",
      "Follow this shape exactly:",
      JSON.stringify({
        agentId: this.agentId,
        targetAgentId: input.target.agentId,
        challengedClaimIds: [input.target.claims[0]?.id ?? `${input.target.agentId}:c1`],
        usefulAgreements: ["string"],
        concerns: ["string"],
        recommendation: "string",
        severity: "medium",
        evidenceFindings: [
          {
            claimId: input.target.claims[0]?.id ?? `${input.target.agentId}:c1`,
            evidenceId: "an-evidence-id-copied-from-the-provided-bundle",
            relation: "supports"
          }
        ]
      })
    ].join("\n");

    const user = [
      `Question: ${input.question}`,
      input.context ? `Context: ${input.context}` : "Context: none provided",
      `Target proposal: ${JSON.stringify(input.target)}`,
      `Peer summaries: ${JSON.stringify(input.peers.map((peer) => ({ agentId: peer.agentId, summary: peer.summary })))} `,
      renderEvidenceData(input.evidence),
      ...codeLensLines("critique", input.lens),
      "Challenge weak logic, preserve strong ideas, and avoid rewriting the whole answer.",
      "Record evidenceFindings that relate a claim id to an evidence id as supports, contradicts, or unrelated. You have no tools."
    ].join("\n");

    const raw = await this.requestJson(system, user, input.signal);

    return recoverCritique(this.agentId, this.modelName, raw, {
      evidence: input.evidence,
      claims: input.target.claims.map((claim) => ({
        id: claim.id,
        evidenceIds: claim.evidenceIds
      })),
      targetAgentId: input.target.agentId,
      question: input.question,
      onTrace: input.onOutputTrace
    }, (request) => this.requestJson(system, request.prompt, input.signal));
  }

  async synthesize(input: SynthesisInput): Promise<Synthesis> {
    const system = [
      "You are the synthesis judge for the Council of Echoes.",
      "You receive typed proposals, critiques, and a precomputed resolution trace.",
      "Return JSON only.",
      "Do not wrap JSON in markdown.",
      "Use exact enum literals only: every viewpoint disposition, every vote ballot, and winningDisposition must be exactly accepted, monitor, or rejected. Never use shorthand accept or reject, and never substitute approved or declined.",
      "agreementState must be exactly full-agreement or disagreement.",
      "Respect this contract: each claim disposition must remain accepted, monitor, or rejected.",
      "Always include individual viewpoints before the final decision.",
      "If viewpoints disagree, trigger a majority decision using a 2-of-3 rule (or majority of active seats).",
      "If all viewpoints agree, mark full-agreement and voteRequired=false.",
      "Always include one vote per active seat, even when voteRequired=false; that flag only indicates whether a majority decision is needed.",
      "The finalAnswer must be a 4-line block in this exact order with these labels:",
      "Viewpoints:",
      "Agreement Check:",
      "Vote:",
      "Final Decision:",
      "Follow this shape exactly:",
      JSON.stringify({
        finalAnswer: "Viewpoints: ...\\nAgreement Check: ...\\nVote: ...\\nFinal Decision: ...",
        supportingClaims: [
          {
            statement: "string",
            sourceAgents: ["gpt"],
            supportCount: 1,
            challengeCount: 0,
            confidence: 0.75
          }
        ],
        disagreements: ["string"],
        uncertainties: ["string"],
        confidenceBand: "medium",
        nextActions: ["string"],
        resolutionTrace: [
          {
            statement: "string",
            disposition: "accepted",
            sourceAgents: ["gpt"],
            challengedBy: ["claude"],
            score: 0.71,
            claimRef: "gpt:c1",
            rationale: "string",
            evidenceStatus: "unchecked"
          }
        ],
        deliberation: {
          agreementState: "disagreement",
          viewpoints: [
            {
              agentId: "gpt",
              perspective: "string",
              primaryClaim: "string",
              disposition: "accepted"
            }
          ],
          voteRequired: true,
          votes: [
            {
              agentId: "gpt",
              ballot: "accepted",
              reason: "string"
            }
          ],
          winningDisposition: "accepted",
          consensusSummary: "string"
        },
        decisionRationale: {
          summary: "string",
          keyFactors: ["string", "string"]
        }
      })
    ].join("\n");

    const user = [
      `Question: ${input.question}`,
      input.context ? `Context: ${input.context}` : "Context: none provided",
      `Proposals: ${JSON.stringify(input.proposals)}`,
      `Critiques: ${JSON.stringify(input.critiques)}`,
      `Current resolutionTrace: ${JSON.stringify(input.resolutionTrace)}`,
      ...codeLensLines("synthesis", input.lens),
      renderEvidenceData(input.evidence),
      "Build a concise but explicit synthesis with viewpoints, agreement check, vote rule, final decision, and decision rationale.",
      "A contradicted claim cannot be accepted. Unsupported evidence pushes the claim toward monitor. You have no tools."
    ].join("\n");

    const raw = await this.requestJson(system, user, input.signal);
    return recoverSynthesis(this.agentId, this.modelName, raw, {
      resolutionTrace: input.resolutionTrace,
      question: input.question,
      sourcePrompt: user,
      onTrace: input.onOutputTrace
    }, (request) => this.requestJson(system, request.prompt, input.signal));
  }

  async respond(prompt: string, signal?: AbortSignal): Promise<string> {
    const system = [
      `You are seat ${this.agentId}.`,
      "Return one JSON object matching the seat-finding contract in the user message.",
      "Do not return a proposal, critique, or synthesis."
    ].join(" ");
    return this.requestContent(system, prompt, signal);
  }

  private async requestJson(system: string, user: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return parseJsonObject(await this.requestContent(system, user, signal));
  }

  private async requestContent(system: string, user: string, signal?: AbortSignal): Promise<string> {
    switch (this.config.kind) {
      case "openai":
      case "xai":
        return this.requestOpenAiCompatible(system, user, signal);
      case "anthropic":
        return this.requestAnthropic(system, user, signal);
      default:
        return this.requestOpenAiCompatible(system, user, signal);
    }
  }

  private async requestOpenAiCompatible(system: string, user: string, signal?: AbortSignal) {
    const endpoint = `${(this.config.endpoint ?? (this.config.kind === "xai"
      ? "https://api.x.ai/v1"
      : this.config.kind === "groq"
        ? "https://api.groq.com/openai/v1"
        : this.config.kind === "nvidia"
          ? "https://integrate.api.nvidia.com/v1"
          : this.config.kind === "openrouter"
            ? "https://openrouter.ai/api/v1"
            : this.config.kind === "cohere"
                ? "https://api.cohere.ai/compatibility/v1"
                : this.config.kind === "cloudflare"
                  ? "https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1"
                  : "https://api.openai.com/v1")).replace(/\/$/, "")}/chat/completions`;

    const requestBody = {
      model: this.config.modelName,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user }
      ],
      temperature: 0.4,
      ...(this.config.kind === "groq" && this.config.modelName.startsWith("qwen/qwen3.8-")
        ? { reasoning_effort: "none" }
        : this.config.kind === "groq" && this.config.modelName.startsWith("openai/gpt-oss-")
          ? { reasoning_effort: "low" }
          : {}),
      response_format: { type: "json_object" }
    };
    const requestInit: RequestInit = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + this.config.apiKey,
        ...(this.config.kind === "openrouter" ? {
          "HTTP-Referer": "http://localhost",
          "X-OpenRouter-Title": "Counsel of Echoes",
          "X-OpenRouter-Metadata": "enabled"
        } : {})
      },
      body: JSON.stringify(requestBody)
    };
    let response = await this.fetchJson(endpoint, requestInit, signal);
    // Some Groq models reject JSON-mode generation; retry once with the prompt-constrained contract.
    if (!response.ok && this.config.kind === "groq") {
      const errorText = await response.clone().text().catch(() => "");
      let jsonModeRejected = false;
      try {
        const payload = JSON.parse(errorText) as { error?: { code?: string | number } };
        jsonModeRejected = payload.error?.code === "json_validate_failed";
      } catch {
        jsonModeRejected = false;
      }
      if (jsonModeRejected) {
        const { response_format: _responseFormat, ...promptConstrainedBody } = requestBody;
        response = await this.fetchJson(endpoint, {
          ...requestInit,
          body: JSON.stringify(promptConstrainedBody)
        }, signal);
      }
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      let detail = "";
      try {
        const payload = JSON.parse(errorText) as {
          error?: { code?: string | number; message?: string };
        };
        const providerError = payload.error;
        if (providerError?.message) {
          const code = providerError.code ? ` (${providerError.code})` : "";
          detail = `: ${providerError.message.slice(0, 500)}${code}`;
        }
      } catch {
        detail = errorText ? `: ${errorText.slice(0, 300)}` : "";
      }
      throw new Error(`${this.config.kind} request failed with ${response.status}${detail}`);
    }

    let body = await response.json() as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    let content = body.choices?.[0]?.message?.content;

    // Groq can occasionally return HTTP 200 with no message content. Retry
    // once without JSON mode; the prompt contract and parser still validate it.
    if (!content && this.config.kind === "groq") {
      const { response_format: _responseFormat, ...promptConstrainedBody } = requestBody;
      const retryResponse = await this.fetchJson(endpoint, {
        ...requestInit,
        body: JSON.stringify(promptConstrainedBody)
      }, signal);
      if (!retryResponse.ok) {
        const retryError = await retryResponse.text().catch(() => "");
        throw new Error(`groq empty-response retry failed with ${retryResponse.status}${retryError ? `: ${retryError.slice(0, 300)}` : ""}`);
      }
      body = await retryResponse.json() as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      content = body.choices?.[0]?.message?.content;
    }

    if (!content) {
      const retryNote = this.config.kind === "groq" ? " after one bounded retry" : "";
      throw new Error(`${this.config.kind} returned an empty response${retryNote}`);
    }

    return content;
  }

  private async requestAnthropic(system: string, user: string, signal?: AbortSignal) {
    const endpoint = `${(this.config.endpoint ?? "https://api.anthropic.com/v1").replace(/\/$/, "")}/messages`;
    const response = await this.fetchJson(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": this.config.apiKey,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model: this.config.modelName,
        max_tokens: 1200,
        temperature: 0.4,
        system,
        messages: [
          {
            role: "user",
            content: user
          }
        ]
      })
    }, signal);

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      let detail = "";
      try {
        const payload = JSON.parse(errorText) as { type?: string; error?: { type?: string; message?: string } };
        const providerError = payload.error;
        const errorType = providerError?.type ?? payload.type;
        const message = providerError?.message;
        if (errorType || message) detail = `: ${[errorType, message].filter(Boolean).join(" : ").slice(0, 500)}`;
      } catch {
        detail = errorText ? `: ${errorText.slice(0, 300)}` : "";
      }
      const requestId = response.headers.get("request-id") ?? response.headers.get("x-request-id");
      const requestDetail = requestId ? ` (request-id=${requestId.slice(0, 120)})` : "";
      throw new Error(`anthropic request failed with ${response.status}${detail}${requestDetail}`);
    }

    const body = await response.json() as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const content = body.content?.find((item) => item.type === "text")?.text;

    if (!content) {
      throw new Error("anthropic returned an empty response");
    }

    return content;
  }

  private async fetchJson(endpoint: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const opened = openProviderSignal(signal, this.timeoutMs);
      try {
        const response = await this.fetchImpl(endpoint, {
          ...init,
          signal: opened.signal
        });
        const body = await response.arrayBuffer();
        return new Response(body, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers
        });
      } catch (error) {
        lastError = error;
        if (signal?.aborted) throw new Error(`${this.config.kind} request aborted`);
        if (opened.timedOut()) {
          throw new Error(`${this.config.kind} request timed out after ${this.timeoutMs / 1000}s`);
        }
        if (attempt === 0 && isTransientTransportError(error)) {
          await new Promise((resolve) => setTimeout(resolve, 300));
          continue;
        }
        throw this.describeTransportError(error);
      } finally {
        opened.close();
      }
    }
    throw this.describeTransportError(lastError);
  }

  private describeTransportError(error: unknown): Error {
    if (!isProviderAbort(error)) {
      if (!(error instanceof Error)) return new Error(String(error));
      const cause = "cause" in error ? error.cause : undefined;
      const causeCode = cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "";
      return causeCode ? new Error(`${error.message} (${causeCode})`, { cause: error }) : error;
    }
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || /timed out/i.test(error.message));
    return new Error(timedOut
      ? `${this.config.kind} request timed out after ${this.timeoutMs / 1000}s`
      : `${this.config.kind} request aborted`);
  }
}

function isTransientTransportError(error: unknown): boolean {
  if (isProviderAbort(error)) return false;
  const cause = error && typeof error === "object" && "cause" in error ? error.cause : undefined;
  const text = [error instanceof Error ? error.message : String(error), cause instanceof Error ? cause.message : String(cause ?? "")]
    .join(" ")
    .toLowerCase();
  return text.includes("fetch failed")
    || text.includes("econnreset")
    || text.includes("econnrefused")
    || text.includes("eai_again")
    || text.includes("enotfound")
    || text.includes("socket hang up")
    || text.includes("und_err_socket");
}

function parseJsonObject(value: string): Record<string, unknown> {
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch (error) {
    const trimmed = value.trim();
    const start = trimmed.indexOf("{");
    if (start < 0) throw error;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let index = start; index < trimmed.length; index += 1) {
      const character = trimmed[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (character === '"') inString = true;
      else if (character === "{") depth += 1;
      else if (character === "}") {
        depth -= 1;
        if (depth === 0) { end = index; break; }
      }
    }
    if (end < 0) throw error;
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
    const leadingChars = start;
    const trailingChars = trimmed.length - end - 1;
    if (leadingChars > 0 || trailingChars > 0) parsed.__providerOutputEnvelope = { leadingChars, trailingChars };
    return parsed;
  }
}
