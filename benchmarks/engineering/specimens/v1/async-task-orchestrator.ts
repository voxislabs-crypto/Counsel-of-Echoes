/**
 * Async Task Orchestrator — Engineering Benchmark Specimen v1
 *
 * This is a standalone reference specimen. It intentionally combines ordinary
 * production-style design choices with edge cases and tradeoffs for review.
 * It has no runtime dependency on Counsel of Echoes.
 */

export type TaskId = string;
export type TaskStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "timed_out"
  | "skipped";

export type FailureKind = "transient" | "permanent" | "unknown";

export interface TaskContext {
  taskId: TaskId;
  attempt: number;
  signal: AbortSignal;
  dependencies: ReadonlyMap<TaskId, unknown>;
  emitProgress(percent: number, message?: string): void;
}

export interface TaskDefinition<TInput = unknown, TResult = unknown> {
  id: TaskId;
  input: TInput;
  dependsOn?: TaskId[];
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  idempotencyKey?: string;
  execute(context: TaskContext, input: TInput): Promise<TResult>;
  classifyError?(error: unknown): FailureKind;
}

export interface TaskRecord {
  id: TaskId;
  status: TaskStatus;
  attempt: number;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  result?: unknown;
  error?: string;
  progress?: { percent: number; message?: string };
}

export interface OrchestratorEvent {
  type: "task.created" | "task.started" | "task.progress" |
    "task.retrying" | "task.completed" | "task.failed" |
    "task.cancelled" | "task.timed_out" | "task.skipped";
  taskId: TaskId;
  at: number;
  detail?: Record<string, unknown>;
}

export interface StateStore {
  get(taskId: TaskId): Promise<TaskRecord | undefined>;
  put(record: TaskRecord): Promise<void>;
  list(): Promise<TaskRecord[]>;
}

export interface EventSink {
  publish(event: OrchestratorEvent): Promise<void>;
}

export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export interface OrchestratorOptions {
  concurrency?: number;
  defaultTimeoutMs?: number;
  idempotencyTtlMs?: number;
  clock?: Clock;
}

type IdempotencyEntry = {
  taskId: TaskId;
  expiresAt: number;
  promise: Promise<unknown>;
};

const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error("Aborted"));
    }, { once: true });
  })
};

export class AsyncTaskOrchestrator {
  private readonly concurrency: number;
  private readonly defaultTimeoutMs: number;
  private readonly idempotencyTtlMs: number;
  private readonly clock: Clock;
  private readonly definitions = new Map<TaskId, TaskDefinition>();
  private readonly records = new Map<TaskId, TaskRecord>();
  private readonly controllers = new Map<TaskId, AbortController>();
  private readonly idempotency = new Map<string, IdempotencyEntry>();
  private readonly active = new Set<TaskId>();
  private readonly queue: TaskId[] = [];
  private pumping = false;

  constructor(
    private readonly store: StateStore,
    private readonly events: EventSink,
    options: OrchestratorOptions = {}
  ) {
    this.concurrency = options.concurrency ?? 4;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000;
    this.idempotencyTtlMs = options.idempotencyTtlMs ?? 60_000;
    this.clock = options.clock ?? systemClock;

    if (!Number.isInteger(this.concurrency) || this.concurrency < 1) {
      throw new Error("concurrency must be a positive integer");
    }
    if (this.defaultTimeoutMs < 1 || this.idempotencyTtlMs < 0) {
      throw new Error("invalid timeout or idempotency TTL");
    }
  }

  async register<TInput, TResult>(definition: TaskDefinition<TInput, TResult>): Promise<void> {
    if (!definition.id.trim()) throw new Error("task id is required");
    if (this.definitions.has(definition.id)) {
      throw new Error(`task already registered: ${definition.id}`);
    }
    if (definition.dependsOn?.includes(definition.id)) {
      throw new Error("task cannot depend on itself");
    }

    this.definitions.set(definition.id, definition as TaskDefinition);
    const record: TaskRecord = {
      id: definition.id,
      status: "queued",
      attempt: 0,
      createdAt: this.clock.now()
    };
    this.records.set(definition.id, record);
    await this.store.put(record);
    await this.events.publish({ type: "task.created", taskId: definition.id, at: this.clock.now() });
  }

  async submit<TResult = unknown>(taskId: TaskId, signal?: AbortSignal): Promise<TResult> {
    const definition = this.requireDefinition(taskId);
    if (signal?.aborted) throw signal.reason ?? new Error("Aborted");

    if (definition.idempotencyKey) {
      const existing = this.idempotency.get(definition.idempotencyKey);
      if (existing && existing.expiresAt > this.clock.now()) {
        return existing.promise as Promise<TResult>;
      }
    }

    const promise = this.enqueue<TResult>(taskId, signal);
    if (definition.idempotencyKey) {
      this.idempotency.set(definition.idempotencyKey, {
        taskId,
        expiresAt: this.clock.now() + this.idempotencyTtlMs,
        promise
      });
    }
    return promise;
  }

  async cancel(taskId: TaskId, reason = "Cancelled by caller"): Promise<boolean> {
    const record = await this.readRecord(taskId);
    if (!record || this.isTerminal(record.status)) return false;

    const controller = this.controllers.get(taskId);
    if (controller) controller.abort(new Error(reason));

    const queueIndex = this.queue.indexOf(taskId);
    if (queueIndex >= 0) {
      this.queue.splice(queueIndex, 1);
      await this.transition(taskId, "cancelled", { error: reason });
      await this.events.publish({ type: "task.cancelled", taskId, at: this.clock.now() });
    }
    return true;
  }

  async get(taskId: TaskId): Promise<TaskRecord | undefined> {
    return this.readRecord(taskId);
  }

  async list(): Promise<TaskRecord[]> {
    return this.store.list();
  }

  private enqueue<TResult>(taskId: TaskId, signal?: AbortSignal): Promise<TResult> {
    return new Promise<TResult>((resolve, reject) => {
      this.queue.push(taskId);
      this.pending.set(taskId, { resolve, reject, signal } as Pending<TResult>);
      void this.pump();
    });
  }

  private readonly pending = new Map<TaskId, Pending>();

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.active.size < this.concurrency && this.queue.length > 0) {
        const taskId = this.queue.shift()!;
        const pending = this.pending.get(taskId);
        if (!pending) continue;
        this.active.add(taskId);
        void this.run(taskId, pending).finally(() => {
          this.active.delete(taskId);
          this.pending.delete(taskId);
          void this.pump();
        });
      }
    } finally {
      this.pumping = false;
    }
  }

  private async run(taskId: TaskId, pending: Pending): Promise<void> {
    const definition = this.requireDefinition(taskId);
    const controller = new AbortController();
    this.controllers.set(taskId, controller);
    const abortFromCaller = () => controller.abort(pending.signal?.reason);
    pending.signal?.addEventListener("abort", abortFromCaller, { once: true });

    try {
      const dependencies = await this.resolveDependencies(definition);
      const timeoutMs = definition.timeoutMs ?? this.defaultTimeoutMs;
      let lastError: unknown;

      for (let attempt = 1; attempt <= (definition.maxRetries ?? 0) + 1; attempt++) {
        if (controller.signal.aborted) throw controller.signal.reason ?? new Error("Aborted");
        await this.transition(taskId, "running", { attempt, startedAt: this.clock.now() });
        await this.events.publish({
          type: "task.started", taskId, at: this.clock.now(), detail: { attempt }
        });

        try {
          const work = definition.execute({
            taskId,
            attempt,
            signal: controller.signal,
            dependencies,
            emitProgress: (percent, message) => {
              const bounded = Math.max(0, Math.min(100, percent));
              void this.updateProgress(taskId, bounded, message);
            }
          }, definition.input);

          const result = await Promise.race([
            work,
            this.clock.sleep(timeoutMs, controller.signal).then(() => {
              throw new Error(`Task timed out after ${timeoutMs}ms`);
            })
          ]);

          await this.transition(taskId, "succeeded", {
            result,
            finishedAt: this.clock.now()
          });
          await this.events.publish({ type: "task.completed", taskId, at: this.clock.now() });
          pending.resolve(result);
          return;
        } catch (error) {
          lastError = error;
          if (controller.signal.aborted) {
            await this.transition(taskId, "cancelled", { error: this.errorMessage(error) });
            await this.events.publish({ type: "task.cancelled", taskId, at: this.clock.now() });
            throw error;
          }

          const kind = definition.classifyError?.(error) ?? "unknown";
          const retriesRemain = attempt <= (definition.maxRetries ?? 0);
          if (kind === "permanent" || !retriesRemain) break;

          const delay = Math.min(
            definition.retryMaxDelayMs ?? 10_000,
            (definition.retryBaseDelayMs ?? 250) * 2 ** (attempt - 1)
          );
          await this.events.publish({
            type: "task.retrying", taskId, at: this.clock.now(),
            detail: { attempt, delay, kind }
          });
          await this.clock.sleep(delay, controller.signal);
        }
      }

      await this.transition(taskId, "failed", {
        error: this.errorMessage(lastError),
        finishedAt: this.clock.now()
      });
      await this.events.publish({ type: "task.failed", taskId, at: this.clock.now() });
      pending.reject(lastError);
    } catch (error) {
      if (!this.isTerminal((await this.readRecord(taskId))?.status ?? "queued")) {
        await this.transition(taskId, "failed", {
          error: this.errorMessage(error),
          finishedAt: this.clock.now()
        });
      }
      pending.reject(error);
    } finally {
      pending.signal?.removeEventListener("abort", abortFromCaller);
      this.controllers.delete(taskId);
    }
  }

  private async resolveDependencies(
    definition: TaskDefinition
  ): Promise<ReadonlyMap<TaskId, unknown>> {
    const values = new Map<TaskId, unknown>();
    for (const dependencyId of definition.dependsOn ?? []) {
      const record = await this.readRecord(dependencyId);
      if (!record) throw new Error(`dependency not found: ${dependencyId}`);
      if (record.status !== "succeeded") {
        throw new Error(`dependency not successful: ${dependencyId} (${record.status})`);
      }
      values.set(dependencyId, record.result);
    }
    return values;
  }

  private async updateProgress(taskId: TaskId, percent: number, message?: string): Promise<void> {
    const current = await this.readRecord(taskId);
    if (!current || current.status !== "running") return;
    const next = { ...current, progress: { percent, message } };
    this.records.set(taskId, next);
    await this.store.put(next);
    await this.events.publish({
      type: "task.progress", taskId, at: this.clock.now(),
      detail: { percent, message }
    });
  }

  private async transition(
    taskId: TaskId,
    status: TaskStatus,
    patch: Partial<TaskRecord> = {}
  ): Promise<void> {
    const current = await this.readRecord(taskId);
    if (!current) throw new Error(`task record missing: ${taskId}`);
    const next = { ...current, ...patch, status };
    this.records.set(taskId, next);
    await this.store.put(next);
  }

  private async readRecord(taskId: TaskId): Promise<TaskRecord | undefined> {
    return this.records.get(taskId) ?? this.store.get(taskId);
  }

  private requireDefinition(taskId: TaskId): TaskDefinition {
    const definition = this.definitions.get(taskId);
    if (!definition) throw new Error(`task not registered: ${taskId}`);
    return definition;
  }

  private isTerminal(status: TaskStatus): boolean {
    return ["succeeded", "failed", "cancelled", "timed_out", "skipped"].includes(status);
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}

type Pending<TResult = unknown> = {
  resolve(value: TResult): void;
  reject(reason?: unknown): void;
  signal?: AbortSignal;
};
