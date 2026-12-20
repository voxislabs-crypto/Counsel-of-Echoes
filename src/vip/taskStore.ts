import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  VIP_IDEMPOTENCY_RETENTION_MS,
  validateVipMessageAt,
  vipErrorCodes,
  vipScopeSchema,
  vipShadowReviewResultSchema,
  vipShadowReviewTaskSchema,
  vipTaskEventPayloadSchema,
  type VipScope,
  type VipShadowReviewTask,
  type VipShadowReviewResult
} from "./contracts.js";
import { validateVipResultForTask } from "./consumer.js";

export type VipTaskStatus = "queued" | "running" | "completed" | "partial" | "failed" | "cancelled";
export type VipTaskError = {
  code: (typeof vipErrorCodes)[number];
  message: string;
  retryable: boolean;
};

export type VipTaskEvent = z.infer<typeof vipTaskEventPayloadSchema>;

export type VipTaskRecord = {
  taskId: string;
  correlationId: string;
  idempotencyDigest: string;
  requestDigest: string;
  task: VipShadowReviewTask;
  scope: VipScope;
  status: VipTaskStatus;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  idempotencyExpiresAt: string;
  events: VipTaskEvent[];
  result?: VipShadowReviewResult;
  error?: VipTaskError;
};

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const stable = (value: unknown): string => {
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right));
    return "{" + entries.map(([key, item]) => JSON.stringify(key) + ":" + stable(item)).join(",") + "}";
  }
  return JSON.stringify(value);
};

const taskRecordSchema = z.object({
  taskId: z.string().min(1).max(160),
  correlationId: z.string().min(1).max(160),
  idempotencyDigest: z.string().regex(/^[a-f0-9]{64}$/),
  requestDigest: z.string().regex(/^[a-f0-9]{64}$/),
  task: vipShadowReviewTaskSchema,
  scope: vipScopeSchema,
  status: z.enum(["queued", "running", "completed", "partial", "failed", "cancelled"]),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
  expiresAt: z.string().datetime({ offset: true }),
  idempotencyExpiresAt: z.string().datetime({ offset: true }),
  events: z.array(vipTaskEventPayloadSchema),
  result: vipShadowReviewResultSchema.optional(),
  error: z.object({
    code: z.enum(vipErrorCodes),
    message: z.string().min(1).max(500),
    retryable: z.boolean()
  }).strict().optional()
}).strict();

const terminalStatuses = new Set<VipTaskStatus>(["completed", "partial", "failed", "cancelled"]);

export class VipTaskStoreError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "VipTaskStoreError";
  }
}

export class VipTaskStore {
  private readonly tasks = new Map<string, VipTaskRecord>();
  private readonly emitter = new EventEmitter();
  private readonly baseDir: string;
  private readonly clock: () => Date;
  private readonly idFactory: () => string;
  private readonly maxTasks: number;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: {
    baseDir?: string;
    clock?: () => Date;
    idFactory?: () => string;
    maxTasks?: number;
  } = {}) {
    this.baseDir = options.baseDir ?? path.resolve(process.cwd(), "data", "vip-tasks");
    this.clock = options.clock ?? (() => new Date());
    this.idFactory = options.idFactory ?? randomUUID;
    this.maxTasks = options.maxTasks ?? 1000;
    if (!Number.isInteger(this.maxTasks) || this.maxTasks < 1 || this.maxTasks > 10000) {
      throw new TypeError("VIP task store maxTasks must be between 1 and 10000.");
    }
  }

  async initialize(): Promise<void> {
    await mkdir(this.baseDir, { recursive: true });
    const files = await readdir(this.baseDir);
    for (const file of files.filter((name) => name.endsWith(".json"))) {
      try {
        const raw = await readFile(path.join(this.baseDir, file), "utf8");
        const record = taskRecordSchema.parse(JSON.parse(raw));
        this.tasks.set(record.taskId, record);
      } catch {
        // A malformed task record is quarantined by leaving it untouched and unavailable.
      }
    }
    await this.exclusive(async () => {
      for (const record of this.tasks.values()) {
        if (!terminalStatuses.has(record.status) && Date.parse(record.expiresAt) <= this.now().getTime()) {
          this.failRecord(record, {
            code: "VIP_TASK_EXPIRED",
            message: "Task deadline elapsed before recovery.",
            retryable: false
          });
          await this.persist(record);
        } else if (record.status === "running") {
          this.failRecord(record, {
            code: "VIP_UPSTREAM_UNAVAILABLE",
            message: "Worker process restarted while task was running; automatic replay is disabled to prevent duplicate council execution.",
            retryable: true
          });
          await this.persist(record);
        }
      }
      await this.pruneIdempotencyRecords();
    });
  }

  async submit(message: unknown): Promise<{ record: VipTaskRecord; duplicate: boolean }> {
    return this.exclusive(async () => {
      const now = this.now();
      let parsed: ReturnType<typeof validateVipMessageAt>;
      try {
        parsed = validateVipMessageAt(message, "voxis", now.getTime());
      } catch (error) {
        const code = String((error as { code?: string })?.code || "VIP_INVALID_ENVELOPE");
        throw new VipTaskStoreError(code, error instanceof Error ? error.message : "Invalid VIP message.");
      }
      const envelope = parsed.message;
      if (envelope.operation !== "task.submit") {
        throw new VipTaskStoreError("VIP_INVALID_ENVELOPE", "VipTaskStore.submit accepts task.submit only.");
      }

      const task = vipShadowReviewTaskSchema.parse(envelope.payload);
      const scope = vipScopeSchema.parse(envelope.scope);
      const idempotencyDigest = digest(`${envelope.sender}\u0000${envelope.operation}\u0000${envelope.idempotencyKey}`);
      const requestDigest = digest(stable({ task, scope, mode: envelope.mode }));
      await this.pruneIdempotencyRecords();

      const duplicate = [...this.tasks.values()].find((record) =>
        record.idempotencyDigest === idempotencyDigest
        && Date.parse(record.idempotencyExpiresAt) > now.getTime()
      );
      if (duplicate) {
        if (duplicate.requestDigest !== requestDigest) {
          throw new VipTaskStoreError("VIP_IDEMPOTENCY_CONFLICT", "Idempotency key was already used for a different task payload.");
        }
        return { record: structuredClone(duplicate), duplicate: true };
      }

      if (this.tasks.has(task.taskId)) {
        throw new VipTaskStoreError("VIP_IDEMPOTENCY_CONFLICT", "Task ID is already in use.");
      }
      if (this.tasks.size >= this.maxTasks) {
        throw new VipTaskStoreError("VIP_RATE_LIMITED", "VIP task store is at capacity.");
      }

      const createdAt = now.toISOString();
      const record: VipTaskRecord = {
        taskId: task.taskId,
        correlationId: envelope.correlationId,
        idempotencyDigest,
        requestDigest,
        task,
        scope,
        status: "queued",
        createdAt,
        updatedAt: createdAt,
        expiresAt: new Date(now.getTime() + task.budgets.deadlineMs).toISOString(),
        idempotencyExpiresAt: new Date(now.getTime() + VIP_IDEMPOTENCY_RETENTION_MS).toISOString(),
        events: []
      };
      this.appendEvent(record, "task.accepted", { message: "Task accepted into the CoE queue." });
      await this.persist(record);
      this.tasks.set(record.taskId, record);
      this.publishSince(record, 0);
      return { record: structuredClone(record), duplicate: false };
    });
  }

  subscribe(listener: (event: VipTaskEvent) => void): () => void {
    this.emitter.on("event", listener);
    return () => this.emitter.off("event", listener);
  }

  async get(taskId: string): Promise<VipTaskRecord | undefined> {
    return this.exclusive(async () => {
      const record = this.tasks.get(taskId);
      if (!record) return undefined;
      const previousEventCount = record.events.length;
      this.expireIfNeeded(record);
      await this.persist(record);
      this.publishSince(record, previousEventCount);
      return structuredClone(record);
    });
  }

  async snapshotEvent(taskId: string): Promise<VipTaskEvent | undefined> {
    return this.exclusive(async () => {
      const record = this.tasks.get(taskId);
      if (!record) return undefined;
      const previousEventCount = record.events.length;
      this.expireIfNeeded(record);
      const now = this.now().toISOString();
      const snapshot = {
        status: record.status,
        createdAt: record.createdAt,
        updatedAt: now,
        ...(record.result ? { result: record.result } : {}),
        ...(record.error ? { error: record.error } : {})
      };
      const event = this.appendEvent(record, "task.snapshot", { snapshot });
      await this.persist(record);
      this.publishSince(record, previousEventCount);
      return structuredClone(event);
    });
  }

  async events(taskId: string, afterSequence = 0): Promise<VipTaskEvent[] | undefined> {
    return this.exclusive(async () => {
      const record = this.tasks.get(taskId);
      if (!record) return undefined;
      const previousEventCount = record.events.length;
      this.expireIfNeeded(record);
      await this.persist(record);
      this.publishSince(record, previousEventCount);
      return structuredClone(record.events.filter((event) => event.sequence > afterSequence));
    });
  }

  async markStarted(taskId: string): Promise<VipTaskRecord> {
    return this.mutate(taskId, (record) => {
      this.assertActive(record, ["queued"]);
      record.status = "running";
      this.appendEvent(record, "task.started", { message: "Shadow Review execution started." });
    });
  }

  async reportProgress(taskId: string, progress: number, message?: string): Promise<VipTaskRecord> {
    return this.mutate(taskId, (record) => {
      this.assertActive(record, ["running"]);
      this.appendEvent(record, "task.progress", { progress, ...(message ? { message } : {}) });
    });
  }

  async requestCancel(taskId: string, reason?: string): Promise<VipTaskRecord> {
    return this.mutate(taskId, (record) => {
      if (terminalStatuses.has(record.status)) return;
      if (record.status === "queued") {
        record.status = "cancelled";
        this.appendEvent(record, "task.cancelled", { message: reason || "Cancelled before execution." });
      } else {
        this.appendEvent(record, "task.cancel_requested", { message: reason || "Cancellation requested." });
      }
    });
  }

  async markCancelled(taskId: string, reason?: string): Promise<VipTaskRecord> {
    return this.mutate(taskId, (record) => {
      if (terminalStatuses.has(record.status)) return;
      record.status = "cancelled";
      this.appendEvent(record, "task.cancelled", { message: reason || "Execution acknowledged cancellation." });
    });
  }

  async complete(taskId: string, resultInput: unknown): Promise<VipTaskRecord> {
    return this.mutate(taskId, (record) => {
      this.assertActive(record, ["running"]);
      let result: VipShadowReviewResult;
      try {
        result = validateVipResultForTask(record.task, resultInput, record.correlationId);
      } catch (error) {
        throw new VipTaskStoreError("VIP_INVALID_ENVELOPE", error instanceof Error ? error.message : "Invalid task result.");
      }
      if (!["completed", "partial"].includes(result.status)) {
        throw new VipTaskStoreError("VIP_INVALID_ENVELOPE", "Successful task completion must be completed or partial.");
      }
      record.result = result;
      record.status = result.status;
      this.appendEvent(record, result.status === "completed" ? "task.completed" : "task.partial", { result });
    });
  }

  async fail(taskId: string, error: VipTaskError): Promise<VipTaskRecord> {
    return this.mutate(taskId, (record) => {
      this.assertActive(record, ["queued", "running"]);
      const parsed = z.object({
        code: z.enum(vipErrorCodes),
        message: z.string().trim().min(1).max(500),
        retryable: z.boolean()
      }).strict().parse(error);
      record.error = parsed;
      record.status = "failed";
      this.appendEvent(record, "task.failed", { error: parsed, message: parsed.message });
    });
  }

  async prune(): Promise<number> {
    return this.exclusive(() => this.pruneIdempotencyRecords());
  }

  private async mutate(taskId: string, mutation: (record: VipTaskRecord) => void): Promise<VipTaskRecord> {
    return this.exclusive(async () => {
      const record = this.tasks.get(taskId);
      if (!record) throw new VipTaskStoreError("VIP_TASK_NOT_FOUND", "Task was not found.");
      const previousEventCount = record.events.length;
      const expiredWhileActive = !terminalStatuses.has(record.status)
        && Date.parse(record.expiresAt) <= this.now().getTime();
      this.expireIfNeeded(record);
      if (expiredWhileActive) {
        await this.persist(record);
        this.publishSince(record, previousEventCount);
        throw new VipTaskStoreError("VIP_TASK_EXPIRED", "Task deadline elapsed.");
      }
      mutation(record);
      await this.persist(record);
      this.publishSince(record, previousEventCount);
      return structuredClone(record);
    });
  }

  private assertActive(record: VipTaskRecord, allowed: VipTaskStatus[]): void {
    if (!allowed.includes(record.status)) {
      const code = record.status === "cancelled" ? "VIP_TASK_CANCELLED" : "VIP_INVALID_ENVELOPE";
      throw new VipTaskStoreError(code, "Task is not in a state that permits this transition.");
    }
  }

  private expireIfNeeded(record: VipTaskRecord): void {
    if (!terminalStatuses.has(record.status) && Date.parse(record.expiresAt) <= this.now().getTime()) {
      this.failRecord(record, {
        code: "VIP_TASK_EXPIRED",
        message: "Task execution deadline elapsed.",
        retryable: false
      });
    }
  }

  private failRecord(record: VipTaskRecord, error: VipTaskError): void {
    record.error = error;
    record.status = "failed";
    this.appendEvent(record, "task.failed", { error, message: error.message });
  }

  private appendEvent(
    record: VipTaskRecord,
    eventType: VipTaskEvent["eventType"],
    payload: Partial<Pick<VipTaskEvent, "progress" | "message" | "snapshot" | "result" | "error">> = {}
  ): VipTaskEvent {
    const occurredAt = this.now().toISOString();
    record.updatedAt = occurredAt;
    const event = vipTaskEventPayloadSchema.parse({
      eventId: this.idFactory(),
      taskId: record.taskId,
      sequence: record.events.length + 1,
      eventType,
      occurredAt,
      ...payload
    });
    record.events.push(event);
    return event;
  }

  private now(): Date {
    const value = this.clock();
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) throw new TypeError("VIP task store clock returned an invalid date.");
    return date;
  }

  private filePath(taskId: string): string {
    return path.join(this.baseDir, digest(taskId) + ".json");
  }

  private publishSince(record: VipTaskRecord, previousEventCount: number): void {
    for (const event of record.events.slice(previousEventCount)) {
      this.emitter.emit("event", structuredClone(event));
    }
  }

  private async persist(record: VipTaskRecord): Promise<void> {
    const target = this.filePath(record.taskId);
    const temporary = target + "." + this.idFactory() + ".tmp";
    await writeFile(temporary, JSON.stringify(record, null, 2), { encoding: "utf8", flag: "wx" });
    await rename(temporary, target);
  }

  private async pruneIdempotencyRecords(): Promise<number> {
    const now = this.now().getTime();
    let removed = 0;
    for (const [taskId, record] of this.tasks) {
      if (Date.parse(record.idempotencyExpiresAt) <= now) {
        this.tasks.delete(taskId);
        await rm(this.filePath(taskId), { force: true });
        removed += 1;
      }
    }
    return removed;
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.queue;
    this.queue = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }
}
