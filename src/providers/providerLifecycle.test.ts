import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ProviderRegistry } from "./registry.js";

const encryptionSecret = "credential-lifecycle-test-secret-32-bytes-minimum";
const wrongSecret = "different-credential-test-secret-32-bytes-minimum";
const runtime = {
  openAiKey: undefined,
  anthropicKey: undefined,
  xAiKey: undefined,
  ollamaUrl: "http://localhost:11434",
  openAiModel: "gpt-default",
  anthropicModel: "claude-default",
  xAiModel: "grok-default",
};

test("replacement updates a saved credential and resets its connection status", async () => {
  const directory = await temporaryRegistry();
  try {
    const registry = directory.registry;
    await registry.save("openai", { apiKey: "sk-original-test-key" });
    await registry.updateModels("openai", ["original-model"]);

    await registry.save("openai", { apiKey: "sk-replacement-test-key" });

    assert.equal(registry.get("openai", runtime).apiKey, "sk-replacement-test-key");
    const provider = registry.list(runtime).find((item) => item.providerId === "openai");
    assert.equal(provider?.connectionStatus, "untested");
    assert.deepEqual(provider?.models, ["original-model"]);
    assert.equal((await directory.disk()).includes("sk-replacement-test-key"), false);
  } finally {
    await directory.remove();
  }
});

test("endpoint changes preserve a saved credential only after explicit confirmation", async () => {
  const directory = await temporaryRegistry();
  try {
    const { registry } = directory;
    await registry.save("openai", {
      apiKey: "sk-endpoint-test-key",
      endpoint: "https://first.provider.test/v1",
    });
    await registry.updateModels("openai", ["first-model"]);
    const before = await directory.disk();

    await assert.rejects(
      registry.save("openai", { endpoint: "https://second.provider.test/v1" }),
      /Re-enter the provider API key or explicitly confirm/,
    );
    assert.equal(await directory.disk(), before);
    assert.equal(registry.get("openai", runtime).endpoint, "https://first.provider.test/v1");
    assert.equal(registry.get("openai", runtime).apiKey, "sk-endpoint-test-key");

    await registry.save("openai", {
      endpoint: "https://second.provider.test/v1",
      confirmEndpointChange: true,
    });
    const provider = registry.list(runtime).find((item) => item.providerId === "openai");
    assert.equal(registry.get("openai", runtime).apiKey, "sk-endpoint-test-key");
    assert.equal(provider?.endpoint, "https://second.provider.test/v1");
    assert.equal(provider?.connectionStatus, "untested");
    assert.deepEqual(provider?.models, [runtime.openAiModel]);
  } finally {
    await directory.remove();
  }
});

test("re-entering a key can replace it while changing the endpoint", async () => {
  const directory = await temporaryRegistry();
  try {
    await directory.registry.save("openai", {
      apiKey: "sk-old-endpoint-key",
      endpoint: "https://first.provider.test/v1",
    });

    await directory.registry.save("openai", {
      apiKey: "sk-new-endpoint-key",
      endpoint: "https://second.provider.test/v1",
    });

    assert.equal(directory.registry.get("openai", runtime).apiKey, "sk-new-endpoint-key");
    assert.equal(
      directory.registry.get("openai", runtime).endpoint,
      "https://second.provider.test/v1",
    );
  } finally {
    await directory.remove();
  }
});

test("explicit removal deletes only the saved credential and preserves endpoint configuration", async () => {
  const directory = await temporaryRegistry();
  try {
    await directory.registry.save("openai", {
      apiKey: "sk-remove-test-key",
      endpoint: "https://saved.provider.test/v1",
      enabled: false,
    });
    await directory.registry.updateModels("openai", ["retained-model"]);

    assert.equal(await directory.registry.removeCredential("openai"), true);
    assert.equal(await directory.registry.removeCredential("openai"), false);

    const reloaded = new ProviderRegistry(directory.path, encryptionSecret);
    await reloaded.initialize();
    const provider = reloaded.list(runtime).find((item) => item.providerId === "openai");
    assert.equal(provider?.credentialSource, "none");
    assert.equal(provider?.hasCredential, false);
    assert.equal(provider?.endpoint, "https://saved.provider.test/v1");
    assert.equal(provider?.enabled, false);
    assert.equal(provider?.connectionStatus, "untested");
    assert.deepEqual(provider?.models, ["retained-model"]);
  } finally {
    await directory.remove();
  }
});

test("startup rejects an unusable encryption key without rewriting the credential store", async () => {
  const directory = await temporaryRegistry();
  try {
    await directory.registry.save("anthropic", { apiKey: "sk-ant-preserve-test-key" });
    const before = await directory.disk();

    const wrongRegistry = new ProviderRegistry(directory.path, wrongSecret);
    await assert.rejects(
      wrongRegistry.initialize(),
      /Saved provider credentials could not be decrypted/,
    );
    assert.equal(await directory.disk(), before);

    const restored = new ProviderRegistry(directory.path, encryptionSecret);
    await restored.initialize();
    assert.equal(restored.get("anthropic", runtime).apiKey, "sk-ant-preserve-test-key");
  } finally {
    await directory.remove();
  }
});

async function temporaryRegistry() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-credential-lifecycle-"));
  const registry = new ProviderRegistry(directory, encryptionSecret);
  await registry.initialize();
  return {
    path: directory,
    registry,
    disk: () => readFile(path.join(directory, "registry.json"), "utf8"),
    remove: () => rm(directory, { recursive: true, force: true }),
  };
}
