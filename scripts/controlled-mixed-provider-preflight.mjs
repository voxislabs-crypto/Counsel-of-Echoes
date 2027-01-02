import "dotenv/config";
import { ProviderRegistry } from "../dist/providers/registry.js";
import { SeatBindingStore } from "../dist/providers/seatBindings.js";
import { readRuntimeConfig } from "../dist/providers/index.js";

const staged = [
  { seatId: "gpt", providerId: "openai", modelId: "gpt-5.4-mini" },
  { seatId: "claude", providerId: "cloudflare", modelId: "@cf/zai-org/glm-4.7-flash" },
  { seatId: "grok", providerId: "groq", modelId: "openai/gpt-oss-120b" },
  { seatId: "judge", providerId: "cohere", modelId: "command-a-plus-05-2026" }
];

const config = readRuntimeConfig();
const registry = new ProviderRegistry();
await registry.initialize();
const saved = new SeatBindingStore();
await saved.initialize();
const providerDetails = new Map(registry.list(config).map((item) => [item.providerId, item]));

const issues = [];
if (config.providerMode !== "live") issues.push(`Expected live provider mode; found ${config.providerMode}.`);

for (const binding of staged) {
  const provider = providerDetails.get(binding.providerId);
  if (!provider) {
    issues.push(`${binding.seatId}: provider ${binding.providerId} is not registered.`);
    continue;
  }
  if (!provider.enabled) issues.push(`${binding.seatId}: provider ${binding.providerId} is disabled.`);
  if (!provider.configured || !provider.hasCredential) issues.push(`${binding.seatId}: provider ${binding.providerId} has no configured credential.`);
  if (!provider.models.includes(binding.modelId)) issues.push(`${binding.seatId}: model ${binding.modelId} is absent from the current provider catalog.`);
  if (provider.connectionStatus !== "connected") issues.push(`${binding.seatId}: provider connection status is ${provider.connectionStatus}, not connected.`);
}

const savedBindings = saved.getBindings().map(({ seatId, providerId, modelId }) => ({ seatId, providerId, modelId }));
const result = {
  mode: "preflight_only_no_api_calls",
  liveMode: config.providerMode,
  stagedProfile: staged,
  distinctVotingProviders: new Set(staged.filter((x) => x.seatId !== "judge").map((x) => x.providerId)).size,
  savedAssignmentsUnchanged: true,
  savedBindings,
  checks: issues.length === 0 ? "passed" : "blocked",
  issues
};

console.log(JSON.stringify(result, null, 2));
if (issues.length) process.exitCode = 1;
