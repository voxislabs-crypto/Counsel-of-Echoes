import { z } from "zod";
import {
  vipScopeSchema,
  vipShadowReviewTaskSchema,
  type VipScope,
  type VipShadowReviewTask
} from "./contracts.js";
import type { VipResolvedEvidence } from "./consumer.js";

const resolvedResponseSchema = z.object({
  descriptor: z.object({
    packetId: z.string().min(1).max(160),
    packetType: z.literal("cognitive_context_packet"),
    schemaVersion: z.string().min(1).max(32),
    scopeRef: z.string().min(1).max(160),
    reference: z.string().min(1).max(160)
  }).strict(),
  content: z.string().min(1).max(8000),
  receivedAt: z.string().datetime({ offset: true })
}).strict();

export class VipEvidenceClientError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "VipEvidenceClientError";
  }
}

function parseLoopbackBaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new VipEvidenceClientError("VIP_INVALID_ENVELOPE", "VIP evidence resolver URL is invalid.");
  }
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname)
    || url.username || url.password || url.search || url.hash || !["", "/"].includes(url.pathname)) {
    throw new VipEvidenceClientError("VIP_AUTHORIZATION_DENIED", "VIP v1 evidence resolver must use an HTTP loopback origin only.");
  }
  return url;
}

/**
 * Resolves a VIP evidence descriptor from the Voxis loopback-only read endpoint.
 * The adapter validates the returned descriptor against the submitted task and scope.
 */
export async function resolveVipEvidence(
  taskInput: VipShadowReviewTask,
  scopeInput: VipScope,
  options: {
    baseUrl: string;
    secret: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  }
): Promise<VipResolvedEvidence> {
  const task = vipShadowReviewTaskSchema.parse(taskInput);
  const scope = vipScopeSchema.parse(scopeInput);
  if (typeof options?.secret !== "string" || Buffer.byteLength(options.secret, "utf8") < 32) {
    throw new VipEvidenceClientError("VIP_AUTHENTICATION_FAILED", "A dedicated VIP service secret of at least 32 bytes is required.");
  }
  const baseUrl = parseLoopbackBaseUrl(options.baseUrl);
  const timeoutMs = options.timeoutMs ?? 5000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) {
    throw new TypeError("VIP evidence resolver timeout must be between 100 and 30000 ms.");
  }
  const endpoint = new URL(
    "/internal/vip/v1/evidence/" + encodeURIComponent(task.evidence.reference)
      + "?packetId=" + encodeURIComponent(task.evidence.packetId)
      + "&scopeRef=" + encodeURIComponent(task.evidence.scopeRef),
    baseUrl.origin
  );
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "GET",
      headers: { Authorization: "Bearer " + options.secret, Accept: "application/json" },
      signal: controller.signal
    });
  } catch (error) {
    const message = error instanceof Error && error.name === "AbortError"
      ? "VIP evidence resolver timed out."
      : "VIP evidence resolver could not be reached.";
    throw new VipEvidenceClientError("VIP_UPSTREAM_UNAVAILABLE", message);
  } finally {
    clearTimeout(timer);
  }

  const raw = await response.text();
  if (Buffer.byteLength(raw, "utf8") > 64 * 1024) {
    throw new VipEvidenceClientError("VIP_PAYLOAD_TOO_LARGE", "VIP evidence resolver response exceeds 64 KiB.");
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new VipEvidenceClientError("VIP_INVALID_ENVELOPE", "VIP evidence resolver returned invalid JSON.");
  }
  if (!response.ok) {
    const error = body && typeof body === "object" ? (body as { error?: { code?: unknown; message?: unknown } }).error : undefined;
    throw new VipEvidenceClientError(
      typeof error?.code === "string" ? error.code : "VIP_UPSTREAM_UNAVAILABLE",
      typeof error?.message === "string" ? error.message : "VIP evidence resolver rejected the request."
    );
  }

  const parsed = resolvedResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new VipEvidenceClientError("VIP_INVALID_ENVELOPE", "VIP evidence resolver response does not satisfy the expected schema.");
  }
  const { descriptor } = parsed.data;
  if (descriptor.packetId !== task.evidence.packetId
    || descriptor.packetType !== task.evidence.packetType
    || descriptor.schemaVersion !== task.evidence.schemaVersion
    || descriptor.scopeRef !== task.evidence.scopeRef
    || descriptor.reference !== task.evidence.reference
    || descriptor.scopeRef !== scope.resourceRef) {
    throw new VipEvidenceClientError("VIP_SCOPE_INVALID", "Resolved evidence descriptor does not match the task's authorized scope.");
  }
  return {
    packetId: descriptor.packetId,
    scopeRef: descriptor.scopeRef,
    reference: descriptor.reference,
    schemaVersion: descriptor.schemaVersion,
    content: parsed.data.content,
    receivedAt: parsed.data.receivedAt
  };
}
