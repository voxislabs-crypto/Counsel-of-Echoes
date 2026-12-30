import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { CouncilService } from "../core/council.js";
import type { RuntimeConfig } from "../providers/index.js";
import { MockProvider } from "../providers/mockProvider.js";
import { RunStore } from "../store/runStore.js";
import { RunStoreBlackboardAdapter } from "./collaborationBlackboard.js";
import { fixturePlanningTool, runPlanningSession } from "./planningOrchestrator.js";

const question = "Should the council plan a change before anyone touches the repository?";

test("workspace mode mirrors the chamber without changing its verdict", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "coe-chamber-workspace-"));
  try {
    const plain = new RunStore(path.join(directory, "plain"));
    const mirrored = new RunStore(path.join(directory, "mirrored"));
    await plain.initialize();
    await mirrored.initialize();
    const baseline = await new CouncilService(plain, mockConfig()).runAndWait({ question, mode: "mock", research: false });
    const recorded = await new CouncilService(mirrored, mockConfig()).runAndWait({
      question,
      mode: "mock",
      research: false,
      workspace: true
    });
    assert.equal(baseline.synthesis?.finalAnswer, recorded.synthesis?.finalAnswer);
    assert.equal(baseline.synthesis?.confidenceBand, recorded.synthesis?.confidenceBand);
    assert.deepEqual(baseline.synthesis?.resolutionTrace, recorded.synthesis?.resolutionTrace);
    assert.equal(baseline.events.some((event) => event.type === "collaboration.chamber.opened"), false);

    const board = new RunStoreBlackboardAdapter(mirrored);
    const shared = await board.readCouncilWorkspace({ runId: recorded.runId });
    const gpt = await board.readSeatWorkspace({ runId: recorded.runId, seatId: "gpt" });
    const claude = await board.readSeatWorkspace({ runId: recorded.runId, seatId: "claude" });
    assert.equal(shared.contributions.length, 3);
    assert.equal(shared.challenges.length, 3);
    assert.deepEqual(shared.resolutionTrace, recorded.synthesis?.resolutionTrace);
    assert.equal(shared.confidence?.confidenceBand, recorded.synthesis?.confidenceBand);
    assert.equal(JSON.stringify(shared).includes("private-draft:"), false);
    assert.equal(gpt.privateNotes.some((note) => note.body === "private-draft:gpt"), true);
    assert.equal(JSON.stringify(claude.privateNotes).includes("private-draft:gpt"), false);
    assert.equal((await board.readSnapshot({ runId: recorded.runId })).scopeId.startsWith("chamber-"), true);
    await assert.rejects(() => new RunStoreBlackboardAdapter(plain).readSnapshot({ runId: baseline.runId }));
    for (const line of recorded.synthesis?.disagreements ?? []) {
      assert.equal(shared.dissent.some((item) => item.statement === line), true);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("planning seats research in parallel, critique through the blackboard, and leave Forge untouched", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "coe-planning-"));
  try {
    const store = new RunStore(directory);
    await store.initialize();
    const board = new RunStoreBlackboardAdapter(store);
    const result = await runPlanningSession({
      store,
      board,
      providers: [new MockProvider("gpt"), new MockProvider("claude"), new MockProvider("grok")],
      objective: "Plan a read-only research path for the council blackboard without applying patches.",
      tool: fixturePlanningTool()
    });
    const run = store.getRun(result.runId);
    assert.ok(run);
    assert.equal(result.forgeInvoked, false);
    assert.equal(result.forgeAuthority, "none");
    assert.equal(result.parallelResearch, true);
    assert.equal(result.resolutionTrace.length > 0, true);
    assert.equal(result.confidence.confidenceBand, run.synthesis?.confidenceBand);
    assert.deepEqual(result.resolutionTrace, run.synthesis?.resolutionTrace);
    assert.equal(run.events.some((event) => event.type.includes("patch") || event.type.includes("forge")), false);

    const researchIds = run.events
      .filter((event) => event.type === "collaboration.work.queued" && (event.payload.item as { kind?: string }).kind === "research")
      .map((event) => (event.payload.item as { workItemId: string }).workItemId);
    assert.equal(researchIds.length, 3);
    const started = run.events.filter((event) => event.type === "collaboration.work.started" && researchIds.includes(String(event.payload.workItemId)));
    const completed = run.events.filter((event) => event.type === "collaboration.work.completed" && researchIds.includes(String(event.payload.workItemId)));
    assert.equal(Math.max(...started.map((event) => event.seq)) < Math.min(...completed.map((event) => event.seq)), true);

    const shared = await board.readCouncilWorkspace({ runId: result.runId });
    const claude = await board.readSeatWorkspace({ runId: result.runId, seatId: "claude" });
    assert.equal(shared.findings.some((finding) => finding.summary.includes("Sequence the work before any repository change")), true);
    assert.equal(shared.findings.some((finding) => finding.summary.includes("Keep the dissent visible")), true);
    assert.equal(shared.challenges.length, 3);
    assert.equal(JSON.stringify(shared).includes("private-draft:"), false);
    assert.equal(JSON.stringify(claude.privateNotes).includes("private-draft:gpt"), false);
    assert.equal(run.events.filter((event) => event.type === "collaboration.challenge.recorded").length, 3);
    assert.equal(run.events.some((event) => event.type === "collaboration.chamber.closed"), true);
    assert.equal(run.events.findIndex((event) => event.type === "collaboration.chamber.closed") >
      run.events.findIndex((event) => event.type === "collaboration.challenge.recorded"), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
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
test("a live research-source failure is recorded without aborting the other seats or the plan", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "coe-planning-source-failure-"));
  try {
    const store = new RunStore(directory);
    await store.initialize();
    const board = new RunStoreBlackboardAdapter(store);
    const fixture = fixturePlanningTool();
    const result = await runPlanningSession({
      store,
      board,
      providers: [new MockProvider("gpt"), new MockProvider("claude"), new MockProvider("grok")],
      objective: "Plan a read-only research path and preserve source failures as explicit operational gaps.",
      tool: {
        name: "live-research-test",
        async search(input) {
          if (input.seatId === "claude") throw new Error("Fetch timed out");
          return fixture.search(input);
        }
      }
    });

    const run = store.getRun(result.runId);
    assert.equal(run?.status, "completed");
    assert.deepEqual(result.researchWarnings, ["claude: Fetch timed out"]);
    assert.equal(run?.events.some((event) =>
      event.type === "research.failed" && event.agentId === "claude" &&
      String(event.payload.message).includes("Fetch timed out")
    ), true);
    assert.equal(run?.proposals.length, 3);
    assert.equal(result.forgeInvoked, false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
