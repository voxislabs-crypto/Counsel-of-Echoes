import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { AgentId } from "../core/agents.js";
import type { ResolutionTraceItem } from "../core/schemas.js";
import { LiveProvider } from "./liveProvider.js";
import { recoverSynthesis } from "./synthesisOutput.js";
import { createOllamaProvider } from "./ollamaProvider.js";

const liveKinds = [
  { kind: "openai", agentId: "gpt", path: "/v1/chat/completions" },
  { kind: "xai", agentId: "grok", path: "/v1/chat/completions" },
  { kind: "groq", agentId: "gpt", path: "/v1/chat/completions" },
  { kind: "nvidia", agentId: "gpt", path: "/v1/chat/completions" },
  { kind: "openrouter", agentId: "gpt", path: "/v1/chat/completions" },
  { kind: "cohere", agentId: "claude", path: "/v1/chat/completions" },
  { kind: "cloudflare", agentId: "gpt", path: "/v1/chat/completions" },
  { kind: "anthropic", agentId: "claude", path: "/v1/messages" }
] as const;

for (const spec of liveKinds) {
  test(`${spec.kind} propose reads a local fake server`, async () => {
    const seen: string[] = [];
    const attribution = { referer: "", title: "", metadata: "" };
    const server = await listen(async (request, response) => {
      seen.push(request.url ?? "");
      attribution.referer = String(request.headers["http-referer"] ?? "");
      attribution.title = String(request.headers["x-openrouter-title"] ?? "");
      attribution.metadata = String(request.headers["x-openrouter-metadata"] ?? "");
      await readBody(request);
      const content = proposalJson(spec.agentId, `${spec.kind}-test`);
      const body = spec.kind === "anthropic"
        ? { content: [{ type: "text", text: content }] }
        : { choices: [{ message: { content } }] };
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    });
    try {
      const provider = new LiveProvider({
        kind: spec.kind,
        apiKey: `local-${spec.kind}-key`,
        modelName: `${spec.kind}-test`,
        agentId: spec.agentId,
        endpoint: `${server.base}/v1`,
        timeoutMs: 2_000
      });
      const proposal = await provider.propose({
        question: "Should this seat accept the local fake server?",
        context: "",
        peers: peers(spec.agentId)
      });
      assert.equal(provider.endpoint, `${server.base}/v1`);
      assert.equal(proposal.agentId, spec.agentId);
      assert.equal(proposal.claims.length >= 2, true);
      assert.deepEqual(seen, [spec.path]);
      if (spec.kind === "openrouter") {
        assert.equal(attribution.referer, "http://localhost");
        assert.equal(attribution.title, "Counsel of Echoes");
        assert.equal(attribution.metadata, "enabled");
      }
    } finally {
      await server.close();
    }
  });

  test(`${spec.kind} propose reports an HTTP failure from the local fake server`, async () => {
    let hits = 0;
    const server = await listen(async (request, response) => {
      hits += 1;
      await readBody(request);
      response.writeHead(503, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: { code: 503, message: "No available provider meets routing requirements" } }));
    });
    try {
      const provider = new LiveProvider({
        kind: spec.kind,
        apiKey: `local-${spec.kind}-key`,
        modelName: `${spec.kind}-test`,
        agentId: spec.agentId,
        endpoint: `${server.base}/v1`,
        timeoutMs: 2_000
      });
      await assert.rejects(provider.propose({
        question: "Should a failed fake server fail this seat?",
        context: "",
        peers: peers(spec.agentId)
      }), spec.kind === "anthropic"
        ? /anthropic request failed with 503/
        : new RegExp(`${spec.kind} request failed with 503.*No available provider meets routing requirements`));
      assert.equal(hits, 1);
    } finally {
      await server.close();
    }
  });

  test(`${spec.kind} propose aborts the local fake server call`, { timeout: 8_000 }, async () => {
    let arrived = false;
    const server = await listen((request) => {
      arrived = true;
      request.on("error", () => undefined);
    });
    const controller = new AbortController();
    try {
      const provider = new LiveProvider({
        kind: spec.kind,
        apiKey: `local-${spec.kind}-key`,
        modelName: `${spec.kind}-test`,
        agentId: spec.agentId,
        endpoint: `${server.base}/v1`,
        timeoutMs: 2_000
      });
      const pending = provider.propose({
        question: "Should aborting this seat stop the fake server call?",
        context: "",
        peers: peers(spec.agentId),
        signal: controller.signal
      });
      await waitFor(() => arrived);
      controller.abort();
      await assert.rejects(pending, /aborted/);
    } finally {
      controller.abort();
      await server.close();
    }
  });
}

test("groq retries JSON validation failures without provider JSON mode", async () => {
  let hits = 0;
  const bodies: Array<Record<string, unknown>> = [];
  const server = await listen(async (request, response) => {
    hits += 1;
    const body = JSON.parse(await readBody(request)) as Record<string, unknown>;
    bodies.push(body);
    if (hits === 1) {
      response.writeHead(400, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: { code: "json_validate_failed", message: "Failed to validate JSON." } }));
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: proposalJson("gpt", "groq-test") } }] }));
  });
  try {
    const provider = new LiveProvider({
      kind: "groq",
      apiKey: "local-groq-key",
      modelName: "groq-test",
      agentId: "gpt",
      endpoint: server.base + "/v1",
      timeoutMs: 2_000
    });
    const proposal = await provider.propose({
      question: "Should Groq recover from JSON-mode validation failure?",
      context: "",
      peers: ["claude", "grok"]
    });
    assert.equal(proposal.agentId, "gpt");
    assert.equal(hits, 2);
    assert.deepEqual(bodies[0].response_format, { type: "json_object" });
    assert.equal("response_format" in bodies[1], false);
  } finally {
    await server.close();
  }
});
test("groq retries one HTTP-200 empty response without provider JSON mode", async () => {
  let hits = 0;
  const bodies: Array<Record<string, unknown>> = [];
  const traces: Array<{ normalizations: Array<{ field: string; action: string }> }> = [];
  const server = await listen(async (request, response) => {
    hits += 1;
    bodies.push(JSON.parse(await readBody(request)) as Record<string, unknown>);
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: hits === 1 ? "" : proposalJson("gpt", "groq-test") + "\nTrailing provider commentary" } }] }));
  });
  try {
    const provider = new LiveProvider({
      kind: "groq",
      apiKey: "local-groq-key",
      modelName: "openai/gpt-oss-120b",
      agentId: "gpt",
      endpoint: server.base + "/v1",
      timeoutMs: 2_000
    });
    const proposal = await provider.propose({
      question: "Should Groq recover from an empty successful response?",
      context: "",
      peers: ["claude", "grok"],
      onOutputTrace: (trace) => traces.push(trace)
    });
    assert.equal(proposal.agentId, "gpt");
    assert.equal(hits, 2);
    assert.equal(bodies[0].reasoning_effort, "low");
    assert.equal(bodies[1].reasoning_effort, "low");
    assert.deepEqual(bodies[0].response_format, { type: "json_object" });
    assert.equal("response_format" in bodies[1], false);
    assert.ok(traces.some((trace) => trace.normalizations.some((note) => note.field === "provider_output" && note.action.includes("trailing non-JSON characters"))));
  } finally {
    await server.close();
  }
});
test("groq Qwen 3.8 uses non-reasoning mode for structured output", async () => {
  let requestBody: Record<string, unknown> | undefined;
  const server = await listen(async (request, response) => {
    requestBody = JSON.parse(await readBody(request)) as Record<string, unknown>;
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: proposalJson("grok", "qwen") } }] }));
  });
  try {
    const provider = new LiveProvider({
      kind: "groq",
      apiKey: "local-groq-key",
      modelName: "qwen/qwen3.8-27b",
      agentId: "grok",
      endpoint: server.base + "/v1",
      timeoutMs: 2_000
    });
    const proposal = await provider.propose({ question: "Return a structured proposal.", context: "", peers: ["gpt", "claude"] });
    assert.equal(proposal.agentId, "grok");
    assert.equal(requestBody?.reasoning_effort, "none");
  } finally {
    await server.close();
  }
});
test("live synthesis repairs invalid deliberation and records bounded host normalizations", async () => {
  let hits = 0;
  let repairPrompt = "";
  const traces: Array<{ stage: string; result: string; normalizations: Array<{ field: string; action: string }> }> = [];
  const resolutionTrace: ResolutionTraceItem[] = [{
    claimRef: "gpt:c1",
    statement: "Timeout does not abort underlying work.",
    disposition: "accepted",
    sourceAgents: ["gpt"],
    challengedBy: ["claude"],
    score: 0.9,
    rationale: "The timeout branch never aborts the controller.",
    evidenceStatus: "unchecked"
  }];
  const firstSynthesis = {
    finalAnswer: "Viewpoints: two seats agree.\nAgreement Check: disagreement.\nVote: monitor.\nFinal Decision: monitor.",
    supportingClaims: Array.from({ length: 7 }, (_, index) => ({ statement: "Timeout finding " + index, sourceAgents: ["gpt"], supportCount: 1, challengeCount: 0, confidence: 0.9 })),
    disagreements: ["Whether cancellation can win a completion race."],
    uncertainties: ["Handler cooperation is not guaranteed."],
    confidenceBand: "medium",
    nextActions: Array.from({ length: 7 }, (_, index) => "Next action " + index),
    resolutionTrace: [{ statement: "bad model trace", disposition: "accepted", sourceAgents: ["gpt"], challengedBy: [], score: 0.8, rationale: "bad", evidenceStatus: "strong" }],
    deliberation: {
      agreementState: "disagreement",
      viewpoints: [
        { agentId: "gpt", perspective: "Timeout abort is missing.", primaryClaim: "gpt:c1", disposition: "accepted" },
        { agentId: "claude", perspective: "Timeout state is misclassified.", primaryClaim: "gpt:c1", disposition: "monitor" }
      ],
      voteRequired: true,
      votes: Array.from({ length: 5 }, (_, index) => ({ agentId: index % 2 === 0 ? "gpt" : "claude", ballot: "monitor", reason: "Repeated seat ballot " + index })),
      winningDisposition: "monitor",
      consensusSummary: "The core defect is supported, with one race caveat."
    }
  };
  const repairedDeliberation = {
    agreementState: "disagreement",
    viewpoints: [
      { agentId: "gpt", perspective: "Timeout abort is missing.", primaryClaim: "gpt:c1", disposition: "accepted" },
      { agentId: "claude", perspective: "Timeout state is misclassified.", primaryClaim: "gpt:c1", disposition: "monitor" }
    ],
    voteRequired: true,
    votes: [
      { agentId: "gpt", ballot: "accepted", reason: "Direct source evidence." },
      { agentId: "claude", ballot: "monitor", reason: "Race semantics need qualification." }
    ],
    winningDisposition: "monitor",
    consensusSummary: "The core defect is supported, with one race caveat."
  };
  firstSynthesis.finalAnswer = firstSynthesis.finalAnswer.replace(/\n/g, "\\n");
  const server = await listen(async (request, response) => {
    hits += 1;
    const body = JSON.parse(await readBody(request)) as { messages?: Array<{ role?: string; content?: string }> };
    if (hits === 2) repairPrompt = body.messages?.find((message) => message.role === "user")?.content ?? "";
    const content = hits === 1 ? JSON.stringify(firstSynthesis) : JSON.stringify({ deliberation: repairedDeliberation });
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  try {
    const provider = new LiveProvider({ kind: "groq", apiKey: "local-groq-key", modelName: "groq-test", agentId: "gpt", endpoint: server.base + "/v1", timeoutMs: 2_000 });
    const synthesis = await provider.synthesize({
      question: "Should live synthesis recover schema-invalid fields?",
      context: "Original context sentinel",
      proposals: [],
      critiques: [],
      resolutionTrace,
      onOutputTrace: (trace) => traces.push({ stage: trace.stage, result: trace.result, normalizations: trace.normalizations })
    });
    assert.equal(hits, 2);
    assert.equal(repairPrompt.includes("Original context sentinel"), true);
    assert.equal(synthesis.decisionRationale.summary.length > 0, true);
    assert.equal(synthesis.deliberation.votes.length, 2);
    assert.deepEqual(synthesis.resolutionTrace, resolutionTrace);
    assert.equal(synthesis.supportingClaims.length, 1);
    assert.deepEqual(synthesis.supportingClaims[0], { statement: "Timeout does not abort underlying work.", sourceAgents: ["gpt"], supportCount: 1, challengeCount: 1, confidence: 0.9 });
    assert.equal(synthesis.confidenceBand, "low");
    assert.equal(synthesis.finalAnswer.includes("Provisional:"), true);
    assert.equal(synthesis.finalAnswer.split("\n").length, 4);
    assert.equal(traces[0].normalizations.some((note) => note.field === "finalAnswer" && note.action.includes("escaped newline")), true);
    assert.equal(synthesis.disagreements.some((item) => item.includes("gpt:c1 is challenged by claude")), true);
    assert.equal(synthesis.uncertainties.some((item) => item.includes("gpt:c1 has evidence status unchecked")), true);
    assert.equal(synthesis.nextActions[0].includes("Verify each unchecked"), true);
    assert.equal(synthesis.nextActions.length, 5);
    assert.equal(traces.length, 1);
    assert.equal(traces[0].stage, "synthesis");
    assert.equal(traces[0].result, "accepted");
    for (const field of ["resolutionTrace", "supportingClaims", "disagreements", "uncertainties", "confidenceBand", "finalAnswer", "nextActions", "decisionRationale"]) {
      assert.equal(traces[0].normalizations.some((note) => note.field === field), true);
    }
    const rejectedTrace: ResolutionTraceItem[] = [{
      claimRef: "gpt:c1",
      statement: "The timeout path reports failure without stopping underlying work.",
      disposition: "rejected",
      sourceAgents: ["gpt"],
      challengedBy: ["claude"],
      score: 0.1,
      rationale: "The source evidence contradicts this claim.",
      evidenceStatus: "contradicted"
    }];
    const rejected = await recoverSynthesis(
      "judge",
      "test-model",
      { ...firstSynthesis, deliberation: repairedDeliberation },
      { resolutionTrace: rejectedTrace },
      async () => { throw new Error("host rejection normalization should not need repair"); }
    );
    assert.deepEqual(rejected.supportingClaims, []);
    assert.equal(rejected.confidenceBand, "low");
    assert.equal(rejected.finalAnswer.includes("No claims accepted"), true);
    assert.equal(rejected.nextActions.some((item) => item.includes("Reassess rejected claims")), true);
    const aliasDeliberation = {
      ...repairedDeliberation,
      viewpoints: repairedDeliberation.viewpoints.map((item, index) => ({ ...item, disposition: index === 1 ? "reject" : "accept" })),
      votes: repairedDeliberation.votes.map((item, index) => ({ ...item, ballot: index === 1 ? "reject" : "accept" })),
      winningDisposition: "accept"
    };
    const aliasNormalizations: string[] = [];
    const normalizedAliases = await recoverSynthesis(
      "judge",
      "test-model",
      { ...firstSynthesis, deliberation: aliasDeliberation },
      { resolutionTrace, onTrace: (trace) => aliasNormalizations.push(...trace.normalizations.map((note) => note.field)) },
      async () => { throw new Error("known enum aliases should normalize without another provider call"); }
    );
    assert.deepEqual(normalizedAliases.deliberation.viewpoints.map((item) => item.disposition), ["accepted", "rejected"]);
    assert.deepEqual(normalizedAliases.deliberation.votes.map((item) => item.ballot), ["accepted", "rejected"]);
    assert.equal(normalizedAliases.deliberation.winningDisposition, "accepted");
    assert.equal(aliasNormalizations.includes("deliberation"), true);
  } finally {
    await server.close();
  }
});
test("ollama propose reads, fails, and aborts against a local fake server", { timeout: 8_000 }, async () => {
  const requests: Array<{ url: string; status: number }> = [];
  let mode: "ok" | "fail" | "hang" = "ok";
  let arrived = false;
  const server = await listen(async (request, response) => {
    requests.push({ url: request.url ?? "", status: mode === "fail" ? 500 : 200 });
    if (mode === "hang") {
      arrived = true;
      request.on("error", () => undefined);
      return;
    }
    await readBody(request);
    if (mode === "fail") {
      response.writeHead(500);
      response.end("no");
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ message: { content: proposalJson("gpt", "llama3.1:8b") } }));
  });
  try {
    const provider = createOllamaProvider({
      agentId: "gpt",
      baseUrl: server.base,
      systemPrompt: "Return JSON only."
    });
    assert.equal(provider.endpoint, server.base);
    const proposal = await provider.propose({
      question: "Should Ollama accept the local fake server?",
      context: "",
      peers: ["claude", "grok"]
    });
    assert.equal(proposal.agentId, "gpt");
    assert.equal(proposal.claims.length >= 2, true);

    mode = "fail";
    await assert.rejects(provider.propose({
      question: "Should a failed Ollama fake server fail this seat?",
      context: "",
      peers: ["claude", "grok"]
    }), /ollama request failed with 500/);

    mode = "hang";
    const controller = new AbortController();
    const pending = provider.propose({
      question: "Should aborting Ollama stop the fake server call?",
      context: "",
      peers: ["claude", "grok"],
      signal: controller.signal
    });
    await waitFor(() => arrived);
    controller.abort();
    await assert.rejects(pending, /aborted/);
    assert.deepEqual(requests.map((item) => item.url), ["/api/chat", "/api/chat", "/api/chat"]);
  } finally {
    await server.close();
  }
});

function proposalJson(agentId: AgentId, model: string): string {
  return JSON.stringify({
    agentId,
    model,
    stance: "Keep the provider call on the local fake.",
    summary: "The seat returned a schema-valid proposal from the fake server.",
    claims: [
      {
        id: `${agentId}:c1`,
        statement: "The fake server answered this seat.",
        rationale: "The test posted to the local listener.",
        confidence: 0.8,
        risk: "A live vendor would spend a paid call.",
        evidenceIds: []
      },
      {
        id: `${agentId}:c2`,
        statement: "The response matches the vendor envelope.",
        rationale: "The handler returned the documented content field.",
        confidence: 0.7,
        risk: "A shape change would fail recovery.",
        evidenceIds: []
      }
    ],
    assumptions: ["The listener is on 127.0.0.1."],
    risks: ["A hanging response must abort."],
    confidence: 0.75
  });
}

function peers(agentId: AgentId): AgentId[] {
  return (["gpt", "claude", "grok"] as AgentId[]).filter((id) => id !== agentId);
}

function listen(handler: http.RequestListener): Promise<{ base: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      resolve({
        base: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => {
          server.closeAllConnections();
          server.close(() => done());
        })
      });
    });
  });
}

function readBody(request: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > 2_000) throw new Error("timed out waiting for the fake server");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
