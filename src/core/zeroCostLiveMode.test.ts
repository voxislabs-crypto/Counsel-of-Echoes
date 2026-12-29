import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CouncilService } from "./council.js";
import { RunStore } from "../store/runStore.js";
import { readRuntimeConfig } from "../providers/index.js";
import { ProviderRegistry } from "../providers/registry.js";
import { SeatBindingStore } from "../providers/seatBindings.js";

const freeBindings = [
  { seatId: "gpt", providerId: "openrouter", modelId: "nvidia/nemotron-3.5-lightning:free" },
  { seatId: "claude", providerId: "openrouter", modelId: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free" },
  { seatId: "grok", providerId: "openrouter", modelId: "nvidia/nemotron-3.5-super-vl:free" },
  { seatId: "judge", providerId: "openrouter", modelId: "recursive/flint-v1.1:free" }
] as const;

test("live mode uses explicit zero-cost seat bindings instead of legacy paid provider keys", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "coe-zero-cost-live-"));
  try {
    const registry = new ProviderRegistry(path.join(dir, "providers"), "test-only-encryption-secret-that-is-long-enough");
    await registry.initialize();
    await registry.save("openrouter", { apiKey: "sk-or-test-key" });
    await registry.updateModels("openrouter", freeBindings.map((binding) => binding.modelId));

    const seats = new SeatBindingStore(path.join(dir, "seats"));
    await seats.initialize();
    await seats.save([...freeBindings]);

    const config = { ...readRuntimeConfig(), providerMode: "live" as const };
    const council = new CouncilService(new RunStore(path.join(dir, "runs")), config, undefined, registry, seats);
    const providers = council.createCollaborationProviders("live");

    assert.deepEqual(providers.map(({ agentId, providerName, modelName, mode }) => ({
      agentId, providerName, modelName, mode
    })), [
      { agentId: "gpt", providerName: "openrouter", modelName: freeBindings[0].modelId, mode: "live" },
      { agentId: "claude", providerName: "openrouter", modelName: freeBindings[1].modelId, mode: "live" },
      { agentId: "grok", providerName: "openrouter", modelName: freeBindings[2].modelId, mode: "live" }
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("zero-cost live mode rejects a paid or unverified seat binding", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "coe-zero-cost-guard-"));
  try {
    const registry = new ProviderRegistry(path.join(dir, "providers"), "test-only-encryption-secret-that-is-long-enough");
    await registry.initialize();
    await registry.save("openrouter", { apiKey: "sk-or-test-key" });
    await registry.updateModels("openrouter", ["meta/muse-ember-1.1", ...freeBindings.map((binding) => binding.modelId)]);

    const seats = new SeatBindingStore(path.join(dir, "seats"));
    await seats.initialize();
    await seats.save([
      { ...freeBindings[0], modelId: "meta/muse-ember-1.1" },
      ...freeBindings.slice(1)
    ]);

    const config = { ...readRuntimeConfig(), providerMode: "live" as const };
    const council = new CouncilService(new RunStore(path.join(dir, "runs")), config, undefined, registry, seats);
    assert.throws(() => council.createCollaborationProviders("live"), /only permits verified OpenRouter :free/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
