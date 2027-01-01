import express from "express";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { RunStore, type SessionLifecycleEventInput } from "../store/runStore.js";
import { CouncilService } from "../core/council.js";
import type { RuntimeConfig } from "../providers/index.js";
import type { ProviderMode } from "../providers/types.js";
import { agentProfiles } from "../core/agents.js";
import {
  discoverProviderModels,
  testCloudflareConnection,
  providerIds,
  type ProviderId,
  type ProviderRegistry,
} from "../providers/registry.js";
import {
  councilSeatIds,
  type SeatBindingStore,
} from "../providers/seatBindings.js";
import { EvalService } from "../evals/service.js";
import { ImprovementRegistry, ImprovementRegistryError, improvementLifecycleSchema } from "../intelligence/improvementRegistry.js";
import type { CollaborationBlackboard, ConversationalBlackboard } from "../intelligence/collaborationFabricContracts.js";
import { RunStoreBlackboardAdapter } from "../intelligence/collaborationBlackboard.js";
import { livePlanningTool, runPlanningSession } from "../intelligence/planningOrchestrator.js";
import { getProjectScheduleSnapshot, ProjectExecutionGraphStore } from "../intelligence/projectExecutionGraph.js";
import type { ProjectExecutionRuntime } from "../intelligence/projectExecutionRuntime.js";
import { persistProjectExecutionGraphProposal, runProjectExecutionGraphPlanningSession } from "../intelligence/projectExecutionGraphPlanner.js";
import { classifySessionLifecycleEvent } from "../intelligence/sessionReactivePolicy.js";
import {
  ConversationNotFound,
  ConversationPersistError,
  type ConversationService,
} from "../conversation/service.js";
import {
  isAllowedLocalHost,
  isAllowedLocalOrigin,
  readSecurityHeaders,
} from "./security.js";
import { attachCouncilLoop, CouncilLoopHost } from "../councilLoop/host.js";
import { createSeatSpeaker } from "../councilLoop/seatCall.js";
import { isPublicRunEvent } from "./runEventVisibility.js";
import { LocalSessionAuthority, type SessionAuthority } from "./sessionAuthority.js";

type AppDependencies = {
  council: CouncilService;
  store: RunStore;
  config: RuntimeConfig;
  evals: EvalService;
  conversations: ConversationService;
  providerRegistry?: ProviderRegistry;
  seatBindings?: SeatBindingStore;
  improvements?: ImprovementRegistry;
  blackboard?: CollaborationBlackboard;
  conversationalBlackboard?: ConversationalBlackboard;
  sessionBlackboard?: Pick<RunStoreBlackboardAdapter, "readSessionSnapshot" | "readSessionTimeline">;
  projectExecutionRuntime?: ProjectExecutionRuntime;
  sessionAuthority?: SessionAuthority;
};

export function createApp({
  council,
  store,
  config,
  evals,
  conversations,
  providerRegistry,
  seatBindings,
  improvements,
  blackboard,
  conversationalBlackboard,
  sessionBlackboard,
  projectExecutionRuntime,
  sessionAuthority: suppliedSessionAuthority,
}: AppDependencies) {
  const app = express();
  const sessionAuthority = suppliedSessionAuthority ?? new LocalSessionAuthority(
    process.env.COE_LOCAL_USER_ID?.trim() || "local-user",
  );
  const publicDir = path.resolve(process.cwd(), "public");

  app.use((request, response, next) => {
    const headers = readSecurityHeaders(request);
    const applicationPort = request.socket.localPort;
    if (!headers || !isAllowedLocalHost(headers.host, applicationPort)) {
      response.status(400).json({ message: "Invalid local Host header." });
      return;
    }
    if (headers.csrf !== undefined && headers.csrf !== "1" && !/^[a-f0-9]{64}$/i.test(headers.csrf)) {
      response
        .status(400)
        .json({ message: "Invalid request security header." });
      return;
    }
    if (
      headers.origin !== undefined &&
      !isAllowedLocalOrigin(headers.origin, headers.host, applicationPort)
    ) {
      response.status(400).json({ message: "Invalid browser Origin header." });
      return;
    }
    if (
      request.path.startsWith("/api") &&
      ["POST", "PUT", "PATCH", "DELETE"].includes(request.method) &&
      request.path !== "/api/integrations/voxis/session-events"
    ) {
      if (!headers.origin || !headers.csrf) {
        response
          .status(403)
          .json({
            message: "A trusted local Origin and CSRF header are required.",
          });
        return;
      }
    }
    next();
  });

  app.use(express.json({ limit: "1mb" }));
  app.use(express.static(publicDir));

  app.get("/api/auth/session", (request, response) => {
    const existing = sessionAuthority.resolve(readCookie(request.headers.cookie, "coe_session"));
    if (existing) {
      response.setHeader("Cache-Control", "no-store");
      response.json({ identity: existing, csrfToken: sessionAuthority.getCsrfToken(existing) });
      return;
    }
    const issued = sessionAuthority.issue();
    response.setHeader("Set-Cookie", `coe_session=${issued.cookieValue}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`);
    response.setHeader("Cache-Control", "no-store");
    response.json({ identity: issued.identity, csrfToken: issued.csrfToken });
  });

  app.post("/api/auth/logout", (request, response) => {
    const identity = sessionAuthority.resolve(readCookie(request.headers.cookie, "coe_session"));
    if (!identity || !sessionAuthority.verifyCsrf(identity, request.get("x-coe-csrf"))) {
      response.status(401).json({ message: "A valid local session and CSRF token are required." });
      return;
    }
    sessionAuthority.revoke(identity);
    response.setHeader("Set-Cookie", "coe_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
    response.status(204).end();
  });

  app.post("/api/integrations/voxis/session-events", async (request, response) => {
    const expectedToken = process.env.COE_VOXIS_SESSION_EVENTS_TOKEN?.trim();
    if (!expectedToken) {
      response.status(503).json({ message: "Voxis session event integration is not configured." });
      return;
    }
    const suppliedToken = request.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    const expected = Buffer.from(expectedToken, "utf8");
    const supplied = Buffer.from(suppliedToken, "utf8");
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
      response.status(401).json({ message: "Unauthorized integration request." });
      return;
    }

    try {
      const event = readSessionLifecycleEvent(request.body?.event);
      const idempotencyKey = typeof request.body?.idempotencyKey === "string"
        ? request.body.idempotencyKey
        : undefined;
      const receipt = await store.appendSessionEventWithReceipt(event, { idempotencyKey });
      response.status(receipt.duplicate ? 200 : 202).json({
        eventId: receipt.event.eventId,
        sessionId: receipt.event.sessionId,
        seq: receipt.event.seq,
        duplicate: receipt.duplicate,
        reaction: classifySessionLifecycleEvent(receipt.event)
      });
    } catch (error) {
      response.status(400).json({ message: errorMessage(error, "Invalid session lifecycle event.") });
    }
  });

  app.get("/api/sessions/:sessionId/blackboard", async (request, response) => {
    if (!sessionBlackboard) {
      response.status(503).json({ message: "Session Blackboard is unavailable." });
      return;
    }
    try {
      const snapshot = await sessionBlackboard.readSessionSnapshot({ sessionId: request.params.sessionId });
      response.json({ snapshot });
    } catch (error) {
      response.status(400).json({ message: errorMessage(error, "Could not read session Blackboard.") });
    }
  });

  app.get("/api/sessions/:sessionId/blackboard/events", async (request, response) => {
    if (!sessionBlackboard) {
      response.status(503).json({ message: "Session Blackboard is unavailable." });
      return;
    }
    const afterSeq = request.query.afterSeq === undefined ? -1 : Number(request.query.afterSeq);
    const limit = request.query.limit === undefined ? 100 : Number(request.query.limit);
    if (!Number.isInteger(afterSeq) || afterSeq < -1 || !Number.isInteger(limit) || limit < 1 || limit > 1000) {
      response.status(400).json({ message: "Session event cursor or page size is invalid." });
      return;
    }
    try {
      const timeline = await sessionBlackboard.readSessionTimeline({
        sessionId: request.params.sessionId,
        afterSeq,
        limit
      });
      response.json({ timeline });
    } catch (error) {
      response.status(400).json({ message: errorMessage(error, "Could not read session event timeline.") });
    }
  });

  app.get("/api/config", (_request, response) => {
    response.json({
      providerMode: config.providerMode,
      includeVoxis: config.includeVoxis,
      availableModes: ["live", "ollama"],
      ollamaUrl: config.ollamaUrl,
      credentialEncryptionConfigured:
        providerRegistry?.encryptionConfigured ?? false,
      agents: Object.values(agentProfiles),
    });
  });

  app.get("/api/providers", (_request, response) => {
    if (!providerRegistry) {
      response
        .status(503)
        .json({ message: "Provider settings are unavailable." });
      return;
    }
    response.json({ providers: providerRegistry.list(config) });
  });

  app.post("/api/providers/:providerId", async (request, response) => {
    const providerId = readProviderId(request.params.providerId);
    if (!providerRegistry || !providerId) {
      response
        .status(providerId ? 503 : 400)
        .json({
          message: providerId
            ? "Provider settings are unavailable."
            : "Unknown provider.",
        });
      return;
    }
    const apiKey =
      typeof request.body?.apiKey === "string"
        ? request.body.apiKey
        : undefined;
    const endpoint =
      typeof request.body?.endpoint === "string"
        ? request.body.endpoint
        : undefined;
    const enabled =
      typeof request.body?.enabled === "boolean"
        ? request.body.enabled
        : undefined;
    const confirmEndpointChange = request.body?.confirmEndpointChange === true;
    if (
      providerId !== "ollama" &&
      apiKey !== undefined &&
      apiKey.length > 2000
    ) {
      response.status(400).json({ message: "API key is too long." });
      return;
    }
    if (
      providerId === "ollama" &&
      !endpoint &&
      !providerRegistry.get(providerId, config).endpoint
    ) {
      response.status(400).json({ message: "An Ollama endpoint is required." });
      return;
    }
    const current = providerRegistry
      .list(config)
      .find((item) => item.providerId === providerId);
    if (
      endpoint !== undefined &&
      current?.credentialSource === "environment" &&
      endpoint !== current.endpoint &&
      !confirmEndpointChange
    ) {
      response.status(400).json({
        message: "Confirm that the environment credential may be used with the new endpoint.",
      });
      return;
    }
    try {
      await providerRegistry.save(providerId, {
        ...(apiKey !== undefined ? { apiKey } : {}),
        ...(endpoint !== undefined ? { endpoint } : {}),
        ...(enabled !== undefined ? { enabled } : {}),
        ...(confirmEndpointChange ? { confirmEndpointChange } : {}),
      });
      response.json({
        provider: providerRegistry
          .list(config)
          .find((item) => item.providerId === providerId),
      });
    } catch (error) {
      response
        .status(400)
        .json({
          message: errorMessage(error, "Provider settings could not be saved."),
        });
    }
  });

  app.delete("/api/providers/:providerId/credential", async (request, response) => {
    const providerId = readProviderId(request.params.providerId);
    if (!providerRegistry || !providerId) {
      response.status(providerId ? 503 : 400).json({ message: providerId ? "Provider settings are unavailable." : "Unknown provider." });
      return;
    }
    if (providerId === "ollama") {
      response.status(400).json({ message: "Ollama does not use a saved API credential." });
      return;
    }
    try {
      await providerRegistry.removeCredential(providerId);
      response.json({ provider: providerRegistry.list(config).find((item) => item.providerId === providerId) });
    } catch {
      response.status(500).json({ message: "The saved provider credential could not be removed." });
    }
  });

  app.post("/api/providers/:providerId/test", async (request, response) => {
    const providerId = readProviderId(request.params.providerId);
    if (!providerRegistry || !providerId) {
      response
        .status(providerId ? 503 : 400)
        .json({
          message: providerId
            ? "Provider settings are unavailable."
            : "Unknown provider.",
        });
      return;
    }
    if (
      Object.hasOwn(request.body ?? {}, "endpoint") ||
      Object.hasOwn(request.body ?? {}, "apiKey")
    ) {
      response
        .status(400)
        .json({
          message: "Save provider settings before testing the connection.",
        });
      return;
    }
    try {
      const current = providerRegistry.get(providerId, config);
      const { endpoint, apiKey } = current;
      if (providerId !== "ollama" && !apiKey) {
        response
          .status(400)
          .json({ message: "Enter an API key before testing this provider." });
        return;
      }
      let models: string[];
      if (providerId === "cloudflare") {
        if (!apiKey) throw new Error("Enter an API key before testing this provider.");
        const model = config.cloudflareModel ?? "@cf/zai-org/glm-4.7-flash";
        await testCloudflareConnection(endpoint, apiKey, model);
        models = [model];
      } else {
        models = await discoverProviderModels(providerId, endpoint, apiKey);
      }
      if (models.length === 0) {
        await providerRegistry.recordConnectionTest(providerId, false);
        response
          .status(502)
          .json({
            message: "The connection succeeded, but no models were returned.",
          });
        return;
      }
      await providerRegistry.updateModels(providerId, models);
      response.json({ connected: true, models });
    } catch (error) {
      try {
        await providerRegistry.recordConnectionTest(providerId, false);
      } catch {
        response
          .status(500)
          .json({ message: "The test result could not be saved." });
        return;
      }
      response
        .status(400)
        .json({
          message: providerId === "cloudflare" ? errorMessage(error, "Cloudflare Workers AI connection test failed.") : "Provider connection test failed. Check the saved endpoint and credentials.",
        });
    }
  });

  app.get("/api/seats", (_request, response) => {
    if (!seatBindings) {
      response.status(503).json({ message: "Seat settings are unavailable." });
      return;
    }
    response.json({ seats: seatBindings.list() });
  });

  app.put("/api/seats", async (request, response) => {
    if (!providerRegistry || !seatBindings) {
      response.status(503).json({ message: "Seat settings are unavailable." });
      return;
    }
    const rawBindings = request.body?.bindings;
    const seatIds = Array.isArray(rawBindings)
      ? rawBindings.map((item) => (item && typeof item === "object" ? (item as { seatId?: unknown }).seatId : undefined))
      : [];
    const votingReady = councilSeatIds.every((seatId) => seatIds.filter((id) => id === seatId).length === 1);
    const judgeCount = seatIds.filter((id) => id === "judge").length;
    if (!Array.isArray(rawBindings) || !votingReady || judgeCount !== 1 || seatIds.length !== councilSeatIds.length + 1) {
      response
        .status(400)
        .json({
          message:
            "Assign a provider and model to Architect, Contrarian, Catalyst, and the mandatory Judge. The Judge supervises the Council and does not vote.",
        });
      return;
    }
    try {
      const availableProviders = new Map(
        providerRegistry
          .list(config)
          .map((provider) => [provider.providerId, provider]),
      );
      const bindings = request.body.bindings as Array<Record<string, unknown>>;
      if (
        config.providerMode === "live" &&
        bindings.some(
          (binding) =>
            binding.providerId !== "openrouter" ||
            typeof binding.modelId !== "string" ||
            !binding.modelId.trim().endsWith(":free"),
        )
      ) {
        throw new Error("Zero-cost live mode only permits OpenRouter :free model bindings.");
      }
      const savedBySeat = new Map(
        seatBindings.getBindings().map((binding) => [binding.seatId, binding]),
      );
      for (const binding of bindings) {
        const provider = availableProviders.get(
          binding.providerId as ProviderId,
        );
        if (!provider?.configured || !provider.enabled) {
          throw new Error(
            `${String(binding.providerId)} is not configured and enabled.`,
          );
        }
        const modelId = typeof binding.modelId === "string" ? binding.modelId.trim() : "";
        const previous = savedBySeat.get(binding.seatId as "gpt" | "claude" | "grok" | "judge");
        const kept =
          previous?.providerId === binding.providerId && previous?.modelId === modelId;
        if (!modelId || (!provider.models.includes(modelId) && !kept)) {
          const seatName = { gpt: "Architect", claude: "Contrarian", grok: "Catalyst", judge: "Judge" }[
            String(binding.seatId)
          ] ?? String(binding.seatId);
          throw new Error(
            `${seatName} is assigned ${modelId || "no model"}, which is not in the ${String(binding.providerId)} catalog. Choose a discovered model for that seat.`,
          );
        }
      }
      await seatBindings.save(
        bindings as Parameters<SeatBindingStore["save"]>[0],
      );
      response.json({ seats: seatBindings.list() });
    } catch (error) {
      response
        .status(400)
        .json({
          message: errorMessage(error, "Seat assignments could not be saved."),
        });
    }
  });

  app.get("/api/runs", (_request, response) => {
    response.json({
      runs: store.listRuns(),
    });
  });

  app.get("/api/improvements", (request, response) => {
    if (!improvements) {
      response.status(503).json({ message: "Improvement registry is unavailable." });
      return;
    }
    const statusValue = typeof request.query.status === "string" ? request.query.status : undefined;
    const status = statusValue === undefined ? undefined : improvementLifecycleSchema.safeParse(statusValue);
    if (status && !status.success) {
      response.status(400).json({ message: "Unknown improvement status." });
      return;
    }
    const projectId = typeof request.query.projectId === "string" ? request.query.projectId : undefined;
    const sessionId = typeof request.query.sessionId === "string" ? request.query.sessionId : undefined;
    if ((projectId && projectId.length > 160) || (sessionId && sessionId.length > 160)) {
      response.status(400).json({ message: "Improvement filters are too long." });
      return;
    }
    response.json({
      improvements: improvements.list({
        ...(projectId ? { projectId } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(status?.success ? { status: status.data } : {})
      })
    });
  });

  app.get("/api/improvements/:findingId", (request, response) => {
    if (!improvements) {
      response.status(503).json({ message: "Improvement registry is unavailable." });
      return;
    }
    const finding = improvements.get(request.params.findingId);
    if (!finding) {
      response.status(404).json({ message: "Improvement finding not found." });
      return;
    }
    response.json({ improvement: finding });
  });

  app.patch("/api/improvements/:findingId/status", async (request, response) => {
    if (!improvements) {
      response.status(503).json({ message: "Improvement registry is unavailable." });
      return;
    }
    const status = improvementLifecycleSchema.safeParse(request.body?.status);
    const reason = typeof request.body?.reason === "string" ? request.body.reason.trim() : "";
    if (!status.success || !reason || reason.length > 4000) {
      response.status(400).json({ message: "A valid status and concise transition rationale are required." });
      return;
    }
    try {
      const improvement = await improvements.transition(
        request.params.findingId,
        status.data,
        "user",
        reason
      );
      response.json({ improvement });
    } catch (error) {
      const statusCode = error instanceof ImprovementRegistryError
        ? error.code === "NOT_FOUND" ? 404 : 409
        : 400;
      response.status(statusCode).json({
        message: errorMessage(error, "Improvement status could not be updated.")
      });
    }
  });

  app.get("/api/runs/:runId", async (request, response) => {
    const run = await store.readRun(request.params.runId);

    if (!run) {
      response.status(404).json({ message: "Run not found" });
      return;
    }

    response.json({
      ...run,
      events: run.events.filter((event) => isPublicRunEvent(event.type))
    });
  });

  app.get("/api/runs/:runId/blackboard", async (request, response) => {
    if (!blackboard) {
      response.status(503).json({ message: "Blackboard runtime is unavailable." });
      return;
    }
    try {
      const snapshot = await blackboard.readSnapshot({ runId: request.params.runId });
      response.json({ snapshot });
    } catch (error) {
      const message = errorMessage(error, "Blackboard snapshot could not be read.");
      const status = message.startsWith("Unknown run:") ? 404 : 409;
      response.status(status).json({ message });
    }
  });

  app.get("/api/runs/:runId/blackboard/events", async (request, response) => {
    if (!blackboard) {
      response.status(503).json({ message: "Blackboard runtime is unavailable." });
      return;
    }
    const afterSeqRaw = request.query.afterSeq;
    const limitRaw = request.query.limit;
    const afterSeq = afterSeqRaw === undefined ? -1 : Number(afterSeqRaw);
    const limit = limitRaw === undefined ? 100 : Number(limitRaw);
    if (!Number.isInteger(afterSeq) || afterSeq < -1 ||
        !Number.isInteger(limit) || limit < 1 || limit > 500) {
      response.status(400).json({ message: "afterSeq must be an integer >= -1 and limit must be an integer from 1 to 500." });
      return;
    }
    try {
      response.json(await blackboard.readEvents({
        runId: request.params.runId,
        afterSeq,
        limit
      }));
    } catch (error) {
      const message = errorMessage(error, "Blackboard events could not be read.");
      const status = message.startsWith("Unknown run:") ? 404 : 409;
      response.status(status).json({ message });
    }
  });

  app.get("/api/runs/:runId/workspace", async (request, response) => {
    if (!(blackboard instanceof RunStoreBlackboardAdapter)) {
      response.status(503).json({ message: "Blackboard runtime is unavailable." });
      return;
    }
    try {
      response.json({ workspace: await blackboard.readCouncilWorkspace({ runId: request.params.runId }) });
    } catch (error) {
      const message = errorMessage(error, "Council workspace could not be read.");
      response.status(message.startsWith("Unknown run:") ? 404 : 409).json({ message });
    }
  });

  app.get("/api/runs/:runId/workspace/:seatId", (request, response) => {
    if (!councilSeatIds.includes(request.params.seatId as (typeof councilSeatIds)[number])) {
      response.status(400).json({ message: "Seat must be gpt, claude, or grok." });
      return;
    }
    response.status(403).json({
      message: "Private seat workspaces are not exposed through the public HTTP API. An authenticated seat identity is required."
    });
  });

  app.post("/api/orchestration/plans", async (request, response) => {
    if (!(blackboard instanceof RunStoreBlackboardAdapter)) {
      response.status(503).json({ message: "Blackboard runtime is unavailable." });
      return;
    }
    const objective = typeof request.body?.objective === "string" ? request.body.objective.trim() : "";
    if (config.providerMode === "mock") {
      response.status(503).json({ message: "Production planning is disabled in mock mode. Set COE_PROVIDER_MODE=live and configure all Council seat bindings." });
      return;
    }
    if (request.body?.mode !== undefined && request.body.mode !== config.providerMode) {
      response.status(400).json({ message: "Planning uses the configured production provider mode; per-request mode overrides are not accepted." });
      return;
    }
    if (objective.length < 10) {
      response.status(400).json({ message: "Objective must be at least 10 characters." });
      return;
    }
    try {
      const result = await runPlanningSession({
        store,
        board: blackboard,
        providers: council.createCollaborationProviders(),
        objective,
        tool: livePlanningTool()
      });
      response.json(result);
    } catch (error) {
      response.status(400).json({ message: errorMessage(error, "Planning session failed.") });
    }
  });

  app.post("/api/orchestration/project-graphs", async (request, response) => {
    if (!(blackboard instanceof RunStoreBlackboardAdapter)) {
      response.status(503).json({ message: "Blackboard runtime is unavailable." });
      return;
    }
    const objective = typeof request.body?.objective === "string" ? request.body.objective.trim() : "";
    if (objective.length < 10 || objective.length > 4000) {
      response.status(400).json({ message: "Objective must be between 10 and 4000 characters." });
      return;
    }
    const plannerSeatId = request.body?.plannerSeatId ?? "claude";
    if (!councilSeatIds.includes(plannerSeatId as (typeof councilSeatIds)[number])) {
      response.status(400).json({ message: "plannerSeatId must be gpt, claude, or grok." });
      return;
    }
    const requestedProjectId = request.body?.projectId;
    if (requestedProjectId !== undefined &&
        (typeof requestedProjectId !== "string" || !/^[a-zA-Z][a-zA-Z0-9_-]{7,159}$/.test(requestedProjectId))) {
      response.status(400).json({ message: "projectId must be 8 to 160 characters and begin with a letter." });
      return;
    }

    try {
      const providers = council.createCollaborationProviders();
      const planner = providers.find((provider) => provider.agentId === plannerSeatId);
      if (!planner) throw new Error("The selected planner seat has no configured provider.");
      const projectId = requestedProjectId ?? "project_" + randomUUID();
      const result = await runProjectExecutionGraphPlanningSession({
        store,
        board: blackboard,
        providers,
        planner,
        objective,
        projectId,
        createdAt: new Date().toISOString(),
        // This is a server-owned ceiling, never accepted from the request body.
        // No Forge, workspace mutation, shell execution, browser, or deployment capabilities are granted.
        policy: {
          allowedCapabilities: ["reasoning", "structured_output", "independent_verification", "human_approval"],
          allowedTargets: ["council", "human"],
          maxParallelTasks: 3,
          maxPhases: 20,
          maxTasks: 100,
          maxResourceCapacity: 10,
          taskBudgets: {
            maxAttempts: 2,
            timeoutMs: 600000,
            maxOutputChars: 16000,
            maxProviderCalls: 8
          }
        },
        // No fabricated fixture citations: this route currently has no external research adapter.
        tool: {
          name: "no-external-research-adapter",
          async search() { return []; }
        }
      });
      if (result.proposal.status === "needs_clarification") {
        response.status(200).json({
          status: result.proposal.status,
          planningRunId: result.planning.runId,
          planner: result.proposal.planner,
          blockingClarifications: result.proposal.blockingClarifications,
          openQuestions: result.proposal.openQuestions,
          draftHash: result.proposal.draftHash
        });
        return;
      }
      const state = await persistProjectExecutionGraphProposal({
        store,
        board: blackboard,
        proposal: result.proposal,
        proposedAt: new Date().toISOString()
      });
      response.status(201).json({
        status: "proposed",
        planningRunId: result.planning.runId,
        project: state
      });
    } catch (error) {
      response.status(400).json({
        message: errorMessage(error, "Project graph planning failed.")
      });
    }
  });

  app.get("/api/project-graphs", async (_request, response) => {
    if (!(blackboard instanceof RunStoreBlackboardAdapter)) {
      response.status(503).json({ message: "Blackboard runtime is unavailable." });
      return;
    }
    try {
      const graphStore = projectExecutionRuntime?.graphStore ?? new ProjectExecutionGraphStore(blackboard);
      const references = new Map<string, { runId: string; projectId: string }>();
      for (const run of store.listRuns()) {
        for (const event of run.events) {
          if (event.type !== "collaboration.project.graph.created" &&
              event.type !== "collaboration.project.graph.proposed") continue;
          const graph = event.payload.graph as { projectId?: unknown } | undefined;
          if (typeof graph?.projectId !== "string") continue;
          references.set(`${run.runId}:${graph.projectId}`, { runId: run.runId, projectId: graph.projectId });
        }
      }
      const projects = [];
      for (const reference of references.values()) {
        const project = await graphStore.read(reference.runId, reference.projectId);
        if (!project) continue;
        projects.push({
          runId: project.runId,
          projectId: project.projectId,
          objective: project.graph.objective,
          status: project.status,
          version: project.version,
          createdAt: project.graph.createdAt,
          updatedAt: project.cursor.seq >= 0
            ? store.getRun(project.runId)?.events.find((event) => event.seq === project.cursor.seq)?.ts ?? project.graph.createdAt
            : project.graph.createdAt
        });
      }
      projects.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
      response.json({ projects });
    } catch (error) {
      response.status(409).json({ message: errorMessage(error, "Project graph index could not be read.") });
    }
  });

  app.get("/api/project-graphs/:runId/:projectId", async (request, response) => {
    if (!(blackboard instanceof RunStoreBlackboardAdapter)) {
      response.status(503).json({ message: "Blackboard runtime is unavailable." });
      return;
    }
    try {
      const state = await (projectExecutionRuntime?.graphStore ?? new ProjectExecutionGraphStore(blackboard)).read(
        request.params.runId,
        request.params.projectId
      );
      if (!state) {
        response.status(404).json({ message: "Project graph not found." });
        return;
      }
      response.json({ project: state });
    } catch (error) {
      const message = errorMessage(error, "Project graph could not be read.");
      response.status(message.startsWith("Unknown run:") || message.startsWith("Unknown project graph:") ? 404 : 409).json({ message });
    }
  });

  app.get("/api/project-graphs/:runId/:projectId/schedule", async (request, response) => {
    if (!(blackboard instanceof RunStoreBlackboardAdapter)) {
      response.status(503).json({ message: "Blackboard runtime is unavailable." });
      return;
    }
    try {
      const state = await (projectExecutionRuntime?.graphStore ?? new ProjectExecutionGraphStore(blackboard)).read(
        request.params.runId,
        request.params.projectId
      );
      if (!state) {
        response.status(404).json({ message: "Project graph not found." });
        return;
      }
      response.json({ schedule: getProjectScheduleSnapshot(state, new Date().toISOString()) });
    } catch (error) {
      const message = errorMessage(error, "Project schedule could not be evaluated.");
      response.status(message.startsWith("Unknown run:") || message.startsWith("Unknown project graph:") ? 404 : 409).json({ message });
    }
  });

  app.get("/api/project-execution/status", (_request, response) => {
    const runtime = projectExecutionRuntime;
    response.setHeader("Cache-Control", "no-store");
    response.json({
      available: Boolean(runtime?.dispatcher),
      enabled: runtime?.policy.enabled === true,
      policyId: runtime?.policy.policyId ?? null,
      policyVersion: runtime?.policy.version ?? null
    });
  });

  app.post("/api/project-graphs/:runId/:projectId/start", async (request, response) => {
    const identity = sessionAuthority.resolve(readCookie(request.headers.cookie, "coe_session"));
    if (!identity || !sessionAuthority.verifyCsrf(identity, request.get("x-coe-csrf"))) {
      response.status(401).json({ message: "A valid local session and session-bound CSRF token are required." });
      return;
    }
    if (!(blackboard instanceof RunStoreBlackboardAdapter) || !projectExecutionRuntime) {
      response.status(503).json({ message: "Project execution runtime is unavailable." });
      return;
    }
    if (!projectExecutionRuntime.policy.enabled) {
      response.status(409).json({ message: "Project start is disabled by the host autonomy policy. The graph was not changed." });
      return;
    }
    const expectedGraphVersion = request.body?.expectedGraphVersion;
    if (!Number.isInteger(expectedGraphVersion) || expectedGraphVersion < 1) {
      response.status(400).json({ message: "A positive expectedGraphVersion is required." });
      return;
    }
    try {
      const state = await projectExecutionRuntime.graphStore.read(request.params.runId, request.params.projectId);
      if (!state) {
        response.status(404).json({ message: "Project graph not found." });
        return;
      }
      if (state.version !== expectedGraphVersion) {
        response.status(409).json({ message: "Project graph changed; refresh before starting.", currentVersion: state.version });
        return;
      }
      if (state.status !== "approved") {
        response.status(409).json({ message: "Only an approved project can be started." });
        return;
      }
      let updated = await projectExecutionRuntime.graphStore.startProject({
        runId: state.runId,
        projectId: state.projectId,
        startedAt: new Date().toISOString(),
        expectedVersion: expectedGraphVersion,
        actionId: "project-start:" + state.projectId + ":v" + expectedGraphVersion + ":session:" + identity.sessionId
      });
      const initialPhases = updated.graph.phases.filter((phase) => phase.dependsOnPhaseIds.length === 0);
      for (const phase of initialPhases) {
        updated = await projectExecutionRuntime.graphStore.startPhase({
          runId: updated.runId,
          projectId: updated.projectId,
          phaseId: phase.phaseId,
          startedAt: new Date().toISOString(),
          actionId: "project-start-phase:" + updated.projectId + ":" + phase.phaseId + ":v" + expectedGraphVersion
        });
      }
      response.status(200).json({ project: updated });
    } catch (error) {
      const message = errorMessage(error, "Project could not be started.");
      const status = message.startsWith("Unknown run:") || message.startsWith("Unknown project graph:") ? 404 : 409;
      response.status(status).json({ message });
    }
  });

  app.post("/api/project-graphs/:runId/:projectId/phases/:phaseId/start", async (request, response) => {
    const identity = sessionAuthority.resolve(readCookie(request.headers.cookie, "coe_session"));
    if (!identity || !sessionAuthority.verifyCsrf(identity, request.get("x-coe-csrf"))) {
      response.status(401).json({ message: "A valid local session and session-bound CSRF token are required." });
      return;
    }
    if (!(blackboard instanceof RunStoreBlackboardAdapter) || !projectExecutionRuntime) {
      response.status(503).json({ message: "Project execution runtime is unavailable." });
      return;
    }
    if (!projectExecutionRuntime.policy.enabled) {
      response.status(409).json({ message: "Phase start is disabled by the host autonomy policy. The phase was not changed." });
      return;
    }
    const expectedGraphVersion = request.body?.expectedGraphVersion;
    if (!Number.isInteger(expectedGraphVersion) || expectedGraphVersion < 1) {
      response.status(400).json({ message: "A positive expectedGraphVersion is required." });
      return;
    }
    try {
      const state = await projectExecutionRuntime.graphStore.read(request.params.runId, request.params.projectId);
      if (!state) {
        response.status(404).json({ message: "Project graph not found." });
        return;
      }
      if (state.version !== expectedGraphVersion) {
        response.status(409).json({ message: "Project graph changed; refresh before starting the phase.", currentVersion: state.version });
        return;
      }
      if (state.status !== "running") {
        response.status(409).json({ message: "Only a running project can start another phase." });
        return;
      }
      const updated = await projectExecutionRuntime.graphStore.startPhase({
        runId: state.runId,
        projectId: state.projectId,
        phaseId: request.params.phaseId,
        startedAt: new Date().toISOString(),
        expectedVersion: expectedGraphVersion,
        actionId: "project-phase-start-" + createHash("sha256").update([state.projectId, request.params.phaseId, String(expectedGraphVersion), identity.sessionId].join("\\0")).digest("hex")
      });
      response.status(200).json({ project: updated });
    } catch (error) {
      const message = errorMessage(error, "Project phase could not be started.");
      const status = message.startsWith("Unknown run:") || message.startsWith("Unknown project graph:") ? 404 : 409;
      response.status(status).json({ message });
    }
  });

  app.post("/api/project-graphs/:runId/:projectId/dispatch", async (request, response) => {
    const identity = sessionAuthority.resolve(readCookie(request.headers.cookie, "coe_session"));
    if (!identity || !sessionAuthority.verifyCsrf(identity, request.get("x-coe-csrf"))) {
      response.status(401).json({ message: "A valid local session and session-bound CSRF token are required." });
      return;
    }
    if (!(blackboard instanceof RunStoreBlackboardAdapter) || !projectExecutionRuntime?.dispatcher) {
      response.status(503).json({ message: "Project Council dispatch runtime is unavailable." });
      return;
    }
    if (!projectExecutionRuntime.policy.enabled) {
      response.status(409).json({ message: "Project Council dispatch is disabled by the host autonomy policy. No tasks were claimed or executed." });
      return;
    }
    const expectedGraphVersion = request.body?.expectedGraphVersion;
    const leaseDurationMs = request.body?.leaseDurationMs ?? 60_000;
    if (!Number.isInteger(expectedGraphVersion) || expectedGraphVersion < 1 ||
        !Number.isInteger(leaseDurationMs) || leaseDurationMs < 1000 || leaseDurationMs > 86_400_000) {
      response.status(400).json({ message: "A positive expectedGraphVersion and leaseDurationMs between 1000 and 86400000 are required." });
      return;
    }
    try {
      const state = await projectExecutionRuntime.graphStore.read(request.params.runId, request.params.projectId);
      if (!state) {
        response.status(404).json({ message: "Project graph not found." });
        return;
      }
      if (state.version !== expectedGraphVersion) {
        response.status(409).json({ message: "Project graph changed; refresh before dispatch.", currentVersion: state.version });
        return;
      }
      if (state.status !== "running") {
        response.status(409).json({ message: "Only an approved and running project can be dispatched." });
        return;
      }
      const result = await projectExecutionRuntime.dispatcher.dispatch({
        runId: state.runId,
        projectId: state.projectId,
        workerId: projectExecutionRuntime.workerId,
        now: new Date().toISOString(),
        leaseDurationMs
      });
      response.status(200).json({ result });
    } catch (error) {
      const message = errorMessage(error, "Project Council dispatch failed.");
      const status = message.startsWith("Unknown run:") || message.startsWith("Unknown project graph:") ? 404 : 409;
      response.status(status).json({ message });
    }
  });

  app.post("/api/project-graphs/:runId/:projectId/phases/:phaseId/criteria/:criterionId/verify", async (request, response) => {
    const identity = sessionAuthority.resolve(readCookie(request.headers.cookie, "coe_session"));
    if (!identity || !sessionAuthority.verifyCsrf(identity, request.get("x-coe-csrf"))) {
      response.status(401).json({ message: "A valid local session and session-bound CSRF token are required." });
      return;
    }
    if (!(blackboard instanceof RunStoreBlackboardAdapter) || !projectExecutionRuntime?.verifier) {
      response.status(503).json({ message: "Trusted project verification runtime is unavailable." });
      return;
    }
    const expectedGraphVersion = request.body?.expectedGraphVersion;
    const taskId = typeof request.body?.taskId === "string" ? request.body.taskId : "";
    const contractId = typeof request.body?.contractId === "string" ? request.body.contractId : "";
    const artifactRef = typeof request.body?.artifactRef === "string" ? request.body.artifactRef : "";
    if (!Number.isInteger(expectedGraphVersion) || expectedGraphVersion < 1 ||
        !taskId.trim() || !contractId.trim() || !artifactRef.trim()) {
      response.status(400).json({ message: "A positive expectedGraphVersion and persisted task artifact identity are required." });
      return;
    }
    try {
      const state = await projectExecutionRuntime.graphStore.read(request.params.runId, request.params.projectId);
      if (!state) {
        response.status(404).json({ message: "Project graph not found." });
        return;
      }
      if (state.version !== expectedGraphVersion) {
        response.status(409).json({ message: "Project graph changed; refresh before running phase verification.", currentVersion: state.version });
        return;
      }
      const criterion = state.graph.acceptanceCriteria.find((item) => item.criterionId === request.params.criterionId);
      if (!criterion || criterion.ownerKind !== "phase" || criterion.ownerId !== request.params.phaseId ||
          criterion.verificationMethod === "human_review" || criterion.verificationMethod === "manual_check") {
        response.status(409).json({ message: "This route only executes declared automated phase criteria." });
        return;
      }
      const updated = await projectExecutionRuntime.verifier.verifyPhaseCriterion({
        runId: state.runId,
        projectId: state.projectId,
        phaseId: request.params.phaseId,
        criterionId: criterion.criterionId,
        taskId,
        contractId,
        artifactRef,
        expectedGraphVersion,
        actionId: "phase-verification-" + createHash("sha256")
          .update([state.runId, state.projectId, request.params.phaseId, criterion.criterionId, taskId, contractId, artifactRef, String(expectedGraphVersion), identity.sessionId].join("\\0"))
          .digest("hex")
      });
      response.status(200).json({ project: updated });
    } catch (error) {
      const message = errorMessage(error, "Phase criterion verification failed.");
      const status = message.startsWith("Unknown run:") || message.startsWith("Unknown project graph:") ? 404 : 409;
      response.status(status).json({ message });
    }
  });

  app.post("/api/project-graphs/:runId/:projectId/phases/:phaseId/criteria/:criterionId/review", async (request, response) => {
    const identity = sessionAuthority.resolve(readCookie(request.headers.cookie, "coe_session"));
    if (!identity || !sessionAuthority.verifyCsrf(identity, request.get("x-coe-csrf"))) {
      response.status(401).json({ message: "A valid local session and session-bound CSRF token are required." });
      return;
    }
    if (!(blackboard instanceof RunStoreBlackboardAdapter) || !projectExecutionRuntime) {
      response.status(503).json({ message: "Project execution runtime is unavailable." });
      return;
    }
    const expectedGraphVersion = request.body?.expectedGraphVersion;
    const result = request.body?.result;
    const note = typeof request.body?.note === "string" ? request.body.note.trim() : "";
    if (!Number.isInteger(expectedGraphVersion) || expectedGraphVersion < 1 ||
        result !== "passed" || note.length < 8 || note.length > 4000) {
      response.status(400).json({ message: "A positive expectedGraphVersion, passed result, and an 8–4000 character review note are required." });
      return;
    }
    try {
      const state = await projectExecutionRuntime.graphStore.read(request.params.runId, request.params.projectId);
      if (!state) {
        response.status(404).json({ message: "Project graph not found." });
        return;
      }
      if (state.version !== expectedGraphVersion) {
        response.status(409).json({ message: "Project graph changed; refresh before recording phase verification.", currentVersion: state.version });
        return;
      }
      const phase = state.phases.find((item) => item.phaseId === request.params.phaseId);
      const criterion = state.graph.acceptanceCriteria.find((item) => item.criterionId === request.params.criterionId);
      if (!phase || !criterion || criterion.ownerKind !== "phase" || criterion.ownerId !== request.params.phaseId) {
        response.status(404).json({ message: "Phase acceptance criterion not found." });
        return;
      }
      if (phase.status !== "active") {
        response.status(409).json({ message: "Phase criteria can only be reviewed while the phase is active." });
        return;
      }
      if (criterion.verificationMethod !== "human_review" && criterion.verificationMethod !== "manual_check") {
        response.status(409).json({ message: "This criterion requires its configured trusted verifier; it cannot be attested through the human review route." });
        return;
      }
      const reviewId = randomUUID();
      const evidenceRef = "human-phase-review:" + reviewId;
      const evidenceSha256 = createHash("sha256")
        .update([state.runId, state.projectId, phase.phaseId, criterion.criterionId, result, note, identity.userId, identity.sessionId].join("\\0"))
        .digest("hex");
      const updated = await projectExecutionRuntime.graphStore.recordTrustedPhaseReview({
        runId: state.runId,
        projectId: state.projectId,
        ownerId: phase.phaseId,
        criterionId: criterion.criterionId,
        result,
        evidenceRef,
        evidenceSha256,
        note,
        reviewer: identity.userId + "@session:" + identity.sessionId,
        reviewedAt: new Date().toISOString(),
        actionId: "human-phase-review:" + reviewId
      });
      response.status(200).json({ project: updated });
    } catch (error) {
      const message = errorMessage(error, "Phase criterion review could not be recorded.");
      const status = message.startsWith("Unknown run:") || message.startsWith("Unknown project graph:") ? 404 : 409;
      response.status(status).json({ message });
    }
  });

  app.post("/api/project-graphs/:runId/:projectId/phases/:phaseId/complete", async (request, response) => {
    const identity = sessionAuthority.resolve(readCookie(request.headers.cookie, "coe_session"));
    if (!identity || !sessionAuthority.verifyCsrf(identity, request.get("x-coe-csrf"))) {
      response.status(401).json({ message: "A valid local session and session-bound CSRF token are required." });
      return;
    }
    if (!(blackboard instanceof RunStoreBlackboardAdapter) || !projectExecutionRuntime) {
      response.status(503).json({ message: "Project execution runtime is unavailable." });
      return;
    }
    const expectedGraphVersion = request.body?.expectedGraphVersion;
    if (!Number.isInteger(expectedGraphVersion) || expectedGraphVersion < 1) {
      response.status(400).json({ message: "A positive expectedGraphVersion is required." });
      return;
    }
    try {
      const state = await projectExecutionRuntime.graphStore.read(request.params.runId, request.params.projectId);
      if (!state) {
        response.status(404).json({ message: "Project graph not found." });
        return;
      }
      if (state.version !== expectedGraphVersion) {
        response.status(409).json({ message: "Project graph changed; refresh before completing the phase.", currentVersion: state.version });
        return;
      }
      const definition = state.graph.phases.find((phase) => phase.phaseId === request.params.phaseId);
      const phase = state.phases.find((item) => item.phaseId === request.params.phaseId);
      if (!definition || !phase) {
        response.status(404).json({ message: "Project phase not found." });
        return;
      }
      if (phase.status !== "active") {
        response.status(409).json({ message: "Only an active phase can be submitted for milestone review." });
        return;
      }
      const requiredCriteria = state.graph.acceptanceCriteria.filter((criterion) =>
        criterion.ownerKind === "phase" && criterion.ownerId === phase.phaseId && criterion.required
      );
      const unverifiedCriteria = requiredCriteria.filter((criterion) => {
        const evidence = state.verifications.find((item) =>
          item.ownerKind === "phase" && item.ownerId === phase.phaseId &&
          item.criterionId === criterion.criterionId && item.attempt === 0
        );
        return !evidence || evidence.result !== "passed" || !evidence.trusted;
      });
      if (unverifiedCriteria.length > 0) {
        response.status(409).json({
          message: "Required phase acceptance criteria need trusted passing verification before completion.",
          unverifiedCriterionIds: unverifiedCriteria.map((criterion) => criterion.criterionId)
        });
        return;
      }
      const taskIds = new Set(definition.taskIds);
      const evidenceRefs = state.tasks
        .filter((task) => taskIds.has(task.taskId) && task.status === "completed")
        .flatMap((task) => task.outputs.map((output) => output.artifactRef));
      const updated = await projectExecutionRuntime.graphStore.completePhase({
        runId: state.runId,
        projectId: state.projectId,
        phaseId: phase.phaseId,
        evidenceRefs,
        completedAt: new Date().toISOString(),
        expectedVersion: expectedGraphVersion,
        actionId: "project-phase-complete-" + createHash("sha256").update([state.projectId, phase.phaseId, String(expectedGraphVersion), identity.sessionId].join("\\0")).digest("hex")
      });
      response.status(200).json({ project: updated });
    } catch (error) {
      const message = errorMessage(error, "Project phase could not be completed.");
      const status = message.startsWith("Unknown run:") || message.startsWith("Unknown project graph:") ? 404 : 409;
      response.status(status).json({ message });
    }
  });

  app.post("/api/project-graphs/:runId/:projectId/milestones/:phaseId/reviews", async (request, response) => {
    const identity = sessionAuthority.resolve(readCookie(request.headers.cookie, "coe_session"));
    if (!identity || !sessionAuthority.verifyCsrf(identity, request.get("x-coe-csrf"))) {
      response.status(401).json({ message: "A valid local session and session-bound CSRF token are required." });
      return;
    }
    if (!(blackboard instanceof RunStoreBlackboardAdapter)) {
      response.status(503).json({ message: "Blackboard runtime is unavailable." });
      return;
    }
    const decision = request.body?.decision;
    const comment = typeof request.body?.comment === "string" ? request.body.comment.trim() : "";
    const expectedGraphVersion = request.body?.expectedGraphVersion;
    if (!["accept", "reject", "request_changes"].includes(decision) ||
        !Number.isInteger(expectedGraphVersion) || expectedGraphVersion < 1 || comment.length > 4000 ||
        (decision !== "accept" && comment.length === 0)) {
      response.status(400).json({ message: "A valid decision, positive expectedGraphVersion, and a comment for reject/request_changes are required." });
      return;
    }
    try {
      const graphStore = projectExecutionRuntime?.graphStore ?? new ProjectExecutionGraphStore(blackboard);
      const state = await graphStore.read(request.params.runId, request.params.projectId);
      if (!state) {
        response.status(404).json({ message: "Project graph not found." });
        return;
      }
      if (state.version !== expectedGraphVersion) {
        response.status(409).json({ message: "Project graph changed; refresh the milestone before reviewing.", currentVersion: state.version });
        return;
      }
      const phase = state.phases.find((item) => item.phaseId === request.params.phaseId);
      if (!phase) {
        response.status(404).json({ message: "Project phase not found." });
        return;
      }
      if (phase.status !== "completed") {
        response.status(409).json({ message: "Only a completed phase can receive a milestone review." });
        return;
      }
      if (decision !== "accept" && state.graph.phases.some((dependent) =>
        dependent.dependsOnPhaseIds.includes(phase.phaseId) &&
        state.phases.find((runtime) => runtime.phaseId === dependent.phaseId)?.status !== "pending")) {
        response.status(409).json({ message: "A completed phase cannot be rejected or reopened after dependent phase execution has started." });
        return;
      }
      const review = {
        schemaVersion: 1 as const,
        reviewId: randomUUID(),
        projectId: state.projectId,
        scopeId: state.scopeId,
        phaseId: phase.phaseId,
        expectedGraphVersion,
        decision: decision as "accept" | "reject" | "request_changes",
        reviewerUserId: identity.userId,
        reviewerSessionId: identity.sessionId,
        comment,
        recordedAt: new Date().toISOString()
      };
      const latestRun = store.getRun(state.runId);
      if (!latestRun) {
        response.status(404).json({ message: "Project run not found." });
        return;
      }
      const receipt = await blackboard.append({
        runId: state.runId,
        expectedLastSeq: latestRun.events.at(-1)?.seq ?? -1,
        idempotencyKey: `project-milestone-review:${review.reviewId}`,
        event: { type: "collaboration.project.milestone.review.recorded", payload: review }
      });
      response.status(201).json({ review: receipt.event.payload, seq: receipt.event.seq });
    } catch (error) {
      const message = errorMessage(error, "Milestone review could not be recorded.");
      const status = message.startsWith("Unknown run:") ? 404 : 409;
      response.status(status).json({ message });
    }
  });

  app.post("/api/project-graphs/:runId/:projectId/milestones/:phaseId/rework", async (request, response) => {
    const identity = sessionAuthority.resolve(readCookie(request.headers.cookie, "coe_session"));
    if (!identity || !sessionAuthority.verifyCsrf(identity, request.get("x-coe-csrf"))) {
      response.status(401).json({ message: "A valid local session and session-bound CSRF token are required." });
      return;
    }
    if (!(blackboard instanceof RunStoreBlackboardAdapter)) {
      response.status(503).json({ message: "Blackboard runtime is unavailable." });
      return;
    }
    const { reviewId, expectedGraphVersion } = request.body ?? {};
    if (typeof reviewId !== "string" || !reviewId.trim() || !Number.isInteger(expectedGraphVersion) || expectedGraphVersion < 1) {
      response.status(400).json({ message: "A reviewId and positive expectedGraphVersion are required." });
      return;
    }
    try {
      const graphStore = projectExecutionRuntime?.graphStore ?? new ProjectExecutionGraphStore(blackboard);
      const state = await graphStore.read(request.params.runId, request.params.projectId);
      if (!state) {
        response.status(404).json({ message: "Project graph not found." });
        return;
      }
      if (state.version !== expectedGraphVersion) {
        response.status(409).json({ message: "Project graph changed; refresh before reopening the phase.", currentVersion: state.version });
        return;
      }
      const latestReview = [...state.milestoneReviews].reverse().find((review) => review.phaseId === request.params.phaseId);
      if (!latestReview || latestReview.reviewId !== reviewId || (latestReview.decision !== "reject" && latestReview.decision !== "request_changes")) {
        response.status(409).json({ message: "Rework must reference the latest reject or request-changes review." });
        return;
      }
      const updated = await graphStore.reopenPhase({
        runId: request.params.runId,
        projectId: request.params.projectId,
        phaseId: request.params.phaseId,
        reviewId,
        reopenedAt: new Date().toISOString(),
        actionId: `milestone-rework:${reviewId}:${identity.sessionId}`
      });
      response.status(200).json({ phase: updated.phases.find((phase) => phase.phaseId === request.params.phaseId), version: updated.version });
    } catch (error) {
      const message = errorMessage(error, "Phase could not be reopened for rework.");
      const status = message.startsWith("Unknown ") ? 404 : 409;
      response.status(status).json({ message });
    }
  });

  app.post("/api/project-graphs/:runId/:projectId/approve", async (request, response) => {
    const identity = sessionAuthority.resolve(readCookie(request.headers.cookie, "coe_session"));
    if (!identity || !sessionAuthority.verifyCsrf(identity, request.get("x-coe-csrf"))) {
      response.status(401).json({ message: "A valid local session and session-bound CSRF token are required." });
      return;
    }
    if (!(blackboard instanceof RunStoreBlackboardAdapter)) {
      response.status(503).json({ message: "Blackboard runtime is unavailable." });
      return;
    }
    const expectedDraftHash = request.body?.expectedDraftHash;
    if (typeof expectedDraftHash !== "string" || !/^[a-f0-9]{64}$/i.test(expectedDraftHash)) {
      response.status(400).json({ message: "A 64-character SHA-256 expectedDraftHash is required." });
      return;
    }
    try {
      const state = await (projectExecutionRuntime?.graphStore ?? new ProjectExecutionGraphStore(blackboard)).approveProposal({
        runId: request.params.runId,
        projectId: request.params.projectId,
        expectedDraftHash,
        approvedBy: `${identity.userId} (session ${identity.sessionId})`,
        approvedAt: new Date().toISOString()
      });
      response.json({ project: state });
    } catch (error) {
      const message = errorMessage(error, "Project proposal could not be approved.");
      const status = message.startsWith("Unknown run:") || message.startsWith("Unknown project graph:") ? 404 : 409;
      response.status(status).json({ message });
    }
  });
  app.post("/api/runs", async (request, response) => {
    try {
      readMode(request.body?.mode, config.providerMode);
      const run = await council.startRun(request.body);
      response.status(202).json(run);
    } catch (error) {
      response.status(400).json({
        message: error instanceof Error ? error.message : "Invalid run request",
      });
    }
  });

  app.post("/api/runs/:runId/cancel", (request, response) => {
    const runId = request.params.runId;
    if (!council.cancelRun(runId)) {
      response.status(409).json({ message: "This run is not active." });
      return;
    }
    response.status(202).json({ runId, cancelling: true });
  });

  app.post("/api/evals", async (request, response) => {
    try {
      const result = await evals.runSuite({
        mode: readMode(request.body?.mode, config.providerMode),
      });
      response.status(201).json(result);
    } catch (error) {
      response.status(400).json({
        message:
          error instanceof Error ? error.message : "Evaluation run failed",
      });
    }
  });

  app.get("/api/evals", async (_request, response) => {
    response.json({
      evals: await evals.listSuites(),
    });
  });

  app.post("/api/conversations", async (request, response) => {
    try {
      const created = await conversations.create({
        metadata: readMetadata(request.body?.metadata),
      });
      response.status(201).json(created);
    } catch (error) {
      response
        .status(400)
        .json({
          message: errorMessage(error, "Could not create the conversation"),
        });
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

  app.post(
    "/api/conversations/:conversationId/messages",
    async (request, response) => {
      const text =
        typeof request.body?.text === "string" ? request.body.text : "";

      const wantsStream = request.headers.accept?.includes("text/event-stream") === true;
      if (wantsStream) {
        response.status(200);
        response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        response.setHeader("Cache-Control", "no-cache, no-transform");
        response.setHeader("Connection", "keep-alive");
        response.flushHeaders();
      }
      try {
        const result = await conversations.postMessage(
          request.params.conversationId,
          text,
          readMode(request.body?.mode, config.providerMode),
          wantsStream ? (token) => response.write(`event: token\ndata: ${JSON.stringify({ token })}\n\n`) : undefined
        );
        if (wantsStream) {
          response.write(`event: complete\ndata: ${JSON.stringify(result)}\n\n`);
          response.end();
        } else {
          response.json(result);
        }
      } catch (error) {
        const status = error instanceof ConversationNotFound ? 404
          : error instanceof ConversationPersistError ? 500 : 400;
        const message = errorMessage(error, "Could not accept the message");
        if (wantsStream) {
          response.write(`event: error\ndata: ${JSON.stringify({ message })}\n\n`);
          response.end();
        } else {
          response.status(status).json({ message });
        }
      }
    },
  );

  app.post("/api/evals/:evalId/reviews", async (request, response) => {
    const caseId =
      typeof request.body?.caseId === "string" ? request.body.caseId : "";
    const scores = readBlindScores(request.body?.scores);
    const note =
      typeof request.body?.note === "string" ? request.body.note : "";
    if (!caseId || !scores) {
      response
        .status(400)
        .json({
          message: "A case id and two scores from 0 to 5 are required.",
        });
      return;
    }

    try {
      const result = await evals.recordBlindScores(request.params.evalId, {
        caseId,
        scores,
        note,
      });
      if (!result) {
        response.status(404).json({ message: "Evaluation run not found" });
        return;
      }
      response.json(result);
    } catch (error) {
      response
        .status(400)
        .json({ message: errorMessage(error, "Could not record the review") });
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

  attachCouncilLoop(app, new CouncilLoopHost(() => {
    if (!providerRegistry || !seatBindings) {
      throw namedLoopError("Seat settings are unavailable.");
    }
    return createSeatSpeaker(config, providerRegistry, seatBindings.getBindings());
  }, store, conversationalBlackboard));

  app.get("*", (_request, response) => {
    response.sendFile(path.join(publicDir, "index.html"));
  });

  return app;
}

function readSessionLifecycleEvent(value: unknown): SessionLifecycleEventInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Session event must be an object.");
  }
  const event = value as Record<string, unknown>;
  const payload = event.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Session event payload must be an object.");
  }
  const details = payload as Record<string, unknown>;
  if (event.type !== "conversation.session.created" && event.type !== "conversation.session.activity" && event.type !== "conversation.session.expired") {
    throw new Error("Unsupported session event type.");
  }
  if (typeof event.sessionId !== "string" || typeof event.occurredAt !== "string" ||
      details.schemaVersion !== 1 || typeof details.personalityId !== "number" ||
      typeof details.createdAt !== "string" || typeof details.lastActivityAt !== "string" ||
      typeof details.absoluteExpiresAt !== "string" ||
      !(details.expiredAt === null || typeof details.expiredAt === "string") ||
      !(details.expiryReason === null || details.expiryReason === "idle_timeout" || details.expiryReason === "absolute_lifetime")) {
    throw new Error("Session event fields are incomplete or invalid.");
  }
  return {
    sessionId: event.sessionId,
    type: event.type,
    occurredAt: event.occurredAt,
    payload: {
      schemaVersion: 1,
      personalityId: details.personalityId,
      createdAt: details.createdAt,
      lastActivityAt: details.lastActivityAt,
      absoluteExpiresAt: details.absoluteExpiresAt,
      expiredAt: details.expiredAt,
      expiryReason: details.expiryReason
    }
  };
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

function namedLoopError(message: string): Error {
  const error = new Error(message);
  error.name = "ValidationError";
  return error;
}

function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    try { return decodeURIComponent(value); } catch { return undefined; }
  }
  return undefined;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function readBlindScores(
  value: unknown,
): [number | null, number | null] | undefined {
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

function readMode(value: unknown, configuredMode: ProviderMode): ProviderMode | undefined {
  if (value === undefined) return undefined;
  if (value !== configuredMode) {
    throw new Error("Per-request provider mode overrides are disabled. Use the configured production provider mode.");
  }
  if (value === "mock" || value === "live" || value === "ollama") {
    return value;
  }

  return undefined;
}

function readProviderId(value: string): ProviderId | undefined {
  return providerIds.find((providerId) => providerId === value);
}