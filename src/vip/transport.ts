import { randomUUID, timingSafeEqual } from "node:crypto";
import express, { type NextFunction, type Request, type Response, type Router } from "express";
import {
  validateVipMessageAt,
  vipErrorEnvelopeSchema,
  vipVersion,
  type VipEnvelope
} from "./contracts.js";
import { VipTaskStore, VipTaskStoreError, type VipTaskEvent } from "./taskStore.js";

type VipRequest = Request & { vipPrincipal?: "voxis" };

type TransportOptions = {
  enabled: boolean;
  secret?: string;
  store: VipTaskStore;
  clock?: () => Date;
  heartbeatMs?: number;
  maxSubmissionsPerMinute?: number;
  maxConcurrentStreams?: number;
};

const loopbackAddress = (address?: string): boolean => {
  if (!address) return false;
  const normalized = address.toLowerCase().replace(/^::ffff:/, "");
  return normalized === "::1" || normalized === "127.0.0.1" || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(normalized);
};

function authMiddleware(secret: string) {
  const expected = Buffer.from(secret, "utf8");
  return (request: VipRequest, response: Response, next: NextFunction) => {
    if (!loopbackAddress(request.socket.remoteAddress)) {
      sendError(response, new VipTaskStoreError("VIP_AUTHORIZATION_DENIED", "VIP v1 accepts loopback peers only."));
      return;
    }
    const header = request.header("authorization") || "";
    const match = /^Bearer ([^\s]+)$/.exec(header);
    if (!match) {
      sendError(response, new VipTaskStoreError("VIP_AUTHENTICATION_FAILED", "VIP bearer authentication is required."));
      return;
    }
    const supplied = Buffer.from(match[1], "utf8");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      sendError(response, new VipTaskStoreError("VIP_AUTHENTICATION_FAILED", "VIP bearer authentication failed."));
      return;
    }
    request.vipPrincipal = "voxis";
    next();
  };
}

function errorCode(error: unknown): string {
  if (error instanceof VipTaskStoreError) return error.code;
  if (error && typeof error === "object" && "type" in error && error.type === "entity.too.large") return "VIP_PAYLOAD_TOO_LARGE";
  if (error instanceof SyntaxError) return "VIP_INVALID_ENVELOPE";
  const message = error instanceof Error ? error.message : "";
  const prefix = /^(VIP_[A-Z_]+):/.exec(message);
  return prefix?.[1] || "VIP_INTERNAL_ERROR";
}

function sendError(response: Response, error: unknown, correlationId = randomUUID()): void {
  const code = errorCode(error);
  const known = [
    "VIP_INVALID_ENVELOPE", "VIP_UNSUPPORTED_VERSION", "VIP_AUTHENTICATION_FAILED",
    "VIP_AUTHORIZATION_DENIED", "VIP_SCOPE_INVALID", "VIP_PAYLOAD_TOO_LARGE",
    "VIP_IDEMPOTENCY_CONFLICT", "VIP_TASK_NOT_FOUND", "VIP_TASK_EXPIRED",
    "VIP_TASK_CANCELLED", "VIP_CAPABILITY_UNAVAILABLE", "VIP_RATE_LIMITED",
    "VIP_UPSTREAM_UNAVAILABLE", "VIP_INTERNAL_ERROR"
  ] as const;
  const safeCode = known.includes(code as typeof known[number]) ? code as typeof known[number] : "VIP_INTERNAL_ERROR";
  const status = safeCode === "VIP_TASK_NOT_FOUND" ? 404
    : safeCode === "VIP_IDEMPOTENCY_CONFLICT" ? 409
    : safeCode === "VIP_AUTHENTICATION_FAILED" ? 401
    : safeCode === "VIP_AUTHORIZATION_DENIED" || safeCode === "VIP_SCOPE_INVALID" ? 403
    : safeCode === "VIP_PAYLOAD_TOO_LARGE" ? 413
    : safeCode === "VIP_RATE_LIMITED" ? 429
    : safeCode === "VIP_UPSTREAM_UNAVAILABLE" ? 503
    : safeCode === "VIP_INTERNAL_ERROR" ? 500
    : 400;
  const envelope = vipErrorEnvelopeSchema.parse({
    protocol: "vip", version: vipVersion, messageId: randomUUID(), correlationId,
    createdAt: new Date().toISOString(), sender: "coe", recipient: "voxis",
    error: { code: safeCode, message: error instanceof Error ? error.message.slice(0, 500) : "VIP request failed.", retryable: safeCode === "VIP_UPSTREAM_UNAVAILABLE" }
  });
  response.status(status).json(envelope);
}

function eventEnvelope(event: VipTaskEvent, scope: VipEnvelope["scope"], correlationId: string): VipEnvelope {
  return {
    protocol: "vip", version: vipVersion, messageId: randomUUID(), correlationId,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 600000).toISOString(),
    sender: "coe", recipient: "voxis", operation: "event.stream",
    mode: "standard", scope, payload: event
  };
}

function parseLastEventId(value: string | undefined, taskId: string): number {
  if (!value) return 0;
  const separator = value.lastIndexOf(":");
  if (separator < 0 || decodeURIComponent(value.slice(0, separator)) !== taskId) {
    throw new VipTaskStoreError("VIP_INVALID_ENVELOPE", "Last-Event-ID does not match the requested task.");
  }
  const sequence = Number(value.slice(separator + 1));
  if (!Number.isSafeInteger(sequence) || sequence < 0) {
    throw new VipTaskStoreError("VIP_INVALID_ENVELOPE", "Last-Event-ID sequence is invalid.");
  }
  return sequence;
}

function writeSse(response: Response, event: VipTaskEvent, scope: VipEnvelope["scope"], correlationId: string): void {
  response.write(`id: ${encodeURIComponent(event.taskId)}:${event.sequence}\n`);
  response.write("event: " + event.eventType + "\n");
  response.write("data: " + JSON.stringify(eventEnvelope(event, scope, correlationId)) + "\n\n");
}

/**
 * Creates the VIP v1 loopback transport router.
 * Returns undefined unless explicitly enabled with a dedicated >=32-byte secret.
 * This factory is intentionally not mounted by the application bootstrap.
 */
export function createVipTransportRouter(options: TransportOptions): Router | undefined {
  if (!options.enabled || typeof options.secret !== "string" || Buffer.byteLength(options.secret, "utf8") < 32) {
    return undefined;
  }
  const router = express.Router();
  const heartbeatMs = options.heartbeatMs ?? 15000;
  const maxSubmissionsPerMinute = options.maxSubmissionsPerMinute ?? 60;
  const maxConcurrentStreams = options.maxConcurrentStreams ?? 10;
  if (!Number.isInteger(heartbeatMs) || heartbeatMs < 1000 || heartbeatMs > 60000) {
    throw new TypeError("VIP heartbeat interval must be between 1000 and 60000 ms.");
  }
  if (!Number.isInteger(maxSubmissionsPerMinute) || maxSubmissionsPerMinute < 1 || maxSubmissionsPerMinute > 600
    || !Number.isInteger(maxConcurrentStreams) || maxConcurrentStreams < 1 || maxConcurrentStreams > 100) {
    throw new TypeError("VIP transport rate and stream limits are invalid.");
  }
  const submissionTimes: number[] = [];
  let activeStreams = 0;

  router.use(authMiddleware(options.secret));
  router.use(express.json({ limit: "64kb", strict: true }));
  router.use((request: Request, response: Response, next: NextFunction) => {
    const bodySize = Buffer.byteLength(JSON.stringify(request.body ?? {}), "utf8");
    if (bodySize > 64 * 1024) {
      sendError(response, new VipTaskStoreError("VIP_PAYLOAD_TOO_LARGE", "VIP request body exceeds 64 KiB."));
      return;
    }
    next();
  });

  router.post("/tasks", async (request: VipRequest, response: Response) => {
    try {
      if (request.vipPrincipal !== "voxis") throw new VipTaskStoreError("VIP_AUTHORIZATION_DENIED", "Authenticated principal is unavailable.");
      const validated = validateVipMessageAt(request.body, request.vipPrincipal);
      if (validated.message.operation !== "task.submit") throw new VipTaskStoreError("VIP_INVALID_ENVELOPE", "Expected task.submit.");
      const nowMs = Date.now();
      while (submissionTimes.length && submissionTimes[0] <= nowMs - 60000) submissionTimes.shift();
      if (submissionTimes.length >= maxSubmissionsPerMinute) {
        throw new VipTaskStoreError("VIP_RATE_LIMITED", "VIP submission rate limit exceeded.");
      }
      submissionTimes.push(nowMs);
      const submitted = await options.store.submit(validated.message);
      const event = submitted.record.events[0];
      response.status(submitted.duplicate ? 200 : 202).json(eventEnvelope(event, submitted.record.scope, submitted.record.correlationId));
    } catch (error) {
      sendError(response, error);
    }
  });

  router.get("/tasks/:taskId", async (request: VipRequest, response: Response) => {
    try {
      const record = await options.store.get(String(request.params.taskId));
      if (!record) throw new VipTaskStoreError("VIP_TASK_NOT_FOUND", "Task was not found.");
      const event = await options.store.snapshotEvent(record.taskId);
      if (!event) throw new VipTaskStoreError("VIP_TASK_NOT_FOUND", "Task was not found.");
      response.json(eventEnvelope(event, record.scope, record.correlationId));
    } catch (error) {
      sendError(response, error);
    }
  });

  router.post("/tasks/:taskId/cancel", async (request: VipRequest, response: Response) => {
    try {
      if (request.vipPrincipal !== "voxis") throw new VipTaskStoreError("VIP_AUTHORIZATION_DENIED", "Authenticated principal is unavailable.");
      const validated = validateVipMessageAt(request.body, request.vipPrincipal);
      if (validated.message.operation !== "task.cancel") throw new VipTaskStoreError("VIP_INVALID_ENVELOPE", "Expected task.cancel.");
      const payload = validated.message.payload as { taskId: string; reason?: string };
      if (payload.taskId !== request.params.taskId) throw new VipTaskStoreError("VIP_SCOPE_INVALID", "Cancellation task ID does not match the route.");
      const existing = await options.store.get(payload.taskId);
      if (!existing) throw new VipTaskStoreError("VIP_TASK_NOT_FOUND", "Task was not found.");
      if (validated.message.scope.resourceType !== existing.scope.resourceType
        || validated.message.scope.resourceRef !== existing.scope.resourceRef
        || validated.message.scope.purpose !== existing.scope.purpose
        || validated.message.scope.readOnly !== existing.scope.readOnly) {
        throw new VipTaskStoreError("VIP_SCOPE_INVALID", "Cancellation scope does not match the task scope.");
      }
      const record = await options.store.requestCancel(payload.taskId, payload.reason);
      const event = await options.store.snapshotEvent(record.taskId);
      if (!event) throw new VipTaskStoreError("VIP_TASK_NOT_FOUND", "Task was not found.");
      response.json(eventEnvelope(event, record.scope, record.correlationId));
    } catch (error) {
      sendError(response, error);
    }
  });

  router.get("/tasks/:taskId/events", async (request: VipRequest, response: Response) => {
    let unsubscribe: (() => void) | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let closed = false;
    let streamCounted = false;
    try {
      const initial = await options.store.get(String(request.params.taskId));
      if (!initial) throw new VipTaskStoreError("VIP_TASK_NOT_FOUND", "Task was not found.");
      const after = parseLastEventId(request.header("last-event-id"), String(initial.taskId));
      if (activeStreams >= maxConcurrentStreams) {
        throw new VipTaskStoreError("VIP_RATE_LIMITED", "VIP concurrent event-stream limit exceeded.");
      }
      activeStreams += 1;
      streamCounted = true;
      const buffered = new Map<number, VipTaskEvent>();
      let readyToFlush = false;
      unsubscribe = options.store.subscribe((event) => {
        if (event.taskId !== initial.taskId || event.sequence <= after) return;
        buffered.set(event.sequence, event);
        if (readyToFlush) flush();
      });
      const replay = await options.store.events(initial.taskId, after);
      if (!replay) throw new VipTaskStoreError("VIP_TASK_NOT_FOUND", "Task was not found.");
      response.status(200);
      response.set({
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no"
      });
      response.flushHeaders();
      const sent = new Set<number>();
      const close = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        unsubscribe?.();
        if (streamCounted) {
          activeStreams = Math.max(0, activeStreams - 1);
          streamCounted = false;
        }
        response.end();
      };
      const write = (event: VipTaskEvent) => {
        if (closed || event.sequence <= after || sent.has(event.sequence)) return;
        sent.add(event.sequence);
        writeSse(response, event, initial.scope, initial.correlationId);
        if (["task.completed", "task.partial", "task.failed", "task.cancelled"].includes(event.eventType)) close();
      };
      const flush = () => {
        for (const event of [...buffered.values()].sort((left, right) => left.sequence - right.sequence)) {
          if (!sent.has(event.sequence)) write(event);
          buffered.delete(event.sequence);
          if (closed) break;
        }
      };
      readyToFlush = true;
      for (const event of replay) {
        write(event);
        if (closed) break;
      }
      flush();
      if (closed) return;
      const current = await options.store.get(initial.taskId);
      if (current && ["completed", "partial", "failed", "cancelled"].includes(current.status)) {
        close();
        return;
      }
      heartbeat = setInterval(() => { if (!closed) response.write(": heartbeat\\n\\n"); }, heartbeatMs);
      response.on("close", close);
    } catch (error) {
      unsubscribe?.();
      if (heartbeat) clearInterval(heartbeat);
      if (streamCounted) activeStreams = Math.max(0, activeStreams - 1);
      if (!response.headersSent) sendError(response, error);
      else response.end();
    }
  });

  router.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    if (!response.headersSent) sendError(response, error);
    else response.end();
  });

  return router;
}
