import express from "express";
import path from "node:path";
import { RunStore } from "../store/runStore.js";
import { CouncilService } from "../core/council.js";
import type { RuntimeConfig } from "../providers/index.js";
import type { ProviderMode } from "../providers/types.js";
import { agentProfiles } from "../core/agents.js";
import { EvalService } from "../evals/service.js";
import {
  ConversationNotFound,
  ConversationPersistError,
  type ConversationService
} from "../conversation/service.js";

type AppDependencies = {
  council: CouncilService;
  store: RunStore;
  config: RuntimeConfig;
  evals: EvalService;
  conversations: ConversationService;
};

export function createApp({ council, store, config, evals, conversations }: AppDependencies) {
  const app = express();
  const publicDir = path.resolve(process.cwd(), "public");

  app.use(express.json({ limit: "1mb" }));
  app.use(express.static(publicDir));

  app.get("/api/config", (_request, response) => {
    response.json({
      providerMode: config.providerMode,
      includeVoxis: config.includeVoxis,
      availableModes: ["mock", "live", "ollama"],
      ollamaUrl: config.ollamaUrl,
      agents: Object.values(agentProfiles)
    });
  });

  app.get("/api/runs", (_request, response) => {
    response.json({
      runs: store.listRuns()
    });
  });

  app.get("/api/runs/:runId", async (request, response) => {
    const run = await store.readRun(request.params.runId);

    if (!run) {
      response.status(404).json({ message: "Run not found" });
      return;
    }

    response.json(run);
  });

  app.post("/api/runs", async (request, response) => {
    try {
      const run = await council.startRun(request.body);
      response.status(202).json(run);
    } catch (error) {
      response.status(400).json({
        message: error instanceof Error ? error.message : "Invalid run request"
      });
    }
  });

  app.post("/api/evals", async (request, response) => {
    try {
      const result = await evals.runSuite({
        mode: readMode(request.body?.mode)
      });
      response.status(201).json(result);
    } catch (error) {
      response.status(400).json({
        message: error instanceof Error ? error.message : "Evaluation run failed"
      });
    }
  });

  app.get("/api/evals", async (_request, response) => {
    response.json({
      evals: await evals.listSuites()
    });
  });

  app.post("/api/conversations", async (request, response) => {
    try {
      const created = await conversations.create({
        metadata: readMetadata(request.body?.metadata)
      });
      response.status(201).json(created);
    } catch (error) {
      response.status(400).json({ message: errorMessage(error, "Could not create the conversation") });
    }
  });

  app.get("/api/conversations", async (_request, response) => {
    response.json({ conversations: await conversations.list() });
  });

  app.get("/api/conversations/:conversationId", async (request, response) => {
    const conversation = await conversations.get(request.params.conversationId);

    if (!conversation) {
      response.status(404).json({ message: "Conversation not found" });
      return;
    }

    response.json(conversation);
  });

  app.post("/api/conversations/:conversationId/messages", async (request, response) => {
    const text = typeof request.body?.text === "string" ? request.body.text : "";

    try {
      const result = await conversations.postMessage(
        request.params.conversationId,
        text,
        readMode(request.body?.mode)
      );
      response.json(result);
    } catch (error) {
      if (error instanceof ConversationNotFound) {
        response.status(404).json({ message: error.message });
        return;
      }

      if (error instanceof ConversationPersistError) {
        response.status(500).json({ message: error.message });
        return;
      }

      response.status(400).json({ message: errorMessage(error, "Could not accept the message") });
    }
  });

  app.post("/api/evals/:evalId/reviews", async (request, response) => {
    const caseId = typeof request.body?.caseId === "string" ? request.body.caseId : "";
    const scores = readBlindScores(request.body?.scores);
    const note = typeof request.body?.note === "string" ? request.body.note : "";
    if (!caseId || !scores) {
      response.status(400).json({ message: "A case id and two scores from 0 to 5 are required." });
      return;
    }

    try {
      const result = await evals.recordBlindScores(request.params.evalId, { caseId, scores, note });
      if (!result) {
        response.status(404).json({ message: "Evaluation run not found" });
        return;
      }
      response.json(result);
    } catch (error) {
      response.status(400).json({ message: errorMessage(error, "Could not record the review") });
    }
  });

  app.get("/api/evals/:evalId", async (request, response) => {
    const result = await evals.getSuite(request.params.evalId);

    if (!result) {
      response.status(404).json({ message: "Evaluation run not found" });
      return;
    }

    response.json(result);
  });

  app.get("*", (_request, response) => {
    response.sendFile(path.join(publicDir, "index.html"));
  });

  return app;
}

function readMetadata(value: unknown): Record<string, string> {
  if (value == null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("metadata must be an object of strings");
  }

  const entries = Object.entries(value);
  if (entries.length > 20) throw new Error("metadata is limited to 20 keys");

  const metadata: Record<string, string> = {};
  for (const [key, item] of entries) {
    if (key.length > 40 || typeof item !== "string" || item.length > 200) {
      throw new Error("metadata values must be short strings");
    }
    metadata[key] = item;
  }

  return metadata;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function readBlindScores(value: unknown): [number | null, number | null] | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const scores = value.map((item) => {
    if (item == null || item === "") return null;
    const score = Number(item);
    if (!Number.isInteger(score) || score < 0 || score > 5) return undefined;
    return score;
  });
  if (scores.some((score) => score === undefined)) return undefined;
  return scores as [number | null, number | null];
}

function readMode(value: unknown): ProviderMode | undefined {
  if (value === "mock" || value === "live" || value === "ollama") {
    return value;
  }

  return undefined;
}