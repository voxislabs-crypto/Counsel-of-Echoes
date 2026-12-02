import { agentProfiles, type AgentId } from "../core/agents.js";
import { acceptJudgeSynthesis, describeJudgeFailure, JudgeSchemaError } from "../core/judgeFailure.js";
import { type Critique, type Proposal, type Synthesis } from "../core/schemas.js";
import { recoverCritique } from "./critiqueOutput.js";
import { recoverProposal } from "./proposalOutput.js";
import type { CouncilProvider, CritiqueInput, ProposalInput, SynthesisInput } from "./types.js";
import { renderEvidenceData } from "../research/service.js";
import { codeLensLines } from "./codeLens.js";

type LiveProviderKind = "openai" | "anthropic" | "xai";

type LiveProviderConfig = {
  kind: LiveProviderKind;
  apiKey: string;
  modelName: string;
  agentId: AgentId;
};

export class LiveProvider implements CouncilProvider {
  readonly providerName: string;
  readonly modelName: string;
  readonly mode = "live" as const;

  constructor(private readonly config: LiveProviderConfig) {
    this.providerName = config.kind;
    this.modelName = config.modelName;
  }

  get agentId(): AgentId {
    return this.config.agentId;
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

    const raw = await this.requestJson(system, user);

    return recoverProposal(this.agentId, this.modelName, raw, (request) => {
      return this.requestJson(system, request.prompt);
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
            evidenceId: "fixture:1",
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

    const raw = await this.requestJson(system, user);

    return recoverCritique(this.agentId, this.modelName, raw, {
      evidence: input.evidence,
      claims: input.target.claims.map((claim) => ({
        id: claim.id,
        evidenceIds: claim.evidenceIds
      })),
      targetAgentId: input.target.agentId,
      question: input.question,
      onTrace: input.onOutputTrace
    }, (request) => this.requestJson(system, request.prompt));
  }

  async synthesize(input: SynthesisInput): Promise<Synthesis> {
    const system = [
      "You are the synthesis judge for the Council of Echoes.",
      "You receive typed proposals, critiques, and a precomputed resolution trace.",
      "Return JSON only.",
      "Do not wrap JSON in markdown.",
      "Respect this contract: each claim disposition must remain accepted, monitor, or rejected.",
      "Always include individual viewpoints before the final decision.",
      "If viewpoints disagree, trigger a majority decision using a 2-of-3 rule (or majority of active seats).",
      "If all viewpoints agree, mark full-agreement and voteRequired=false.",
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

    const identity = { judgeAgentId: this.agentId, modelName: this.modelName };
    let raw: unknown;
    try {
      raw = await this.requestJson(system, user);
      return acceptJudgeSynthesis(raw, identity);
    } catch (error) {
      if (error instanceof JudgeSchemaError) throw error;
      throw new JudgeSchemaError(describeJudgeFailure({ ...identity, error, raw }));
    }
  }

  async respond(prompt: string): Promise<string> {
    const system = [
      `You are seat ${this.agentId}.`,
      "Return one JSON object matching the seat-finding contract in the user message.",
      "Do not return a proposal, critique, or synthesis."
    ].join(" ");
    return this.requestContent(system, prompt);
  }

  private async requestJson(system: string, user: string): Promise<Record<string, unknown>> {
    return parseJsonObject(await this.requestContent(system, user));
  }

  private async requestContent(system: string, user: string): Promise<string> {
    switch (this.config.kind) {
      case "openai":
      case "xai":
        return this.requestOpenAiCompatible(system, user);
      case "anthropic":
        return this.requestAnthropic(system, user);
    }
  }

  private async requestOpenAiCompatible(system: string, user: string) {
    const endpoint = this.config.kind === "xai"
      ? "https://api.x.ai/v1/chat/completions"
      : "https://api.openai.com/v1/chat/completions";

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.config.apiKey}`
      },
      body: JSON.stringify({
        model: this.config.modelName,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user }
        ],
        temperature: 0.4,
        response_format: { type: "json_object" }
      })
    });

    if (!response.ok) {
      throw new Error(`${this.config.kind} request failed with ${response.status}`);
    }

    const body = await response.json() as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = body.choices?.[0]?.message?.content;

    if (!content) {
      throw new Error(`${this.config.kind} returned an empty response`);
    }

    return content;
  }

  private async requestAnthropic(system: string, user: string) {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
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
    });

    if (!response.ok) {
      throw new Error(`anthropic request failed with ${response.status}`);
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
}

function parseJsonObject(value: string): Record<string, unknown> {
  const trimmed = value.trim();

  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");

    if (start === -1 || end === -1 || end <= start) {
      throw new Error("Response did not include a JSON object");
    }

    return JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
  }
}