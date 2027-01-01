import "dotenv/config";
import http from "node:http";
import path from "node:path";
import { readRuntimeConfig } from "./providers/index.js";
import { RunStore } from "./store/runStore.js";
import { CouncilService } from "./core/council.js";
import { createApp } from "./server/app.js";
import { RunPresence } from "./server/runPresence.js";
import { attachCouncilWebSocket } from "./server/websocket.js";
import { EvalStore } from "./evals/store.js";
import { EvalService } from "./evals/service.js";
import { ConversationStore } from "./conversation/store.js";
import { ConversationService } from "./conversation/service.js";
import { createRegistryConversationCompleter } from "./providers/registryConversation.js";
import { forgeBridgeFromEnv } from "./forge/bridge.js";
import { ProviderRegistry } from "./providers/registry.js";
import { SeatBindingStore } from "./providers/seatBindings.js";
import { ImprovementRegistry } from "./intelligence/improvementRegistry.js";
import { RunStoreBlackboardAdapter } from "./intelligence/collaborationBlackboard.js";
import { createProjectExecutionRuntime } from "./intelligence/projectExecutionRuntime.js";
import { livePlanningTool, runPlanningSession } from "./intelligence/planningOrchestrator.js";

async function main() {
  const config = readRuntimeConfig();
  const store = new RunStore();
  await store.initialize();

  const providerRegistry = new ProviderRegistry();
  await providerRegistry.initialize();
  const seatBindings = new SeatBindingStore();
  await seatBindings.initialize();
  const council = new CouncilService(store, config, undefined, providerRegistry, seatBindings);
  const evalStore = new EvalStore();
  await evalStore.initialize();
  const evals = new EvalService(council, config, evalStore);
  const improvements = new ImprovementRegistry();
  await improvements.initialize();
  const conversationStore = new ConversationStore();
  await conversationStore.initialize();
  let forge = forgeBridgeFromEnv();
  if (forge) {
    try {
      await forge.arm();
    } catch (error) {
      console.error("Forge bridge was not armed.", error instanceof Error ? error.message : error);
      forge = null;
    }
  }
  const blackboard = new RunStoreBlackboardAdapter(store);
  const projectWorkerProviders = (["gpt", "claude", "grok"] as const).map((agentId) => ({
    agentId,
    respond: (prompt: string, signal?: AbortSignal) => {
      const provider = council.createCollaborationProviders().find((candidate) => candidate.agentId === agentId);
      if (!provider) throw new Error("Configured Council provider seat is unavailable: " + agentId);
      return provider.respond(prompt, signal);
    }
  }));
  const projectExecutionRuntime = createProjectExecutionRuntime(blackboard, {
    providers: projectWorkerProviders,
    artifactRoot: path.resolve(process.cwd(), "data", "project-artifacts"),
    workerId: "coe-council-worker",
    automatedTestProfiles: [{
      profileId: "typescript-strict-typecheck",
      contractIdPrefixes: ["output_"],
      executable: process.execPath,
      args: [
        path.resolve(process.cwd(), "node_modules", "typescript", "bin", "tsc"),
        "--noEmit", "--strict", "--target", "ES2022",
        "--module", "NodeNext", "--moduleResolution", "NodeNext",
        "--pretty", "false", "candidate.ts"
      ],
      inputFileName: "candidate.ts",
      timeoutMs: 30_000,
      maxOutputBytes: 100_000
    }]
  });
  const conversations = new ConversationService(
    conversationStore,
    council,
    createRegistryConversationCompleter(config, providerRegistry, seatBindings.getBindings()),
    store,
    {
      forge,
      orchestrate: {
        plan: (input) => runPlanningSession({
          store,
          board: blackboard,
          providers: council.createCollaborationProviders(),
          objective: input.objective,
          tool: livePlanningTool()
        })
      }
    }
  );
  conversations.watchRuns(store);
  const app = createApp({ council, store, config, evals, conversations, providerRegistry, seatBindings, improvements, blackboard, conversationalBlackboard: blackboard, sessionBlackboard: blackboard, projectExecutionRuntime });
  const server = http.createServer(app);

  const presence = new RunPresence({
    isActive: (runId) => {
      const status = store.getRun(runId)?.status;
      return status === "pending" || status === "running";
    },
    cancelRun: (runId) => council.cancelRun(runId)
  });
  attachCouncilWebSocket(server, store, presence);

  server.listen(config.port, "127.0.0.1", () => {
    console.log(`Council of Echoes listening on http://localhost:${config.port}`);
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});