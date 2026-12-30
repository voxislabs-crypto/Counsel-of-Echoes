import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runRequestSchema } from "../core/schemas.js";
import type { ConversationCompleter } from "../providers/conversationComplete.js";
import type { ProviderMode } from "../providers/types.js";
import type { EvidenceBundle } from "../research/schemas.js";
import { renderEvidenceData } from "../research/service.js";
import { buildSourceQuery } from "../research/searchText.js";
import { RunStoreBlackboardAdapter } from "../intelligence/collaborationBlackboard.js";
import { fixturePlanningTool, runPlanningSession } from "../intelligence/planningOrchestrator.js";
import { MockProvider } from "../providers/mockProvider.js";
import { RunStore } from "../store/runStore.js";
import type { CompetenceDecision, CompetenceInput } from "./competence.js";
import { lookupClarifyCopy, offerSuffix } from "./deliberation.js";
import { ForgeBridge } from "../forge/bridge.js";
import { conversationMessageSchema, pendingDeliberationSchema } from "./schemas.js";
import { ConversationPersistError, ConversationService, type DeliberationStarter } from "./service.js";
import { ConversationStore, writeAtomic } from "./store.js";

const here = path.dirname(fileURLToPath(import.meta.url));

const stubBundle: EvidenceBundle = {
  items: [{
    id: "eve-1",
    sourceUrl: "https://example.test/everest",
    retrievedAt: "2026-01-01T00:00:00.000Z",
    title: "Mount Everest",
    excerpt: "The official height is 8848 metres.",
    sourceKind: "fixture"
  }],
  query: "stub",
  status: "ok"
};

type Harness = {
  dir: string;
  runs: RunStore;
  conversations: ConversationStore;
  service: ConversationService;
  calls: unknown[];
  completions: Array<{ system: string; contents: string[] }>;
  gathers: Array<{ query: string; mode: ProviderMode }>;
  plans: string[];
};

async function harness(options: {
  complete?: ConversationCompleter["complete"];
  recentLimit?: number;
  competence?: (input: CompetenceInput) => CompetenceDecision;
  writer?: (target: string, contents: string) => Promise<void>;
  forge?: ForgeBridge | null;
  gather?: (input: { query: string; mode: ProviderMode }) => Promise<EvidenceBundle>;
  planning?: boolean;
} = {}): Promise<Harness> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "coe-thread-"));
  const runs = new RunStore(path.join(dir, "runs"));
  await runs.initialize();
  const conversations = new ConversationStore(path.join(dir, "conversations"), { writer: options.writer });
  await conversations.initialize();
  const calls: unknown[] = [];
  const completions: Array<{ system: string; contents: string[] }> = [];
  const gathers: Array<{ query: string; mode: ProviderMode }> = [];
  const plans: string[] = [];
  const board = new RunStoreBlackboardAdapter(runs);
  const council: DeliberationStarter = {
    async startRun(input: unknown) {
      calls.push(input);
      const request = runRequestSchema.parse(input);
      const record = runs.createRun(request);
      await runs.appendEvent(record.runId, {
        runId: record.runId,
        type: "run.started",
        payload: { question: request.question }
      });
      return { runId: record.runId };
    }
  };
  const completer: ConversationCompleter = {
    providerName: "mock",
    modelName: "mock-conversation",
    mode: "mock",
    complete: options.complete ?? (async ({ system, messages }) => {
      completions.push({ system, contents: messages.map((message) => message.content) });
      const last = [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
      return `Still in the thread. ${last.slice(0, 180)}`;
    })
  };
  const service = new ConversationService(conversations, council, completer, runs, {
    recentLimit: options.recentLimit,
    competence: options.competence,
    forge: options.forge,
    orchestrate: options.planning ? {
      async plan(input: { objective: string }) {
        plans.push(input.objective);
        return runPlanningSession({
          store: runs,
          board,
          providers: [new MockProvider("gpt"), new MockProvider("claude"), new MockProvider("grok")],
          objective: input.objective,
          tool: fixturePlanningTool()
        });
      }
    } : null,
    gather: options.gather ?? (async (input) => {
      gathers.push(input);
      return { ...stubBundle, query: input.query };
    })
  });
  return { dir, runs, conversations, service, calls, completions, gathers, plans };
}

test("a conversation continues across turns without a council run", async () => {
  const { dir, service, calls, completions } = await harness();

  try {
    const created = await service.create();
    const first = await service.postMessage(created.conversationId, "The harbor vote uses a paper ballot.");
    const second = await service.postMessage(created.conversationId, "Why is that better than a show of hands?");
    assert.equal(calls.length, 0);
    assert.equal(second.conversation.messages.map((message) => message.seq).join(","), "0,1,2,3");
    assert.match(completions[1]?.contents.join("\n") ?? "", /paper ballot/);
    assert.equal(first.turn.status, "completed");
    assert.equal(second.conversation.deliberations.length, 0);

    const reloaded = new ConversationStore(path.join(dir, "conversations"));
    await reloaded.initialize();
    assert.equal(reloaded.get(created.conversationId)?.messages.length, 4);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("older turns fold into the summary instead of staying in every model call", async () => {
  const { dir, service, completions } = await harness({ recentLimit: 2 });

  try {
    const created = await service.create();
    await service.postMessage(created.conversationId, "Alpha harbor ballot stays in the early summary.");
    await service.postMessage(created.conversationId, "Beta follows the first point.");
    await service.postMessage(created.conversationId, "Gamma asks what changed.");
    const last = completions.at(-1);
    assert.ok(last);
    assert.equal(last.contents.some((content) => content.includes("Alpha harbor ballot")), false);
    assert.match(last.system, /Folded background from earlier turns/);
    assert.match(last.system, /Alpha harbor ballot/);
    const saved = await service.get(created.conversationId);
    assert.ok(saved?.events.some((event) => event.type === "context.folded"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("completed prior artifacts from the current conversation are added to chamber context with provenance", async () => {
  const { dir, service, calls, conversations } = await harness();
  try {
    const created = await service.create();
    const record = conversations.get(created.conversationId);
    assert.ok(record);
    record.messages.push({
      messageId: "prior-verdict-message",
      seq: 0,
      role: "assistant",
      kind: "interpretation",
      content: "Earlier verdict: preserve append-only event history.",
      createdAt: "2026-12-13T10:00:00.000Z",
      deliberation: {
        runId: "prior-run",
        status: "completed",
        question: "Should the event log be append-only?"
      }
    });
    record.deliberations.push({
      runId: "prior-run",
      question: "Should the event log be append-only?",
      status: "completed",
      startedAt: "2026-12-13T09:59:00.000Z",
      completedAt: "2026-12-13T10:00:00.000Z",
      incorporatedAt: "2026-12-13T10:00:00.000Z"
    });
    await conversations.commit(record);

    const started = await service.postMessage(
      created.conversationId,
      "Run the council on whether the event log should remain the source of truth",
      "mock"
    );
    assert.equal(calls.length, 1);
    const request = calls[0] as { context: string };
    assert.match(request.context, /preserve append-only event history/);
    const assembled = started.conversation.events.find((event) => event.type === "context.assembled");
    assert.ok(assembled);
    assert.equal(assembled?.payload.priorArtifactCount, 1);
    const sources = assembled?.payload.sources as Array<{ kind: string; reference: string | null }>;
    assert.ok(sources.some((source) => source.kind === "prior_artifact" && source.reference?.endsWith("#prior-verdict-message")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("explicit deliberation links a run and a later turn stays conversational", async () => {
  const { dir, runs, service, calls, completions } = await harness();

  try {
    const created = await service.create();
    const started = await service.postMessage(
      created.conversationId,
      "Run the council on whether the event log should be the source of truth",
      "mock"
    );
    assert.equal(calls.length, 1);
    assert.equal(completions.length, 0);
    const request = calls[0] as { question: string; research: boolean; context: string };
    assert.equal(request.research, false);
    assert.match(request.question, /event log/);
    assert.equal(started.turn.status, "deliberating");
    assert.equal(started.conversation.deliberations[0]?.status, "running");
    const runId = started.conversation.deliberations[0].runId;

    const continued = await service.postMessage(created.conversationId, "What are we overlooking in the wording?");
    assert.equal(calls.length, 1);
    assert.equal(continued.turn.status, "completed");

    await runs.appendEvent(runId, {
      runId,
      type: "synthesis.completed",
      payload: {
        synthesis: {
          finalAnswer: "Keep the event log as the source of truth.",
          confidenceBand: "medium",
          disagreements: ["A queue is simpler."],
          uncertainties: ["Disk loss is untested."]
        }
      }
    });
    await runs.setStatus(runId, "completed");
    const incorporated = await service.get(created.conversationId);
    const verdict = incorporated?.messages.at(-1);
    assert.equal(incorporated?.deliberations[0]?.status, "completed");
    assert.match(verdict?.content ?? "", /Keep the event log/);
    assert.match(verdict?.content ?? "", /Nothing was executed/);
    assert.equal(verdict?.kind, "interpretation");

    const reloaded = new RunStore(path.join(dir, "runs"));
    await reloaded.initialize();
    assert.equal((await reloaded.readRun(runId))?.status, "completed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failed or missing deliberation does not close the conversation", async () => {
  const { dir, runs, service } = await harness();

  try {
    service.watchRuns(runs);
    const created = await service.create();
    const started = await service.postMessage(
      created.conversationId,
      "Run the council on whether receipts should live in the log",
      "mock"
    );
    const runId = started.conversation.deliberations[0].runId;
    await runs.appendEvent(runId, {
      runId,
      type: "run.failed",
      payload: { message: "seat timed out" }
    });
    await service.whenIdle();
    const failed = await service.get(created.conversationId);
    assert.equal(failed?.deliberations[0]?.status, "failed");
    assert.match(failed?.messages.at(-1)?.content ?? "", /seat timed out/);
    assert.doesNotMatch(failed?.messages.at(-1)?.content ?? "", /Verdict:/);

    const retried = await service.postMessage(created.conversationId, "Keep talking about the receipt shape.");
    assert.equal(retried.turn.status, "completed");
    assert.equal(retried.conversation.messages[0]?.content.includes("receipts"), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a completed run without a verdict is not reported as success", async () => {
  const { dir, runs, service } = await harness();

  try {
    const created = await service.create();
    const started = await service.postMessage(
      created.conversationId,
      "Run the council on whether a missing verdict should fail closed",
      "mock"
    );
    await runs.setStatus(started.conversation.deliberations[0].runId, "completed");
    const incorporated = await service.get(created.conversationId);
    assert.equal(incorporated?.deliberations[0]?.status, "failed");
    assert.match(incorporated?.messages.at(-1)?.content ?? "", /without a verdict/);
    assert.doesNotMatch(incorporated?.messages.at(-1)?.content ?? "", /Verdict:/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an offer waits for confirmation and a declined offer does not start a run", async () => {
  const { dir, service, calls } = await harness();

  try {
    const created = await service.create();
    const offered = await service.postMessage(
      created.conversationId,
      "Should we keep the queue or switch to a log, and what tradeoffs matter?"
    );
    assert.equal(calls.length, 0);
    assert.equal(offered.turn.status, "offered");
    assert.match(offered.conversation.messages.at(-1)?.content ?? "", /Reply yes/);
    assert.ok(offered.conversation.pendingDeliberation);

    const accepted = await service.postMessage(created.conversationId, "yes");
    assert.equal(calls.length, 1);
    assert.equal((calls[0] as { research: boolean }).research, false);
    assert.equal(accepted.turn.status, "deliberating");
    assert.equal(accepted.conversation.pendingDeliberation, null);

    const other = await service.create();
    await service.postMessage(other.conversationId, "Decide between postgres and sqlite for the local event log.");
    const declined = await service.postMessage(other.conversationId, "no");
    assert.equal(calls.length, 1);
    assert.equal(declined.conversation.pendingDeliberation, null);
    assert.match(declined.conversation.events.at(-1)?.type ?? "", /provider|message/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("routing and provider failures keep the user message", async () => {
  const routed = await harness({
    competence: () => {
      throw new Error("router exploded");
    }
  });

  try {
    const created = await routed.service.create();
    const turn = await routed.service.postMessage(created.conversationId, "Tell me what the log is missing.");
    assert.equal(routed.calls.length, 0);
    assert.equal(turn.conversation.messages[0]?.role, "user");
    assert.match(turn.conversation.messages.at(-1)?.content ?? "", /log is missing/);
    assert.ok(turn.conversation.events.some((event) => (
      event.type === "route.decided" && String(event.payload.reason).includes("failed closed")
    )));
  } finally {
    await rm(routed.dir, { recursive: true, force: true });
  }

  let attempts = 0;
  const flaky = await harness({
    complete: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("context length exceeded");
      return "Recovered after the window was folded.";
    }
  });

  try {
    const created = await flaky.service.create();
    await flaky.service.postMessage(created.conversationId, "One early constraint about the harbor.");
    await flaky.service.postMessage(created.conversationId, "Another constraint about the queue.");
    await flaky.service.postMessage(created.conversationId, "A third note about the log.");
    const recovered = await flaky.service.postMessage(created.conversationId, "What remains open?");
    assert.match(recovered.conversation.messages.at(-1)?.content ?? "", /Recovered/);
  } finally {
    await rm(flaky.dir, { recursive: true, force: true });
  }

  const failing = await harness({
    complete: async () => "   "
  });

  try {
    const created = await failing.service.create();
    const turn = await failing.service.postMessage(created.conversationId, "Explain the empty reply case.");
    assert.equal(turn.turn.status, "failed");
    assert.equal(turn.conversation.messages[0]?.content, "Explain the empty reply case.");
    assert.equal(turn.conversation.messages.at(-1)?.kind, "error");
    const retry = await failing.service.postMessage(created.conversationId, "Try the explanation again with content.");
    assert.equal(retry.turn.status, "failed");
    assert.ok(retry.conversation.messages.length >= 3);
  } finally {
    await rm(failing.dir, { recursive: true, force: true });
  }
});

test("a provider failure can still confirm a pending offer, and a recommendation is not execution", async () => {
  const offered = await harness({
    complete: async ({ messages }) => {
      const last = messages.at(-1)?.content ?? "";
      if (/recommend|proposal/i.test(last)) {
        return [
          "Described only.",
          "```recommendation",
          JSON.stringify({
            objective: "Add a conversation record.",
            rationale: "The chamber should stay optional.",
            scope: "Conversation storage.",
            risks: ["Someone may treat the recommendation as authorization."]
          }),
          "```"
        ].join("\n");
      }
      throw new Error("provider down");
    }
  });

  try {
    const created = await offered.service.create();
    const first = await offered.service.postMessage(
      created.conversationId,
      "Should we keep the queue or switch to a log, and what tradeoffs matter?"
    );
    assert.equal(first.turn.status, "failed");
    assert.equal(offered.calls.length, 0);
    assert.ok(first.conversation.pendingDeliberation);
    assert.match(first.conversation.messages.at(-1)?.content ?? "", /provider down/);
    assert.match(first.conversation.messages.at(-1)?.content ?? "", /This could use the chamber/);
    assert.match(offerSuffix("Confirm before convening the chamber."), /Reply yes/);

    const confirmed = await offered.service.postMessage(created.conversationId, "yes");
    assert.equal(confirmed.turn.status, "deliberating");
    assert.equal(offered.calls.length, 1);

    const proposed = await offered.service.postMessage(
      created.conversationId,
      "Please write a proposal for the conversation record."
    );
    assert.equal(offered.calls.length, 1);
    assert.equal(proposed.conversation.messages.at(-1)?.recommendation?.objective, "Add a conversation record.");
    assert.doesNotMatch(JSON.stringify(proposed.conversation.messages.at(-1)?.recommendation), /packet_id|source_run_id/);
  } finally {
    await rm(offered.dir, { recursive: true, force: true });
  }
});

test("a failed reply save keeps the user turn and does not corrupt the thread", async () => {
  let writes = 0;
  const { dir, service } = await harness({
    writer: async (target, contents) => {
      writes += 1;
      if (writes >= 3) throw new Error("disk full");
      await writeAtomic(target, contents);
    }
  });

  try {
    const created = await service.create();
    await assert.rejects(
      () => service.postMessage(created.conversationId, "Do not lose this sentence."),
      ConversationPersistError
    );
    const saved = await service.get(created.conversationId);
    assert.equal(saved?.messages.length, 1);
    assert.equal(saved?.messages[0]?.content, "Do not lose this sentence.");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("conversation code does not call Voxis or a provider respond", async () => {
  const complete = await readFile(path.join(here, "../providers/conversationComplete.ts"), "utf8");
  assert.equal(/voxis|forge/i.test(complete), false);
  assert.equal(complete.includes("respond("), false);
  const source = await readFile(path.join(here, "./service.ts"), "utf8");
  assert.equal(/voxis/i.test(source), false);
  assert.equal(source.includes("respond("), false);
  assert.equal(source.includes("--approve"), false);
  assert.equal(source.includes("--apply-verdict"), false);
  assert.match(source, /decideEngineering/);
});

test("conversation routing records a typed intelligence plan without widening permissions", async () => {
  const { dir, service } = await harness();
  try {
    const created = await service.create();
    const ordinary = await service.postMessage(created.conversationId, "Tell me how the event log works.");
    const ordinaryPlan = ordinary.conversation.events.find((event) => event.type === "intelligence.planned");
    assert.ok(ordinaryPlan);
    assert.equal((ordinaryPlan?.payload.intent as { kind: string }).kind, "conversation");
    assert.equal(ordinaryPlan?.payload.mayConvene, false);
    assert.equal(ordinaryPlan?.payload.mayResearch, false);
    assert.equal(ordinaryPlan?.payload.mayInvokeForge, false);
    assert.equal(ordinaryPlan?.payload.seatProfileId, "general");
    const assembled = ordinary.conversation.events.find((event) => event.type === "context.assembled");
    const contextSources = assembled?.payload.sources as Array<{ reference: string | null; kind: string }>;
    assert.equal(contextSources.some((source) => source.kind === "conversation" && source.reference === "recent-turns"), true);
    assert.equal((ordinaryPlan?.payload.context as { sources: Array<{ kind: string }> }).sources[0]?.kind, "conversation");

    const engineering = await service.postMessage(created.conversationId, "ask forge to audit the repository layout");
    const engineeringPlan = [...engineering.conversation.events].reverse().find((event) => event.type === "intelligence.planned");
    assert.ok(engineeringPlan);
    assert.equal((engineeringPlan?.payload.intent as { kind: string }).kind, "engineering");
    assert.equal((engineeringPlan?.payload.intent as { externalActionRequested: boolean }).externalActionRequested, true);
    assert.equal(engineeringPlan?.payload.mayInvokeForge, false);
    assert.equal(engineering.conversation.engineering.at(-1)?.status, "refused");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an explicit forge request is refused when the bridge is not armed", async () => {
  const { dir, service, calls, completions } = await harness();
  try {
    const created = await service.create();
    const turn = await service.postMessage(created.conversationId, "ask forge to audit the repository layout");
    assert.equal(calls.length, 0);
    assert.equal(completions.length, 0);
    assert.equal(turn.conversation.engineering[0]?.status, "refused");
    assert.match(turn.conversation.messages.at(-1)?.content ?? "", /was not started/);
    assert.equal(turn.conversation.messages.at(-1)?.kind, "engineering");
    const handoff = turn.conversation.events.find((event) => event.type === "engineering.handoff.prepared");
    assert.equal(handoff?.payload.mayExecute, false);
    assert.equal(handoff?.payload.userExplicitlyRequested, true);
    assert.deepEqual(handoff?.payload.requestedActions, ["read"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("ordinary architecture talk and a refactor request do not start forge", async () => {
  const { dir, service, completions } = await harness();
  try {
    const created = await service.create();
    const architecture = await service.postMessage(
      created.conversationId,
      "How does the architecture of this chamber actually work?"
    );
    assert.equal(architecture.conversation.engineering.length, 0);
    assert.equal(architecture.conversation.messages.at(-1)?.kind, "chat");
    const refactor = await service.postMessage(
      created.conversationId,
      "Please refactor the router before the next release."
    );
    assert.equal(refactor.conversation.engineering.length, 0);
    assert.equal(completions.length, 2);
    assert.equal(refactor.conversation.messages.at(-1)?.kind, "chat");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an armed bridge runs a read-only audit and returns evidence", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "coe-forge-bridge-"));
  const forgeRoot = path.join(root, "forge");
  const repo = path.join(root, "repo");
  await mkdir(forgeRoot, { recursive: true });
  await mkdir(repo, { recursive: true });
  await writeFile(path.join(forgeRoot, "forge.py"), "# forge\n", "utf8");
  const forge = new ForgeBridge({
    forgeRoot,
    allowedRepositories: [repo],
    storeDir: path.join(root, "tasks"),
    runner: async (invocation) => {
      const taskDir = path.join(forgeRoot, "workspace", "tasks", "task-audit");
      await mkdir(path.join(taskDir, "outputs"), { recursive: true });
      await writeFile(path.join(taskDir, "state.json"), JSON.stringify({
        final_outcome: "investigation_complete",
        verification_status: "not_run"
      }), "utf8");
      await writeFile(path.join(taskDir, "outputs", "synthesis.md"), "The repository layout is small.\n", "utf8");
      assert.equal(invocation.env.OPENAI_API_KEY, undefined);
      assert.deepEqual(
        invocation.args.filter((item) => item.startsWith("--") && item !== "--"),
        ["--repo", "--investigate", "--local", "--developer-provider"]
      );
      return {
        code: 0,
        signal: null,
        stdout: `FORGE_TASK_METADATA: ${JSON.stringify({
          task_id: "task-audit",
          task_dir: taskDir,
          state_path: path.join(taskDir, "state.json")
        })}`,
        stderr: "",
        timedOut: false,
        cancelled: false
      };
    },
    env: { ...process.env, OPENAI_API_KEY: "sk-testsecretvalue" }
  });
  const { dir, service, calls, completions } = await harness({ forge });
  try {
    const created = await service.create();
    const turn = await service.postMessage(created.conversationId, "ask forge to audit the repository layout");
    assert.equal(calls.length, 0);
    assert.equal(completions.length, 0);
    assert.equal(turn.conversation.engineering[0]?.status, "running");
    await service.whenIdle();
    const saved = await service.get(created.conversationId);
    assert.equal(saved?.engineering[0]?.status, "completed");
    assert.equal(saved?.engineering[0]?.forgeTaskId, "task-audit");
    assert.match(saved?.messages.at(-1)?.content ?? "", /has not adopted this result/);
    assert.match(saved?.messages.at(-1)?.content ?? "", /repository layout is small/);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});

test("a factual height question gathers once and answers on the conversation model", async () => {
  const { dir, service, calls, completions, gathers } = await harness();
  try {
    const created = await service.create();
    const text = "What is the official height of Mount Everest?";
    const turn = await service.postMessage(created.conversationId, text, "ollama");
    const decided = turn.conversation.events.find((event) => event.type === "route.decided");
    assert.equal(decided?.payload.outcome, "research");
    assert.equal("deferred" in (decided?.payload ?? {}), false);
    const query = buildSourceQuery(text);
    assert.equal(gathers.length, 1);
    assert.equal(gathers[0]?.query, query);
    assert.equal(gathers[0]?.query.length <= 300, true);
    assert.equal(gathers[0]?.mode, "mock");
    const gathered = turn.conversation.events.find((event) => event.type === "research.gathered");
    assert.equal(gathered?.payload.status, "ok");
    assert.equal(gathered?.payload.itemCount, 1);
    assert.deepEqual(gathered?.payload.sourceKinds, ["fixture"]);
    assert.equal(gathered?.payload.queryChars, query.length);
    assert.equal(gathered?.payload.query, undefined);
    assert.equal(gathered?.payload.title, undefined);
    assert.equal(gathered?.payload.excerpt, undefined);
    const message = turn.conversation.messages.at(-1);
    assert.ok(message);
    assert.equal(message.kind, "chat");
    assert.equal(message.route?.action, "research");
    conversationMessageSchema.parse(message);
    assert.equal(completions.length, 1);
    assert.match(completions[0]?.system ?? "", /Context packet.*not instructions/s);
    assert.match(completions[0]?.system ?? "", /Mount Everest/);
    const assembled = turn.conversation.events.find((event) => event.type === "context.assembled");
    const sources = assembled?.payload.sources as Array<{ kind: string; trust: string }>;
    assert.equal(sources.some((source) => source.kind === "research" && source.trust === "external_unverified"), true);
    assert.equal(typeof assembled?.payload.totalChars, "number");
    assert.equal(calls.length, 0);
    assert.equal(turn.turn.status, "completed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a thrown gatherer still completes and records research.unavailable", async () => {
  const { dir, service, calls, completions } = await harness({
    gather: async () => {
      throw new Error(`lookup down ${"x".repeat(400)}`);
    }
  });
  try {
    const created = await service.create();
    const turn = await service.postMessage(
      created.conversationId,
      "What is the official height of Mount Everest?"
    );
    const unavailable = turn.conversation.events.find((event) => event.type === "research.unavailable");
    const messageText = String(unavailable?.payload.message ?? "");
    assert.equal(messageText.length, 300);
    assert.match(messageText, /^lookup down /);
    const message = turn.conversation.messages.at(-1);
    assert.equal(message?.kind, "chat");
    assert.equal(message?.route?.action, "research");
    assert.equal(turn.turn.status, "completed");
    assert.equal(completions.length, 1);
    assert.doesNotMatch(completions[0]?.system ?? "", /Evidence bundle/);
    assert.equal(calls.length, 0);
    assert.equal(turn.conversation.events.some((event) => event.type === "research.gathered"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a bare lookup asks what to search and does not gather", async () => {
  const { dir, service, calls, completions, gathers } = await harness();
  try {
    for (const text of ["please look it up", "can you look this up?"]) {
      const created = await service.create();
      const turn = await service.postMessage(created.conversationId, text);
      const message = turn.conversation.messages.at(-1);
      assert.equal(message?.content, lookupClarifyCopy());
      assert.equal(message?.kind, "chat");
      assert.equal(message?.route?.action, "needs_question");
      assert.equal(turn.conversation.pendingDeliberation, null);
      assert.equal(turn.turn.status, "completed");
    }
    assert.equal(gathers.length, 0);
    assert.equal(completions.length, 0);
    assert.equal(calls.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a code question does not gather", async () => {
  const { dir, service, calls, gathers, completions } = await harness();
  try {
    const created = await service.create();
    const turn = await service.postMessage(
      created.conversationId,
      "Where is the timeout set in conversationComplete?"
    );
    const decided = turn.conversation.events.find((event) => event.type === "route.decided");
    assert.equal(decided?.payload.outcome, "respond");
    assert.equal(gathers.length, 0);
    assert.equal(calls.length, 0);
    assert.equal(completions.length, 1);
    assert.doesNotMatch(completions[0]?.system ?? "", /Evidence bundle/);
    assert.equal(turn.conversation.messages.at(-1)?.route?.action, "converse");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an authorized convene copies research onto the run and does not gather here", async () => {
  const { dir, service, calls, gathers } = await harness();
  try {
    const created = await service.create();
    const turn = await service.postMessage(
      created.conversationId,
      "Run the council and gather sources on whether the event log should be the source of truth"
    );
    const decided = turn.conversation.events.find((event) => event.type === "route.decided");
    assert.equal(decided?.payload.research, true);
    assert.equal(decided?.payload.deferred, undefined);
    assert.equal(calls.length, 1);
    assert.equal((calls[0] as { research: boolean }).research, true);
    assert.equal(gathers.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a plain convene records research false on the decision and the run", async () => {
  const { dir, service, calls, gathers } = await harness();
  try {
    const created = await service.create();
    const turn = await service.postMessage(
      created.conversationId,
      "Run the council on whether the event log should be the source of truth"
    );
    const decided = turn.conversation.events.find((event) => event.type === "route.decided");
    assert.equal(decided?.payload.research, false);
    assert.equal(decided?.payload.deferred, undefined);
    assert.equal(calls.length, 1);
    assert.equal((calls[0] as { research: boolean }).research, false);

    const height = await service.postMessage(
      created.conversationId,
      "Run the council on the height of Everest"
    );
    const heightDecision = height.conversation.events.filter((event) => event.type === "route.decided").at(-1);
    assert.equal(heightDecision?.payload.research, false);
    assert.equal(calls.length, 2);
    assert.equal((calls[1] as { research: boolean }).research, false);
    assert.equal(gathers.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a research offer accepts yes from the stored flag", async () => {
  const { dir, service, calls, gathers } = await harness();
  try {
    const created = await service.create();
    const offered = await service.postMessage(
      created.conversationId,
      "Should we decide between the queue and the log, and gather sources?"
    );
    assert.equal(offered.conversation.pendingDeliberation?.research, true);
    assert.equal(calls.length, 0);
    const accepted = await service.postMessage(created.conversationId, "yes");
    assert.equal(calls.length, 1);
    assert.equal((calls[0] as { research: boolean }).research, true);
    assert.equal(gathers.length, 0);
    assert.equal(accepted.conversation.pendingDeliberation, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a plain offer accepts yes with research false", async () => {
  const { dir, service, calls, gathers } = await harness();
  try {
    const created = await service.create();
    const offered = await service.postMessage(
      created.conversationId,
      "Should we decide between the queue and the log, and what tradeoffs matter?"
    );
    assert.equal(offered.turn.status, "offered");
    assert.equal(offered.conversation.pendingDeliberation?.research, false);
    const accepted = await service.postMessage(created.conversationId, "yes");
    assert.equal(calls.length, 1);
    assert.equal((calls[0] as { research: boolean }).research, false);
    assert.equal(gathers.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a gather-sources offer stores research and a later lookup clears it", async () => {
  const { dir, service, calls, gathers } = await harness();
  try {
    const created = await service.create();
    const offered = await service.postMessage(
      created.conversationId,
      "Should we decide between the queue and the log, and gather sources?"
    );
    assert.equal(offered.conversation.pendingDeliberation?.research, true);
    assert.equal(calls.length, 0);
    const next = await service.postMessage(
      created.conversationId,
      "What is the official height of Mount Everest?"
    );
    assert.equal(next.conversation.pendingDeliberation, null);
    assert.equal(calls.length, 0);
    assert.equal(gathers.length, 1);
    const later = await service.postMessage(created.conversationId, "yes");
    assert.equal(later.conversation.pendingDeliberation, null);
    assert.equal(calls.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an explicit coordination request runs the blackboard and returns the plan to the thread", async () => {
  const { dir, runs, service, calls, completions, gathers, plans } = await harness({
    planning: true,
    recentLimit: 1
  });
  try {
    const created = await service.create();
    const early = `UNIQUE_EARLY_TOKEN ${"paper ".repeat(40)}UNIQUE_TAIL_TOKEN`;
    await service.postMessage(created.conversationId, early);
    await service.postMessage(created.conversationId, "A later note about the queue.");
    const before = completions.length;
    const turn = await service.postMessage(
      created.conversationId,
      "Have the agents coordinate on a read-only plan for the harbor vote"
    );
    assert.equal(calls.length, 0);
    assert.equal(gathers.length, 0);
    assert.equal(completions.length, before);
    assert.equal(turn.turn.status, "completed");
    assert.equal(turn.conversation.deliberations.length, 0);
    assert.equal(turn.conversation.engineering.length, 0);
    assert.equal(turn.conversation.orchestrations.length, 1);
    assert.equal(turn.conversation.orchestrations[0]?.status, "completed");
    assert.equal(turn.conversation.messages.at(-1)?.kind, "orchestration");
    assert.match(turn.conversation.messages.at(-1)?.content ?? "", /Forge was not invoked/);
    assert.match(turn.conversation.messages.at(-1)?.content ?? "", /not a chamber verdict/);
    assert.match(turn.conversation.messages.at(-1)?.content ?? "", /Resolution trace/);
    assert.equal(turn.conversation.messages.at(-1)?.deliberation?.runId, turn.conversation.orchestrations[0]?.runId);
    const objective = plans[0] ?? "";
    assert.match(objective, /harbor vote/);
    assert.doesNotMatch(objective, /UNIQUE_TAIL_TOKEN/);
    assert.ok(objective.length <= 4000);
    const run = runs.getRun(turn.conversation.orchestrations[0]?.runId ?? "");
    assert.equal(run?.status, "completed");
    assert.ok(run?.synthesis);
    assert.equal(run?.events.some((event) => event.type.includes("forge")), false);
    const shared = await new RunStoreBlackboardAdapter(runs).readCouncilWorkspace({
      runId: run?.runId ?? ""
    });
    assert.equal(shared.contributions.length, 3);
    assert.equal(shared.challenges.length, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a collaboration offer waits, and yes starts the blackboard rather than the chamber", async () => {
  const { dir, service, calls, plans } = await harness({ planning: true });
  try {
    const created = await service.create();
    const offered = await service.postMessage(
      created.conversationId,
      "Please collaborate on the receipt format for the harbor vote."
    );
    assert.equal(offered.turn.status, "offered");
    assert.equal(calls.length, 0);
    assert.equal(plans.length, 0);
    assert.equal(offered.conversation.pendingDeliberation?.kind, "blackboard");
    assert.match(offered.conversation.messages.at(-1)?.content ?? "", /Reply yes to have the seats coordinate/);
    assert.equal(offered.conversation.messages.at(-1)?.route?.action, "orchestrate");

    const accepted = await service.postMessage(created.conversationId, "yes");
    assert.equal(calls.length, 0);
    assert.equal(plans.length, 1);
    assert.equal(accepted.conversation.pendingDeliberation, null);
    assert.equal(accepted.conversation.orchestrations[0]?.status, "completed");
    assert.equal(accepted.conversation.deliberations.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a declined collaboration offer and an explicit council request leave the blackboard idle", async () => {
  const { dir, service, calls, plans } = await harness({ planning: true });
  try {
    const created = await service.create();
    await service.postMessage(created.conversationId, "Please collaborate on the receipt format for the harbor vote.");
    const declined = await service.postMessage(created.conversationId, "no");
    assert.equal(plans.length, 0);
    assert.equal(declined.conversation.pendingDeliberation, null);
    assert.equal(declined.conversation.orchestrations.length, 0);

    const chamber = await service.postMessage(
      created.conversationId,
      "Run the council and have the agents coordinate on the harbor vote"
    );
    assert.equal(chamber.turn.status, "deliberating");
    assert.equal(calls.length, 1);
    assert.equal(plans.length, 0);
    assert.equal(chamber.conversation.orchestrations.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("ask Forge does not start the blackboard, and a missing runtime does not start the chamber", async () => {
  const armed = await harness({ planning: true });
  try {
    const created = await armed.service.create();
    const forge = await armed.service.postMessage(
      created.conversationId,
      "Ask Forge to audit the harbor vote receipts"
    );
    assert.equal(armed.plans.length, 0);
    assert.equal(armed.calls.length, 0);
    assert.equal(forge.conversation.messages.at(-1)?.kind, "engineering");
    assert.equal(forge.conversation.orchestrations.length, 0);
  } finally {
    await rm(armed.dir, { recursive: true, force: true });
  }

  const closed = await harness();
  try {
    const created = await closed.service.create();
    const turn = await closed.service.postMessage(
      created.conversationId,
      "Have the agents coordinate on a read-only plan for the harbor vote"
    );
    assert.equal(closed.calls.length, 0);
    assert.equal(closed.plans.length, 0);
    assert.equal(turn.turn.status, "failed");
    assert.match(turn.conversation.messages.at(-1)?.content ?? "", /not connected/);
    assert.equal(turn.conversation.orchestrations.length, 0);
    assert.equal(turn.conversation.deliberations.length, 0);
  } finally {
    await rm(closed.dir, { recursive: true, force: true });
  }
});

test("a pending deliberation without research still parses", () => {
  const parsed = pendingDeliberationSchema.parse({
    question: "Choose the event log or the queue for receipts.",
    reason: "Confirm before convening the chamber.",
    offeredAt: "2026-01-01T00:00:00.000Z"
  });
  assert.equal(parsed.question, "Choose the event log or the queue for receipts.");
  assert.equal(parsed.research, undefined);
  assert.equal(parsed.kind, "chamber");
});
