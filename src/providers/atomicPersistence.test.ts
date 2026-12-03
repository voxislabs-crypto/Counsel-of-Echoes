import assert from "node:assert/strict";
import {
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  unlink,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ProviderRegistry,
  type ProviderPersistenceOperations,
} from "./registry.js";

const encryptionSecret = "atomic-persistence-test-secret-32-bytes-minimum";
const runtime = {
  openAiKey: undefined,
  anthropicKey: undefined,
  xAiKey: undefined,
  ollamaUrl: "http://localhost:11434",
  openAiModel: "gpt-default",
  anthropicModel: "claude-default",
  xAiModel: "grok-default",
};

const workingOperations: ProviderPersistenceOperations = {
  async writeAndSync(filePath, content) {
    const file = await open(filePath, "wx", 0o600);
    try {
      await file.writeFile(content, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
  },
  replace: rename,
  remove: unlink,
};

test("atomic persistence reloads the completed provider store", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-atomic-store-"));
  try {
    const registry = new ProviderRegistry(directory, encryptionSecret);
    await registry.initialize();
    await registry.save("openai", { apiKey: "sk-atomic-test-key" });
    await registry.updateModels("openai", ["atomic-model"]);

    const reloaded = new ProviderRegistry(directory, encryptionSecret);
    await reloaded.initialize();
    assert.equal(reloaded.get("openai", runtime).apiKey, "sk-atomic-test-key");
    assert.deepEqual(
      reloaded.list(runtime).find((item) => item.providerId === "openai")
        ?.models,
      ["atomic-model"],
    );
    assert.equal(
      await temporaryFiles(directory).then((files) => files.length),
      0,
    );
    if (process.platform !== "win32") {
      assert.equal(
        (await stat(path.join(directory, "registry.json"))).mode & 0o777,
        0o600,
      );
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("failed temporary-file writes preserve the existing store and clean temporary data", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-atomic-store-"));
  try {
    const original = await initializedRegistry(directory);
    const before = await storeContents(directory);
    const failing = new ProviderRegistry(directory, encryptionSecret, {
      ...workingOperations,
      async writeAndSync(filePath, content) {
        await workingOperations.writeAndSync(filePath, content);
        throw new Error(
          "simulated disk write failure containing sk-must-not-leak",
        );
      },
    });
    await failing.initialize();

    await assert.rejects(
      failing.save("openai", { apiKey: "sk-new-value" }),
      (error: unknown) => {
        assert.match(
          String(error),
          /Provider settings could not be saved safely/,
        );
        assert.equal(String(error).includes("sk-new-value"), false);
        assert.equal(String(error).includes("sk-must-not-leak"), false);
        return true;
      },
    );

    assert.equal(await storeContents(directory), before);
    assert.equal(failing.get("openai", runtime).apiKey, "sk-original-test-key");
    assert.equal(
      original.get("openai", runtime).apiKey,
      "sk-original-test-key",
    );
    assert.deepEqual(await temporaryFiles(directory), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("failed replacement preserves the existing store and removes its temporary file", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-atomic-store-"));
  try {
    await initializedRegistry(directory);
    const before = await storeContents(directory);
    let temporaryPath = "";
    const failing = new ProviderRegistry(directory, encryptionSecret, {
      ...workingOperations,
      async writeAndSync(filePath, content) {
        temporaryPath = filePath;
        await workingOperations.writeAndSync(filePath, content);
      },
      async replace() {
        throw new Error("simulated replacement failure");
      },
    });
    await failing.initialize();

    await assert.rejects(
      failing.updateModels("openai", ["should-not-replace"]),
      /Provider settings could not be saved safely/,
    );

    assert.equal(await storeContents(directory), before);
    assert.equal(failing.get("openai", runtime).apiKey, "sk-original-test-key");
    assert.deepEqual(
      failing.list(runtime).find((item) => item.providerId === "openai")
        ?.models,
      ["existing-model"],
    );
    assert.equal(
      temporaryPath.startsWith(path.join(directory, "registry.json.")),
      true,
    );
    await assert.rejects(readFile(temporaryPath, "utf8"));
    assert.deepEqual(await temporaryFiles(directory), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("overlapping persistence attempts preserve every serialized mutation", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-atomic-store-"));
  try {
    const registry = new ProviderRegistry(directory, encryptionSecret);
    await registry.initialize();

    await Promise.all([
      registry.save("openai", { apiKey: "sk-overlap-openai" }),
      registry.updateModels("openai", ["overlap-model"]),
      registry.save("anthropic", { apiKey: "sk-overlap-anthropic" }),
      registry.recordConnectionTest("openai", false),
    ]);

    const reloaded = new ProviderRegistry(directory, encryptionSecret);
    await reloaded.initialize();
    assert.equal(reloaded.get("openai", runtime).apiKey, "sk-overlap-openai");
    assert.equal(
      reloaded.get("anthropic", runtime).apiKey,
      "sk-overlap-anthropic",
    );
    const openai = reloaded
      .list(runtime)
      .find((item) => item.providerId === "openai");
    assert.deepEqual(openai?.models, ["overlap-model"]);
    assert.equal(openai?.connectionStatus, "failed");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

async function initializedRegistry(directory: string) {
  const registry = new ProviderRegistry(directory, encryptionSecret);
  await registry.initialize();
  await registry.save("openai", {
    apiKey: "sk-original-test-key",
    endpoint: "https://existing.provider.test/v1",
  });
  await registry.updateModels("openai", ["existing-model"]);
  return registry;
}

async function storeContents(directory: string) {
  return readFile(path.join(directory, "registry.json"), "utf8");
}

async function temporaryFiles(directory: string) {
  return (await readdir(directory)).filter((name) => name.endsWith(".tmp"));
}
