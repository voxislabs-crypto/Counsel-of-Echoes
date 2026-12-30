import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { getEnabledAgentIds } from "../core/agents.js";
import { createBoundProviders, createProviderForAgent, createProviders, readProviderMode, type RuntimeConfig } from "./index.js";
import { ProviderRegistry } from "./registry.js";
import type { CouncilProvider } from "./types.js";

const seats = ["gpt", "claude", "grok"] as const;

test("provider mode defaults to live and only selects mock explicitly", () => {
  assert.equal(readProviderMode(undefined), "live");
  assert.equal(readProviderMode("live"), "live");
  assert.equal(readProviderMode("mock"), "mock");
  assert.throws(() => readProviderMode("unexpected"), /Unsupported COE_PROVIDER_MODE/);
});

test("includeVoxis cannot add a seat in mock, live, or ollama mode", () => {
  const mock = createProviders(config({ providerMode: "mock", includeVoxis: true }));
  const ollama = createProviders(config({ providerMode: "ollama", includeVoxis: true }));
  const live = createProviders(config({
    providerMode: "live",
    includeVoxis: true,
    openAiKey: "sk-openai",
    anthropicKey: "sk-anthropic",
    xAiKey: "sk-xai"
  }));
  for (const providers of [mock, live, ollama]) assertSeats(providers);
  assert.deepEqual(getEnabledAgentIds(true), [...seats]);
  assert.deepEqual(getEnabledAgentIds(false), [...seats]);
});

test("live mode fails closed instead of substituting mock seats", () => {
  assert.throws(
    () => createProviders(config({ providerMode: "live", includeVoxis: true })),
    /credentials are missing for the gpt seat/
  );
  assert.throws(
    () => createProviders(config({ providerMode: "live", openAiKey: "sk-openai" })),
    /credentials are missing for the claude seat/
  );

  const live = createProviders(config({
    providerMode: "live",
    openAiKey: "sk-openai",
    anthropicKey: "sk-anthropic",
    xAiKey: "sk-xai"
  }));
  assert.deepEqual(live.map(describe), [
    ["gpt", "live"],
    ["claude", "live"],
    ["grok", "live"]
  ]);
});

test("a request for voxis does not construct a voxis council provider", () => {
  const provider = createProviderForAgent(config({ includeVoxis: true, providerMode: "mock" }), "voxis");
  assert.equal(provider.agentId, "gpt");
  assert.notEqual(provider.agentId, "voxis");
});

test("saved bindings stay three seats when includeVoxis is set", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "coe-seat-contract-"));
  try {
    const registry = new ProviderRegistry(dir, "test-encryption-key-material-32-bytes-minimum");
    await registry.initialize();
    const runtime = config({
      includeVoxis: true,
      openAiKey: "sk-openai",
      anthropicKey: "sk-anthropic",
      xAiKey: "sk-xai"
    });

    const ollama = createBoundProviders(runtime, registry, [
      { seatId: "grok", providerId: "ollama", modelId: "qwen2.5:7b" },
      { seatId: "gpt", providerId: "ollama", modelId: "llama3.1:8b" },
      { seatId: "claude", providerId: "ollama", modelId: "mistral:7b" }
    ]);
    assert.deepEqual(ollama.map((provider) => provider.agentId), ["grok", "gpt", "claude"]);
    assert.equal(ollama.every((provider) => provider.mode === "ollama"), true);

    const mixed = createBoundProviders(runtime, registry, [
      { seatId: "gpt", providerId: "openai", modelId: "gpt-test" },
      { seatId: "claude", providerId: "anthropic", modelId: "claude-test" },
      { seatId: "grok", providerId: "xai", modelId: "grok-test" }
    ]);
    assertSeats(mixed);
    assert.deepEqual(mixed.map(describe), [
      ["gpt", "live"],
      ["claude", "live"],
      ["grok", "live"]
    ]);
    const withJudge = createBoundProviders(runtime, registry, [
      { seatId: "gpt", providerId: "openai", modelId: "gpt-test" },
      { seatId: "claude", providerId: "anthropic", modelId: "claude-test" },
      { seatId: "grok", providerId: "xai", modelId: "grok-test" },
      { seatId: "judge", providerId: "openai", modelId: "gpt-test" }
    ]);
    assert.deepEqual(withJudge.map((provider) => provider.agentId), ["gpt", "claude", "grok"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the chamber does not treat voxis as a reasoning card", async () => {
  const { readFile } = await import("node:fs/promises");
  const app = await readFile(new URL("../../public/app.js", import.meta.url), "utf8");
  const page = await readFile(new URL("../../public/index.html", import.meta.url), "utf8");
  assert.match(app, /agent\.id !== "voxis"/);
  assert.doesNotMatch(app, /includeVoxis/);
  assert.match(page, /id="cancel-button"/);
  assert.match(app, /\/api\/runs\/\$\{state\.runId\}\/cancel/);
  assert.match(app, /X-COE-CSRF/);
});

function config(overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    port: 3000,
    providerMode: "mock",
    includeVoxis: true,
    ollamaUrl: "http://127.0.0.1:9",
    openAiModel: "gpt-test",
    anthropicModel: "claude-test",
    xAiModel: "grok-test",
    baselineAgent: "claude",
    voxisContext: false,
    voxisUrl: "http://127.0.0.1:9",
    voxisTimeoutMs: 200,
    voxisMaxChars: 500,
    ...overrides
  };
}

function describe(provider: CouncilProvider): [string, string] {
  return [provider.agentId, provider.mode];
}

function assertSeats(providers: CouncilProvider[]): void {
  assert.equal(providers.length, 3);
  assert.deepEqual(providers.map((provider) => provider.agentId), [...seats]);
  assert.equal(providers.some((provider) => provider.agentId === "voxis"), false);
}
