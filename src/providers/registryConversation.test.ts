import assert from "node:assert/strict";
import test from "node:test";
import { readRuntimeConfig } from "./index.js";
import { ProviderRegistry } from "./registry.js";
import { createRegistryConversationCompleter } from "./registryConversation.js";

test("registry conversation falls back to deterministic mock mode when no seat is assigned", async () => {
  const config = { ...readRuntimeConfig(), providerMode: "mock" as const };
  const registry = new ProviderRegistry("unused");
  const completer = createRegistryConversationCompleter(config, registry, []);
  assert.equal(completer.mode, "mock");
  assert.match(await completer.complete({
    system: "mock",
    messages: [{ role: "user", content: "Hello CoE." }]
  }), /Hello CoE/);
});

test("registry conversation still requires an explicit binding outside mock mode", () => {
  const config = { ...readRuntimeConfig(), providerMode: "live" as const };
  const registry = new ProviderRegistry("unused");
  assert.throws(
    () => createRegistryConversationCompleter(config, registry, []),
    /Assign a provider and model to Architect/
  );
});
