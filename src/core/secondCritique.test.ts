import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { CouncilService } from "./council.js";
import { RunStore } from "../store/runStore.js";
import type { RuntimeConfig } from "../providers/index.js";

test("a second critique does not run without three live sources", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "coe-critique-"));
  try {
    const store = new RunStore(path.join(dir, "runs"));
    await store.initialize();
    const council = new CouncilService(store, mockConfig());
    const record = await council.runAndWait({
      question: "Should the second critique wait for three sources?",
      mode: "mock",
      research: false,
      critiqueRounds: 2
    });
    const completed = record.events.filter((event) => event.type === "critique.completed");
    const round = record.events.find((event) => event.type === "critique.round");
    assert.deepEqual(record.configurationSnapshot?.map(({ seatId, providerId, modelId }) => ({
      seatId, providerId, modelId
    })), [
      { seatId: "gpt", providerId: "mock", modelId: "mock-gpt" },
      { seatId: "claude", providerId: "mock", modelId: "mock-claude" },
      { seatId: "grok", providerId: "mock", modelId: "mock-grok" }
    ]);
    assert.equal(completed.length, 3);
    assert.equal(round?.payload.ran, false);
    assert.equal(round?.payload.kept, "first");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function mockConfig(): RuntimeConfig {
  return {
    port: 3000,
    providerMode: "mock",
    includeVoxis: false,
    ollamaUrl: "http://127.0.0.1:9",
    openAiModel: "mock",
    anthropicModel: "mock",
    xAiModel: "mock",
    baselineAgent: "claude",
    voxisContext: false,
    voxisUrl: "http://127.0.0.1:9",
    voxisTimeoutMs: 1000,
    voxisMaxChars: 100
  };
}
